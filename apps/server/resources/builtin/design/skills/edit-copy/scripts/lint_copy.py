#!/usr/bin/env python3
"""Flag generic phrase patterns and claims that require evidence review."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, NoReturn

# Keep UTF-8 output stable on Windows consoles with legacy code pages.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")


def die(message: str) -> NoReturn:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(2)


WATCHLIST_LANGUAGES = {"en", "ko", "ja"}

# Latin-script letters and digits. Latin terms match only as whole words, so
# "robust" does not match "robustness"; Hangul or kana next to a Latin term
# does not block the match, which keeps mixed-script copy covered.
LATIN = "A-Za-z0-9\u00c0-\u024f"
LATIN_BEFORE = f"(?<![{LATIN}])"
LATIN_AFTER = f"(?![{LATIN}])"
LATIN_WORD = r"[A-Za-z]+(?:-[A-Za-z]+)*"
SINGLE_LATIN_WORD = re.compile(LATIN_WORD)
# The last word of a multi-word phrase, such as "changer" in "game changer".
LAST_LATIN_WORD = re.compile(rf"(.*\s)({LATIN_WORD})", re.DOTALL)
# Function words keep their exact form, so "more than just" does not match
# "more than justly" and "transform your" does not match "transform yours".
FUNCTION_WORDS = frozenset((
    "a", "an", "the", "and", "or", "but", "than", "as",
    "at", "by", "for", "from", "in", "into", "of", "on", "to", "with",
    "i", "me", "my", "we", "us", "our", "you", "your", "it", "its",
    "they", "them", "their", "this", "that", "just", "not",
))
# Curly apostrophes map one character to one character, so offsets found in
# the normalized copy are offsets in the original text.
APOSTROPHES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'"})

# Latin letters, any digit, and the underscore end a number or a Latin unit.
NUMBER_EDGE = LATIN + r"_\d"

NUMERIC_PATTERNS = (
    # Only Latin letters, digits, and underscores block a match, so a price or
    # percentage next to Hangul or kana, as in 月額¥980から, is still found.
    re.compile(
        rf"(?<![{NUMBER_EDGE}])(?:\d+(?:[.,]\d+)?%|\$[0-9][0-9,]*(?:\.[0-9]+)?|"
        r"€[0-9][0-9.,]*|£[0-9][0-9.,]*|¥[0-9][0-9,]*|"
        r"\d+(?:[.,]\d+)?\s*(?:x|times|hours?|days?|users?|customers?))"
        rf"(?![{NUMBER_EDGE}])",
        re.IGNORECASE,
    ),
    # Korean and Japanese attach units and particles without spaces, so this
    # pattern guards only against Latin letters and digits on the left. A unit
    # must follow the number directly; only a magnitude such as 만 may be
    # followed by a space (10만 명), so "섹션 2 주요" is not a claim. A bare
    # four-digit year (2025년, 2025年) and a Japanese era year (令和7年) are
    # dates, not counts, and so is a day of the month: a day right after a
    # numbered month (3월 1일, 3月1日) or after 毎月 or 매월 (毎月1日), with or
    # without one space. A per-month amount still counts (月10時間, 月10日勤務,
    # 毎月10日間). 1분기 is a quarter, 4분의 1 and 4分の1 fractions, 3주년 an
    # anniversary, and 3주차, 1일차, 3년차, 1日目, 1年目, 3人目, and 第1日
    # ordinals, so none of them match; 5분의 투자 is still a duration.
    # Longer units come first, so 3개월 is not read as 3개, nor 10개국 as 10개.
    re.compile(
        r"(?<![\dA-Za-z_.,])(?<!令和)(?<!平成)(?<!昭和)(?<!第)(?!\d{4}[년年])"
        r"(?!(?:(?<=\d[월月])|(?<=\d[월月] )|(?<=毎月)|(?<=毎月 )|(?<=매월)|(?<=매월 ))"
        r"\d+[일日](?![間간]))"
        r"\d+(?:[.,]\d+)*(?:[만억천万億千] ?)?"
        r"(?:%|％|시간|분(?!기|의 ?\d)|초|일(?!차)|주(?![년차])|개월|개사|개년|개국어|개국|개|"
        r"년(?!차)|배|명|원|곳|時間|分(?!の ?\d)|秒|日(?!目)|週間|か月|ヶ月|カ月|年(?!目)|個|倍|"
        r"人(?!目)|名|円|社|件)"
    ),
)

UNIVERSAL_PATTERNS = (
    re.compile(
        LATIN_BEFORE
        + r"(always|never|everyone|every team|all users|guaranteed|#1|number one)"
        + LATIN_AFTER,
        re.IGNORECASE,
    ),
    re.compile(r"(?<![가-힣])(?:항상(?!성)|언제나|모든|무조건|누구나)"),
    # 必ずしも means "not necessarily"; 非常に, 正常に, and 通常 are not "always".
    re.compile(r"必ず(?!しも)|すべての|全ての|(?<![\u4e00-\u9fff])常に|いつでも|誰でも"),
)


def load_watchlist() -> list[dict[str, str]]:
    path = Path(__file__).resolve().parent.parent / "references" / "phrase-watchlist.txt"
    entries: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("|")
        if len(parts) != 3:
            die(f"invalid watchlist line {number}: expected language|phrase|category")
        language, phrase, category = (part.strip() for part in parts)
        if language not in WATCHLIST_LANGUAGES:
            die(
                f"invalid watchlist line {number}: language must be one of "
                f"{sorted(WATCHLIST_LANGUAGES)}"
            )
        if not phrase:
            die(f"invalid watchlist line {number}: phrase must be non-empty")
        if not category:
            die(f"invalid watchlist line {number}: category must be non-empty")
        key = (language, phrase.casefold())
        if key in seen:
            die(f"invalid watchlist line {number}: duplicate phrase {phrase!r}")
        seen.add(key)
        entries.append({"language": language, "phrase": phrase, "category": category})
    return entries


def line_col(text: str, offset: int) -> tuple[int, int]:
    line = text.count("\n", 0, offset) + 1
    last_break = text.rfind("\n", 0, offset)
    column = offset + 1 if last_break == -1 else offset - last_break
    return line, column


def phrase_pattern(phrase: str) -> re.Pattern[str]:
    """Compile a watchlist phrase; Latin terms match whole words only.

    A single Latin word, or the last word of a multi-word Latin phrase, also
    matches its plain inflections (s, es, d, ed, ing, ly, and ing after a
    dropped final e), so "empower" matches "empowers" and "game changer"
    matches "game changers", but "robust" does not match "robustness". A
    function word such as "your" or "just" is not inflected, so "transform
    your" does not match "transform yours".
    """
    head, word = "", phrase
    if not SINGLE_LATIN_WORD.fullmatch(phrase):
        last = LAST_LATIN_WORD.fullmatch(phrase)
        if last:
            head, word = last.group(1), last.group(2)
    if SINGLE_LATIN_WORD.fullmatch(word) and word.casefold() not in FUNCTION_WORDS:
        forms = [f"{re.escape(word)}(?:s|es|d|ed|ing|ly)?"]
        if word.endswith("e"):
            forms.append(f"{re.escape(word[:-1])}ing")
        body = re.escape(head) + "(?:" + "|".join(forms) + ")"
    else:
        body = re.escape(phrase)
    if re.match(f"[{LATIN}]", phrase[0]):
        body = LATIN_BEFORE + body
    if re.match(f"[{LATIN}]", phrase[-1]):
        body = body + LATIN_AFTER
    return re.compile(body, re.IGNORECASE)


def scan(text: str) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    search = text.translate(APOSTROPHES)

    # Match against a same-length copy of the original text so offsets stay
    # correct even when casefolding would change string length, and report
    # the original characters. Prefer the longest phrase when one watchlist
    # phrase contains another at the same position.
    raw_matches: list[tuple[int, int, dict[str, str]]] = []
    for entry in load_watchlist():
        pattern = phrase_pattern(entry["phrase"].translate(APOSTROPHES))
        for match in pattern.finditer(search):
            raw_matches.append((match.start(), match.end(), entry))
    raw_matches.sort(key=lambda item: (item[0], -item[1]))
    kept: list[tuple[int, int, dict[str, str]]] = []
    for start, end, entry in raw_matches:
        if any(start >= k_start and end <= k_end for k_start, k_end, _ in kept):
            continue
        kept.append((start, end, entry))

    for start, end, entry in kept:
        line, column = line_col(text, start)
        findings.append({
            "type": "watchlist-phrase",
            "language": entry["language"],
            "category": entry["category"],
            "match": text[start:end],
            "line": line,
            "column": column,
            "action": "Review context and replace with a supported mechanism, constraint, or outcome when possible.",
        })

    # The English and CJK numeric patterns can both match "40%"; keep one.
    numeric_spans: list[tuple[int, int]] = []
    for pattern in NUMERIC_PATTERNS:
        for match in pattern.finditer(search):
            numeric_spans.append((match.start(), match.end()))
    numeric_spans.sort(key=lambda span: (span[0], -span[1]))
    kept_spans: list[tuple[int, int]] = []
    for start, end in numeric_spans:
        if any(start < k_end and end > k_start for k_start, k_end in kept_spans):
            continue
        kept_spans.append((start, end))
    for start, end in kept_spans:
        line, column = line_col(text, start)
        findings.append({
            "type": "numeric-claim",
            "category": "evidence-required",
            "match": text[start:end],
            "line": line,
            "column": column,
            "action": "Verify the number, date, scope, and source. A match is not evidence that the claim is false.",
        })

    # A universal word inside a reported watchlist phrase, such as 누구나 in
    # 누구나 쉽게, is already covered by that finding.
    for pattern in UNIVERSAL_PATTERNS:
        for match in pattern.finditer(search):
            if any(
                match.start() >= k_start and match.end() <= k_end
                for k_start, k_end, _ in kept
            ):
                continue
            line, column = line_col(text, match.start())
            findings.append({
                "type": "universal-claim",
                "category": "scope-claim",
                "match": text[match.start():match.end()],
                "line": line,
                "column": column,
                "action": "Check whether the universal scope is directly supported.",
            })

    findings.sort(key=lambda item: (item["line"], item["column"], item["type"]))
    return {
        "finding_count": len(findings),
        "findings": findings,
        "note": (
            "Matches are review prompts, not automatic failures and not signs of "
            "authorship. Determine support from the grounded content inventory."
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Flag generic marketing phrases and evidence-sensitive claims."
    )
    parser.add_argument(
        "input",
        nargs="?",
        type=Path,
        help="Text or Markdown file. Reads stdin when omitted.",
    )
    parser.add_argument("--format", choices=("text", "json"), default="text")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    if args.input:
        try:
            text = args.input.read_text(encoding="utf-8")
        except FileNotFoundError:
            die(f"file not found: {args.input}")
        except IsADirectoryError:
            die(f"not a file: {args.input}")
        except UnicodeDecodeError:
            die(f"not UTF-8 text: {args.input}")
    else:
        text = sys.stdin.read()

    result = scan(text)
    if args.format == "json":
        rendered = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    else:
        lines = [f"{result['finding_count']} review item(s)"]
        for item in result["findings"]:
            lines.append(
                f"{item['line']}:{item['column']} "
                f"[{item['category']}] {item['match']!r} — {item['action']}"
            )
        lines.append(result["note"])
        rendered = "\n".join(lines) + "\n"

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
