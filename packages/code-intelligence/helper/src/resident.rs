use ast_grep_core::{tree_sitter::StrDoc, AstGrep, Pattern};
use corral_code_helper::{
    lang::lang_for,
    outline, scan,
    scan_lang::{scan_lang_for_path, ScanLang, LANG_INFOS},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::sync::LazyLock;

const TIDY: &str = include_str!(concat!(env!("OUT_DIR"), "/tidy.yml"));
static RULES: LazyLock<Result<scan::Rules, String>> = LazyLock::new(|| scan::parse_rules(TIDY));
const MAX_FRAME: u64 = 16 << 20;
const MAX_ITEMS: usize = 512;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    path: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: u64,
    op: String,
    #[serde(default)]
    files: Vec<Source>,
    #[serde(default)]
    query: String,
}

fn valid(source: &Source) -> bool {
    !source.path.is_empty()
        && source.text.len() <= 1024 * 1024
        && source.path.len() <= 2000
        && !source.path.contains(['\\', ':', '\0'])
        && source.path.split('/').all(|component| {
            !matches!(component, "" | "." | ".." | ".git" | ".corral")
                && !component.starts_with(".env")
        })
}

fn query(file: &Source, lang: ScanLang, op: &str, needle: &str) -> Result<Vec<Value>, ()> {
    let path = &file.path;
    let text = &file.text;
    if op == "scan" {
        let rules = RULES.as_ref().map_err(|_| ())?;
        return scan::scan_source(path, lang, text, rules, false)
            .map_err(|_| ())?
            .into_iter()
            .map(|item| serde_json::to_value(item).map_err(|_| ()))
            .collect();
    }
    if op == "references" {
        return Ok(outline::identifier_hits(text, lang, needle)
            .into_iter()
            .take(MAX_ITEMS + 1)
            .map(|(line, column)| json!({"file":path,"line":line,"column":column,"name":needle}))
            .collect());
    }
    if op == "search" {
        let pattern = Pattern::try_new(needle, lang).map_err(|_| ())?;
        if pattern.has_error() {
            return Err(());
        }
        let tree = AstGrep::<StrDoc<ScanLang>>::try_new(text, lang).map_err(|_| ())?;
        let root = tree.root();
        return Ok(root.find_all(pattern).take(MAX_ITEMS+1).map(|found|{
            let pos=found.start_pos();
            json!({"file":path,"line":pos.line()+1,"column":pos.column(found.get_node()),"kind":found.kind()})
        }).collect());
    }
    let language = lang_for(
        Path::new(path)
            .extension()
            .and_then(|s| s.to_str())
            .ok_or(())?,
    )
    .ok_or(())?;
    let parsed = outline::extract(text, language, lang);
    match op {
        "outline"=>Ok(parsed.symbols.into_iter().filter(|symbol|symbol.name.contains(needle)).take(MAX_ITEMS+1)
            .map(|symbol|json!({"file":path,"name":symbol.name,"kind":symbol.kind,"line":symbol.start_line,"endLine":symbol.end_line,"column":symbol.start_col.saturating_sub(1),"parent":symbol.parent})).collect()),
        "imports"=>Ok(parsed.imports.into_iter().filter(|name|name.contains(needle)).take(MAX_ITEMS+1)
            .map(|name|json!({"file":path,"name":name})).collect()),
        "calls"=>Ok(parsed.calls.ok_or(())?.into_iter().filter(|call|needle.is_empty()||call.name==needle||call.in_symbol==needle).take(MAX_ITEMS+1)
            .map(|call|json!({"file":path,"name":call.name,"caller":call.in_symbol,"line":call.line,"column":call.col,"kind":call.kind})).collect()),
        _=>Err(()),
    }
}

fn handle(req: &Request) -> Result<Value, &'static str> {
    let id = req.id;
    let op = req.op.as_str();
    if op == "hello" {
        let languages:Vec<_>=LANG_INFOS.iter().map(|info|json!({"id":info.id,"extensions":info.extensions,"graph":!info.extract_extensions.is_empty()})).collect();
        return Ok(
            json!({"id":id,"protocol":1,"parser":"corral-graph-1","languages":languages,"rules":env!("CORRAL_TIDY_FILES").parse::<usize>().unwrap()}),
        );
    }
    if !matches!(
        op,
        "scan" | "outline" | "imports" | "calls" | "references" | "search"
    ) || req.query.len() > 4096
        || (matches!(op, "references" | "search") && req.query.trim().is_empty())
        || req.files.is_empty()
        || req.files.len() > 128
        || !req.files.iter().all(valid)
    {
        return Err("invalid_request");
    }
    let mut items = Vec::new();
    let mut unsupported = Vec::new();
    let mut errors = Vec::new();
    let mut rules = std::collections::BTreeSet::new();
    let mut scanned = 0;
    let mut truncated = false;
    for file in &req.files {
        let path = Path::new(&file.path);
        let Some(lang) = scan_lang_for_path(path) else {
            unsupported.push(&file.path);
            continue;
        };
        let applicable = match op {
            "scan" => RULES.as_ref().map_err(|_| "invalid_rules")?.supports(lang),
            "search" => true,
            _ => path
                .extension()
                .and_then(|ext| ext.to_str())
                .and_then(lang_for)
                .is_some(),
        };
        if !applicable {
            unsupported.push(&file.path);
            continue;
        }
        if op == "scan" {
            let active = RULES.as_ref().map_err(|_| "invalid_rules")?;
            rules.extend(active.rule_ids(&file.path, lang));
        }
        match query(file, lang, op, &req.query) {
            Err(()) => errors.push(&file.path),
            Ok(rows) => {
                scanned += 1;
                let remaining = MAX_ITEMS - items.len();
                if rows.len() > remaining {
                    truncated = true;
                }
                items.extend(rows.into_iter().take(remaining));
            }
        }
    }
    Ok(
        json!({"id":id,"items":items,"unsupported":unsupported,"truncated":truncated,
        "rules":rules,"summary":{"files":scanned,"errors":errors,"matches":items.len()}}),
    )
}

pub fn serve() {
    let mut input = io::stdin().lock();
    let mut output = io::BufWriter::new(io::stdout().lock());
    loop {
        let mut line = Vec::new();
        match input
            .by_ref()
            .take(MAX_FRAME + 1)
            .read_until(b'\n', &mut line)
        {
            Ok(0) | Err(_) => break,
            Ok(size) if size as u64 > MAX_FRAME => break,
            _ => {}
        }
        let response = match serde_json::from_slice::<Request>(&line) {
            Ok(req) => std::panic::catch_unwind(|| handle(&req))
                .unwrap_or(Err("parse_error"))
                .unwrap_or_else(|e| json!({"id":req.id,"error":e})),
            Err(_) => json!({"id":0,"error":"invalid_request"}),
        };
        if writeln!(output, "{response}").is_err() || output.flush().is_err() {
            break;
        }
    }
}
