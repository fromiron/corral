// A request-scoped filter for the host's ordered file list. The host owns
// exact ECMAScript matching, UTF-16 positions, previews and the match limit.
use regex::bytes::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufRead, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const FILE_BYTES: u64 = 1024 * 1024;
const FRAME_BYTES: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Listed {
    path: String,
    bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: u64,
    root: PathBuf,
    files: Vec<Listed>,
    remaining: u64,
    query: String,
    case_sensitive: bool,
    #[serde(default)]
    ascii: String,
    #[serde(default)]
    tool: bool,
}

#[derive(Serialize)]
struct ToolHit {
    line: usize,
    offset: usize,
}

#[derive(Serialize)]
struct Selection<'a> {
    sha256: String,
    lines: Vec<(usize, &'a str)>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Reply<'a> {
    id: u64,
    scanned_files: usize,
    skipped_files: usize,
    read_bytes: u64,
    truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    candidate: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Selection<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_hit: Option<ToolHit>,
}

fn open_plain(root: &Path, relative: &str) -> Option<(File, fs::Metadata)> {
    if relative.contains(['\\', '\0']) {
        return None;
    }
    let mut path = root.to_owned();
    let mut parts = relative.split('/').enumerate().peekable();
    while let Some((i, part)) = parts.next() {
        if matches!(part, "" | "." | "..")
            || part.eq_ignore_ascii_case(".git")
            || part.eq_ignore_ascii_case(".corral-state")
            || (i == 0 && part.eq_ignore_ascii_case(".corral"))
        {
            return None;
        }
        path.push(part);
        let info = fs::symlink_metadata(&path).ok()?;
        if parts.peek().is_some() {
            if !info.is_dir() {
                return None;
            }
        } else if !info.is_file() {
            return None;
        }
    }
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
        .ok()?;
    let opened = file.metadata().ok()?;
    if !opened.is_file() || path.canonicalize().ok()? != path {
        return None;
    }
    let current = fs::symlink_metadata(path).ok()?;
    (current.dev() == opened.dev() && current.ino() == opened.ino()).then_some((file, opened))
}

fn read_plain(root: &Path, path: &str, limit: u64, bytes: &mut Vec<u8>) -> Option<u64> {
    let (file, before) = open_plain(root, path)?;
    if before.len() > limit {
        return Some(before.len());
    }
    bytes.clear();
    (&file).take(before.len() + 1).read_to_end(bytes).ok()?;
    let after = file.metadata().ok()?;
    if bytes.len() as u64 > before.len()
        || before.len() != after.len()
        || before.mtime() != after.mtime()
        || before.mtime_nsec() != after.mtime_nsec()
        || before.ctime() != after.ctime()
        || before.ctime_nsec() != after.ctime_nsec()
    {
        return None;
    }
    Some(bytes.len() as u64)
}

// Only compiled literals survive a batch. Each child belongs to one search.
#[derive(Default)]
struct Pattern(Option<(String, bool, Regex)>);

impl Pattern {
    fn compile(&mut self, literal: &str, sensitive: bool) -> io::Result<&Regex> {
        if !self
            .0
            .as_ref()
            .is_some_and(|(q, flag, _)| q == literal && *flag == sensitive)
        {
            let regex = RegexBuilder::new(&regex::escape(literal))
                .unicode(false)
                .case_insensitive(!sensitive)
                .build()
                .map_err(|_| io::ErrorKind::InvalidInput)?;
            self.0 = Some((literal.to_owned(), sensitive, regex));
        }
        Ok(&self.0.as_ref().unwrap().2)
    }
}

#[derive(Default)]
struct Scanner {
    full: Pattern,
    anchor: Pattern,
    bytes: Vec<u8>,
}

// Return whole candidate lines and the digest of the original bytes. Dense results
// are cheaper to send as a single string. Never truncate on a partial Unicode match.
fn select_lines<'a>(text: &'a str, filter: &Regex, mut hit: usize) -> Option<Selection<'a>> {
    if text.len() < 4096 {
        return None;
    }
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut line = 0;
    let mut end = 0;
    let mut sent = 0;
    loop {
        let mut start = end;
        for i in end..hit {
            match bytes[i] {
                b'\r' => line += 1,
                b'\n' if i == 0 || bytes[i - 1] != b'\r' => line += 1,
                b'\n' => (),
                _ => continue,
            }
            start = i + 1;
        }
        end = text[hit..]
            .find(['\r', '\n'])
            .map_or(text.len(), |offset| hit + offset);
        sent += end - start;
        if sent > text.len() / 2 || lines.len() == 256 {
            return None;
        }
        lines.push((line, &text[start..end]));
        let Some(next) = filter.find_at(bytes, end) else {
            break;
        };
        hit = next.start();
    }
    Some(Selection {
        sha256: hex::encode(Sha256::digest(bytes)),
        lines,
    })
}

impl Scanner {
    fn scan(&mut self, request: &Request, out: &mut impl Write) -> io::Result<()> {
        let invalid = io::ErrorKind::InvalidInput;
        if request.files.is_empty()
            || request.files.len() > 32
            || request.remaining > 8 * FILE_BYTES
            || request.query.is_empty()
            || !request.ascii.is_ascii()
            || !request.query.contains(&request.ascii)
            || request.query.encode_utf16().count() > 200
            || request.query.contains(['\r', '\n', '\0'])
            || !request.root.is_absolute()
            || request.root.canonicalize()? != request.root
        {
            return Err(invalid.into());
        }
        let bytes = &mut self.bytes;
        let matcher = self.full.compile(&request.query, request.case_sensitive)?;
        let anchor = if request.ascii.is_empty() || request.ascii == request.query {
            None
        } else {
            Some(self.anchor.compile(&request.ascii, false)?)
        };
        let mut reply = Reply {
            id: request.id,
            ..Reply::default()
        };
        for file in &request.files {
            let remaining = request.remaining - reply.read_bytes;
            if !request.tool && file.bytes > FILE_BYTES {
                reply.skipped_files += 1;
                continue;
            }
            if !request.tool && file.bytes > remaining {
                reply.truncated = true;
                break;
            }
            let limit = if request.tool {
                remaining.min(FILE_BYTES).min(file.bytes)
            } else {
                remaining.min(FILE_BYTES)
            };
            let Some(size) = read_plain(&request.root, &file.path, limit, bytes) else {
                reply.skipped_files += 1;
                continue;
            };
            if size > limit {
                reply.skipped_files += 1;
                if !request.tool && size <= FILE_BYTES {
                    reply.truncated = true;
                    break;
                }
                continue;
            }
            reply.read_bytes += size;
            let Some(text) = std::str::from_utf8(bytes)
                .ok()
                .filter(|_| !bytes.contains(&0))
            else {
                reply.skipped_files += 1;
                continue;
            };
            reply.scanned_files += 1;
            let source = if request.tool {
                text.strip_prefix('\u{feff}').unwrap_or(text)
            } else {
                text
            };
            let exact = request.case_sensitive
                || request.ascii == request.query
                || (request.query.is_ascii() && source.is_ascii());
            if let Some(filter) = if exact { Some(matcher) } else { anchor } {
                let Some(found) = filter.find(source.as_bytes()) else {
                    continue;
                };
                if request.tool && exact {
                    let prefix = &source[..found.start()];
                    reply.tool_hit = Some(ToolHit {
                        line: 1 + prefix.bytes().filter(|&b| b == b'\n').count(),
                        offset: prefix.chars().count(),
                    });
                    return write_reply(reply, out);
                }
                if !request.tool {
                    if let Some(selection) = select_lines(text, filter, found.start()) {
                        return write_reply(
                            Reply {
                                selection: Some(selection),
                                ..reply
                            },
                            out,
                        );
                    }
                }
            }
            // The host resolves all ambiguous Unicode folds with its own ECMAScript tables.
            return write_reply(
                Reply {
                    candidate: Some(text),
                    ..reply
                },
                out,
            );
        }
        write_reply(reply, out)
    }
}

fn write_reply(reply: Reply<'_>, out: &mut impl Write) -> io::Result<()> {
    serde_json::to_writer(&mut *out, &reply)?;
    out.write_all(b"\n")?;
    out.flush()
}

pub fn serve() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut out = io::BufWriter::new(io::stdout().lock());
    let mut line = Vec::new();
    let mut scanner = Scanner::default();
    loop {
        line.clear();
        let length = (&mut input)
            .take(FRAME_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if length == 0 {
            return Ok(());
        }
        if length as u64 > FRAME_BYTES || line.last() != Some(&b'\n') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        scanner.scan(&serde_json::from_slice(&line)?, &mut out)?;
    }
}
