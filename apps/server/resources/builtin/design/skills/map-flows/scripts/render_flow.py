#!/usr/bin/env python3
"""Render a flow map as a self-contained HTML page or a Mermaid flowchart.

The page chrome comes from assets/flow-page-template.html and its wording from
assets/flow-page-strings.json. The map is drawn as state cards wired together:
the default route comes first, every row is an action, wires that lead down
the page run on the right and wires that lead back up run on the left. Line
style and a status word carry the evidence, never color alone. The drawing
keeps its full size and scrolls sideways when its column is narrower. A list
built from the same cards is the accessible map at every width and replaces
the drawing on narrow screens; print repeats the drawing in bands cut between
cards, so no card splits across pages.

Rendering shows the declared map and the recorded runs. It tests nothing.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import unicodedata
from html import escape
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from analyze_flow import analyze, judged_layer, load_checked, varying_conditions  # noqa: E402
from validate_flow import add_run_arguments, die, parse_literal  # noqa: E402

ASSETS = Path(__file__).resolve().parent.parent / "assets"
LANGUAGES = ("en", "ko", "ja")

CARD_W = 360
PAD_X = 14
TEXT_X = 40
HEAD_H = 54
LINE_H = 17
META_H = 15
# Narrowest meta column kept beside a row's status before the status takes its own line.
CJK_RUN = re.compile("[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")
META_FLOOR = 120
CARD_GAP = 26
DIVIDER_H = 30
EDGE_GAP = 20
TRACK = 13
ARROW = 7
EVIDENCE_ORDER = ("measured", "observed", "inferred", "unknown")
RECOVERY_RANK = {"recoverable": 0, "exit-only": 1, "trapped": 2}
# Widest drawing that sits at full size beside the key. The template's
# container query puts the key beside the drawing only where the column left
# for the drawing is at least this wide; a page with a wider drawing keeps
# every key above its drawing.
KEY_BESIDE_MAX = 568

KANA = re.compile(r"[\u3041-\u309f\u30a0-\u30ff\u31f0-\u31ff\uff66-\uff9d]")
HANGUL = re.compile(r"[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]")
HIRAGANA = re.compile(r"[\u3041-\u309f]")
KATAKANA = re.compile(r"[\u30a0-\u30ff]")
HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
# Line-break rules for a word broken per character: closing marks, small kana,
# and the long vowel mark never start a line; opening marks never end one.
NO_LINE_START = frozenset(
    "、。，．・：；？！ー)]）」』】〕〉》’”"
    "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ々ゝゞヽヾ"
)
NO_LINE_END = frozenset("([（「『【〔〈《‘“")
CLOSING_MARKS = frozenset(")]）」』】〕〉》’”")


class Strings:
    def __init__(self, language: str) -> None:
        bank = json.loads((ASSETS / "flow-page-strings.json").read_text(encoding="utf-8"))
        self.language = language
        self.table = bank[language]
        # Joins chrome words such as a status and its input: " · " in English
        # and Korean, "・" with no spaces in Japanese.
        self.separator = self.table["separator"]

    def __call__(self, key: str, **values: Any) -> str:
        text = self.table[key]
        return text.format(**values) if values else text


# --- Language of map text ---------------------------------------------------
# The chrome is in the page language; labels and actions are in whatever
# language the map was written in. Kana marks Japanese and Hangul marks
# Korean. Latin or Han-only text gives no sign of its language, so it keeps
# the page's.


def text_lang(text: str, language: str) -> str:
    if language != "ja" and KANA.search(text):
        return "ja"
    if language != "ko" and HANGUL.search(text):
        return "ko"
    return ""


def lang_attr(text: str, language: str) -> str:
    lang = text_lang(text, language)
    return f' lang="{lang}"' if lang else ""


def local(text: str, language: str) -> str:
    """Map text, escaped, in a span that names its language when it differs from the page."""
    lang = text_lang(text, language)
    return f'<span lang="{lang}">{escape(text)}</span>' if lang else escape(text)


def localized(strings: Strings, key: str, **values: str) -> str:
    """A page string with map text inserted, each value escaped and tagged with its language."""
    marks = {name: f"\x00{index}\x00" for index, name in enumerate(values)}
    text = escape(strings(key, **marks))
    for name, mark in marks.items():
        text = text.replace(mark, local(values[name], strings.language))
    return text


# --- Text metrics -----------------------------------------------------------
# SVG cannot measure text without a browser, so widths are estimated per
# character class. The estimates run slightly wide so text never overflows.


def char_width(char: str) -> float:
    if unicodedata.east_asian_width(char) in ("W", "F"):
        return 1.0
    if char == " ":
        return 0.3
    if char in "ilI.,:;'|!·“”‘’()[]":
        return 0.34
    if char in "mwMW@":
        return 0.9
    if char.isupper() or char.isdigit():
        return 0.68
    return 0.56


def text_width(text: str, size: float) -> float:
    return sum(char_width(char) for char in text) * size


def tracked_width(text: str, size: float, tracking: float) -> float:
    """Width of text set with letter-spacing, given in em."""
    return text_width(text, size) + tracking * size * len(text)


def truncate(text: str, size: float, width: float) -> str:
    if text_width(text, size) <= width:
        return text
    kept = ""
    for char in text:
        if text_width(kept + char + "…", size) > width:
            break
        kept += char
    return kept.rstrip() + "…"


def break_pieces(text: str, size: float, width: float) -> list[tuple[str, str]]:
    """Pieces a line may break between, each with its glue: a space, or nothing inside a word.

    Words break at spaces. A word with kana or kanji, which Japanese writes
    without spaces, or a word wider than the line, also breaks inside: between
    any two wide characters, and around a run of Latin letters or digits,
    which stays whole unless it alone is wider than the line.
    """
    pieces: list[tuple[str, str]] = []
    for word in text.split(" "):
        if text_width(word, size) <= width and not (KANA.search(word) or HAN.search(word)):
            pieces.append((" ", word))
            continue
        runs: list[str] = []
        for char in word:
            if runs and char_width(char) != 1.0 and char_width(runs[-1][-1]) != 1.0:
                runs[-1] += char
            else:
                runs.append(char)
        glue = " "
        for run in runs:
            for part in list(run) if text_width(run, size) > width else [run]:
                pieces.append((glue, part))
                glue = ""
    return pieces


def join_pieces(pieces: list[tuple[str, str]]) -> str:
    return "".join((glue if index else "") + piece for index, (glue, piece) in enumerate(pieces))


def greedy_lines(text: str, size: float, width: float) -> list[str]:
    """Greedy wrap on the break pieces.

    A break inside a word keeps closing marks and small kana off the start of
    a line and opening marks off its end, carrying whole pieces to the next
    line.
    """
    lines: list[str] = []
    current: list[tuple[str, str]] = []
    for glue, piece in break_pieces(text, size, width):
        if not current or text_width(join_pieces(current + [(glue, piece)]), size) <= width:
            current.append((glue, piece))
            continue
        carry = [(glue, piece)]
        while (
            len(current) > 1
            and carry[0][0] == ""
            and (carry[0][1][:1] in NO_LINE_START or current[-1][1][-1:] in NO_LINE_END)
        ):
            carry.insert(0, current.pop())
        lines.append(join_pieces(current).rstrip())
        current = carry
    if current:
        lines.append(join_pieces(current))
    return lines or [""]


def pair_score(last: str, first: str) -> int:
    """How well a break between two characters falls in unspaced Japanese.

    After punctuation or a particle is good; inside a katakana word, after the
    honorific prefix お or ご, or before a particle, is not.
    """
    if last in "、。，．":
        return 2
    if last in CLOSING_MARKS:
        # A particle after a quoted label belongs with it: 「保存」を.
        return -1 if HIRAGANA.match(first) else 2
    if first in NO_LINE_END:
        return 1
    if last in "おご" and HAN.match(first):
        return -2
    if HIRAGANA.match(last) and not HIRAGANA.match(first):
        return 1
    if KATAKANA.match(last) and KATAKANA.match(first):
        return -2
    if char_width(last) == 1.0 and char_width(first) == 1.0 and not HIRAGANA.match(last):
        return -1
    return 0


def break_score(lines: list[str]) -> int:
    """How well the line breaks fall, summed over every break."""
    return sum(pair_score(before[-1], after[0]) for before, after in zip(lines, lines[1:]) if before and after)


def phrase_lines(pieces: list[tuple[str, str]], size: float, width: float, count: int) -> list[str] | None:
    """The best split of unspaced text into exactly count lines that each fit, or None.

    Every break position is considered, not only the greedy ones, so a break
    can fall after a particle even when the line could hold more. Splits are
    ranked by fewest lines of under two characters, then the best breaks
    (pair_score; a break at a space scores 0, and one inside 「…」 or another
    pair of marks costs 2 more), then the most even lines. Kinsoku holds: no
    line starts with a closing mark, small kana, or ー, and none ends with an
    opening mark.
    """
    total = len(pieces)
    depth = [0]  # paired marks still open before each piece
    for _, piece in pieces:
        opened = sum(char in NO_LINE_END for char in piece)
        closed = sum(char in CLOSING_MARKS for char in piece)
        depth.append(max(0, depth[-1] + opened - closed))

    def line(start: int, stop: int) -> str:
        return join_pieces(pieces[start:stop])

    memo: dict[tuple[int, int], tuple[int, int, float, tuple[int, ...]] | None] = {}

    def best(start: int, lines_left: int) -> tuple[int, int, float, tuple[int, ...]] | None:
        if (start, lines_left) in memo:
            return memo[(start, lines_left)]
        result = None
        if lines_left == 1:
            measure = text_width(line(start, total), size)
            if measure <= width:
                result = (0 if measure >= 2 * size else -1, 0, measure, ())
        else:
            for stop in range(start + 1, total):
                text = line(start, stop)
                measure = text_width(text, size)
                if measure > width:
                    break
                glue, piece = pieces[stop]
                if glue == "" and (piece[:1] in NO_LINE_START or text[-1:] in NO_LINE_END):
                    continue
                rest = best(stop, lines_left - 1)
                if rest is None:
                    continue
                score = pair_score(text[-1], piece[0]) if glue == "" else 0
                candidate = (
                    rest[0] + (0 if measure >= 2 * size else -1),
                    rest[1] + score - (2 if depth[stop] > 0 else 0),
                    min(measure, rest[2]),
                    (stop,) + rest[3],
                )
                if result is None or candidate[:3] > result[:3]:
                    result = candidate
        memo[(start, lines_left)] = result
        return result

    found = best(0, count)
    if found is None:
        return None
    edges = (0,) + found[3] + (total,)
    return [line(start, stop) for start, stop in zip(edges, edges[1:])]


def wrap_text(text: str, size: float, width: float, max_lines: int, pretty: bool = False) -> list[str]:
    """Wrap text into at most max_lines lines; the last line ends with an ellipsis when text is cut.

    With pretty, the line count holds and the breaks move. Unspaced text, such
    as Japanese, takes the best split over every break position
    (phrase_lines). Spaced text with a short last line, or with a poor break,
    makes the measure narrow step by step; the lines kept first avoid a last
    line of one character, then break best, then are the most even.
    """
    lines = greedy_lines(text, size, width)
    pieces = break_pieces(text, size, width)
    if pretty and 1 < len(lines) <= max_lines and any(glue == "" for glue, _ in pieces):
        lines = phrase_lines(pieces, size, width, len(lines)) or lines
    elif pretty and 1 < len(lines) <= max_lines and (
        text_width(lines[-1], size) < width / 3 or break_score(lines) < 0
    ):

        def key(candidate: list[str]) -> tuple[bool, int, float]:
            lone = text_width(candidate[-1], size) < 2 * size
            return (not lone, break_score(candidate), min(text_width(line, size) for line in candidate))

        best = lines
        for step in range(1, 41):
            candidate = greedy_lines(text, size, width * (1 - step / 80))
            if len(candidate) > len(lines):
                break
            if key(candidate) > key(best):
                best = candidate
        lines = best
    if len(lines) > max_lines:
        rest = " ".join(lines[max_lines - 1:])
        lines = lines[: max_lines - 1] + [truncate(rest, size, width)]
    return lines


def wrap_parts(parts: list[str], size: float, width: float, separator: str = " · ") -> list[list[str]]:
    """Wrap parts joined by a separator, breaking between parts first so a part such as "in a menu" stays whole.

    Nothing is cut: a part wider than the line wraps onto as many lines as it
    needs, with the same phrase-aware breaks as labels and actions.
    """
    lines: list[list[str]] = []
    current: list[str] = []
    for part in parts:
        if text_width(separator.join(current + [part]), size) <= width:
            current.append(part)
            continue
        if current:
            lines.append(current)
        pieces = wrap_text(part, size, width, len(part) + 1, pretty=True)
        lines.extend([piece] for piece in pieces[:-1])
        current = [pieces[-1]]
    if current:
        lines.append(current)
    return lines or [[""]]


# --- Shared view model ------------------------------------------------------


def condition_value(name: str, value: Any, strings: Strings) -> str:
    """One recorded condition in words: a scenario, journey, viewport, or locale."""
    if value is None:
        return strings("locale_unrecorded")
    if name == "scenario" and value == "default":
        return strings("scenario_default")
    return str(value)


def results_by_input(item: dict[str, Any], strings: Strings) -> list[tuple[str, str]]:
    """Label and result of each latest step result, one line per input method.

    An input method whose latest results differ between conditions gets one
    line per set of conditions, naming the conditions that differ.
    """
    lines: list[tuple[str, str]] = []
    for name, summary in item["latest_by_input"].items():
        entries = [entry for entry in item["latest_by_conditions"] if entry["input"] == name]
        word = strings(f"input_{name}")
        if len({entry["result"] for entry in entries}) <= 1:
            lines.append((word, summary))
            continue
        differ = [
            key
            for key in ("journey", "scenario", "viewport", "locale")
            if len({entry[key] for entry in entries}) > 1
        ]
        for entry in entries:
            label = strings.separator.join([word] + [condition_value(key, entry[key], strings) for key in differ])
            lines.append((label, entry["result"]))
    return lines


def transition_status(item: dict[str, Any], strings: Strings) -> dict[str, Any]:
    """Words and classes for one transition's evidence."""
    latest = item["latest_by_input"]
    broken = [name for name, result in latest.items() if result in ("blocked", "diverged")]
    if broken:
        word = "diverged" if any(latest[name] == "diverged" for name in broken) else "blocked"
        inputs = strings("list_separator").join(strings(f"input_{name}") for name in broken)
        # Broken under every recorded condition: the wire is drawn as broken, with a stop at its end.
        # Broken under some: the wire keeps its line, a stop marks its start, and the words say which input failed.
        partial = any(entry["result"] == "reached" for entry in item["latest_by_conditions"])
        return {
            "key": "measured" if partial else "drift",
            "wire": "is-measured" if partial else "is-drift",
            "partial": partial,
            "tone": "problem",
            "short": f"{strings('status_' + word)}{strings.separator}{inputs.upper()}",
            "long": f"{strings('result_' + word).capitalize()}{strings.separator}{inputs}",
        }
    state = item["evidence_state"]
    short = {"measured": "status_verified", "observed": "status_seen", "inferred": "status_inferred", "unknown": "status_unknown"}[state]
    tone = {"measured": "verified", "observed": "plain", "inferred": "plain", "unknown": "attention"}[state]
    long = strings(f"ev_{state}")
    if item["stale"]:
        long = f"{long}{strings.separator}{strings('stale')}"
        tone = "attention"
    return {"key": state, "wire": f"is-{state}", "partial": False, "tone": tone, "short": strings(short), "long": long}


def condition_words(literals: list[str], strings: Strings) -> str:
    words = []
    for literal in literals:
        fact, positive = parse_literal(literal)
        words.append(fact if positive else strings("row_not", fact=fact))
    return strings("and").join(words)


def journey_states(flow: dict[str, Any], journey: dict[str, Any]) -> set[str]:
    """States the journey can ever enter, ignoring guards."""
    outgoing: dict[str, list[str]] = {}
    for item in flow["transitions"]:
        outgoing.setdefault(item["from"], []).append(item["to"])
    seen = {journey["entry"]}
    frontier = [journey["entry"]]
    while frontier:
        for target in outgoing.get(frontier.pop(), []):
            if target not in seen:
                seen.add(target)
                frontier.append(target)
    return seen


def order_states(
    flow: dict[str, Any], journey: dict[str, Any], route: list[str], reachable: set[str]
) -> tuple[list[str], int | None]:
    """Reading order, and the position where states off the default route begin.

    The default route comes first in route order and ends on its goal. The
    other reachable states follow depth-first, then other goals, then ways
    out. Without a route there is no split: states follow depth-first from the
    entry and end on ways out and goals.
    """
    position = {transition_id: index for index, transition_id in reversed(list(enumerate(route)))}
    outgoing: dict[str, list[dict[str, Any]]] = {}
    for index, item in enumerate(flow["transitions"]):
        outgoing.setdefault(item["from"], []).append({**item, "_index": index})
    for items in outgoing.values():
        items.sort(key=lambda item: (position.get(item["id"], len(route)), item["_index"]))

    walked: list[str] = []
    stack = [journey["entry"]]
    while stack:
        state_id = stack.pop()
        if state_id in walked:
            continue
        walked.append(state_id)
        for item in reversed(outgoing.get(state_id, [])):
            if item["to"] not in walked:
                stack.append(item["to"])
    exits = [state_id for state_id in journey.get("exits") or [] if state_id in reachable]
    goals = [state_id for state_id in journey["success"] if state_id in reachable]
    if not route:
        ends = exits + [state_id for state_id in goals if state_id not in exits]
        return [state_id for state_id in walked if state_id not in ends] + ends, None

    targets = {item["id"]: item["to"] for item in flow["transitions"]}
    head = [journey["entry"]]
    for transition_id in route:
        if targets[transition_id] not in head:
            head.append(targets[transition_id])
    ends = [state_id for state_id in goals + exits if state_id not in head]
    tail = [state_id for state_id in walked if state_id not in head and state_id not in ends]
    tail += list(dict.fromkeys(ends))
    return head + tail, (len(head) if tail else None)


def default_route(journey_result: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    """The layer and result that the default scenario is drawn from."""
    scenario = journey_result["scenarios"][0]
    as_built, intended = scenario["as_built"], scenario["intended"]
    if as_built is not None and as_built["meets_expectation"]:
        return "as-built", as_built
    if intended is not None and intended["meets_expectation"]:
        return "intended", intended
    judged = judged_layer(scenario)
    return (judged[0], judged[1]) if judged else (None, None)


def failure_verdicts(journey_result: dict[str, Any]) -> dict[str, str]:
    """Worst recovery of each failure state across every scenario.

    Each scenario is read on the layer the Scenarios table judges, so a
    failure card never contradicts the table.
    """
    recovery: dict[str, str] = {}
    for scenario in journey_result["scenarios"]:
        judged = judged_layer(scenario)
        if judged is None:
            continue
        for failure in judged[1]["failure_states"]:
            current = recovery.get(failure["state"])
            if current is None or RECOVERY_RANK[failure["recovery"]] > RECOVERY_RANK[current]:
                recovery[failure["state"]] = failure["recovery"]
    return recovery


# --- Map layout -------------------------------------------------------------


def build_cards(
    flow: dict[str, Any],
    journey: dict[str, Any],
    journey_result: dict[str, Any],
    overlay: dict[str, dict[str, Any]],
    strings: Strings,
) -> dict[str, Any]:
    """The one view model behind the drawing, its print bands, and the list version."""
    states = {item["id"]: item for item in flow["states"]}
    _, result = default_route(journey_result)
    route = result["route"] if result and result["meets_expectation"] else []
    reachable = journey_states(flow, journey)
    order, split = order_states(flow, journey, route, reachable)
    recovery = failure_verdicts(journey_result)
    # Dead ends come from the scenario and layer the numbered route is drawn from.
    # A state on the route is never marked, even when a side trip can leave it
    # with no way on; that case, and dead ends under other scenarios or on the
    # product layer, are raised in Needs attention, where the scenario and layer
    # are named.
    dead = set(result["dead_ends"]) - set(result["route_states"]) if result else set()

    steps: dict[str, list[int]] = {}
    for number, transition_id in enumerate(route, start=1):
        steps.setdefault(transition_id, []).append(number)

    cards: list[dict[str, Any]] = []
    divider = None
    y = 8.0
    for position, state_id in enumerate(order):
        if position == split:
            divider = y
            y += DIVIDER_H
        state = states[state_id]
        label_lines = wrap_text(state["label"], 15, CARD_W - 2 * PAD_X, 2, pretty=True)
        head_h = HEAD_H + 19 * (len(label_lines) - 1)
        failure = state.get("role") == "failure"
        verdict = recovery.get(state_id)
        # (words, whether they name a problem); only problem roles take the problem color.
        roles: list[tuple[str, bool]] = []
        if state_id == journey["entry"]:
            roles.append((strings("role_start"), False))
        if state_id in journey["success"]:
            roles.append((strings("role_goal"), False))
        if state_id in (journey.get("exits") or []):
            roles.append((strings("role_exit"), False))
        if failure:
            # A failure no scenario enters has no verdict; it is never shown as recovering.
            words = strings("role_failure")
            if verdict:
                words += strings.separator + strings(f"recovery_{verdict}").upper()
            roles.append((words, True))
        elif state_id in dead:
            roles.append((strings("role_stuck"), True))
        if (failure and verdict in ("exit-only", "trapped")) or (not failure and state_id in dead):
            style = "card-stuck"
        elif failure:
            style = "card-failure"
        elif state_id in journey["success"]:
            style = "card-goal"
        else:
            style = ""

        rows = []
        row_y = y + head_h
        for item in flow["transitions"]:
            if item["from"] != state_id:
                continue
            info = overlay[item["id"]]
            status = transition_status(info, strings)
            action_lines = wrap_text(item["action"], 13, CARD_W - TEXT_X - PAD_X, 3, pretty=True)
            stays = item["to"] == state_id
            notes = []
            if item["intent"] == "none":
                notes.append(strings("row_unplanned"))
            elif item["intent"] == "proposed":
                notes.append(strings("row_proposed"))
            if item["actor"] == "system":
                notes.append(strings("row_system"))
            if item.get("visibility") in ("disclosed", "contextual"):
                notes.append(strings(f"row_{item['visibility']}"))
            destination = strings("row_stays") if stays else f"→ {states[item['to']]['label']}"
            full = CARD_W - TEXT_X - PAD_X
            status_width = tracked_width(status["short"], 10.5, 0.04) + 6
            column = full - status_width - 10
            parts = [destination] + notes
            # Latin words cannot break; Hangul, kana, and kanji runs can, so only a short run counts.
            widest = max(
                (text_width(word[:4] if CJK_RUN.search(word) else word, 11.5) for part in parts for word in part.split()),
                default=0.0,
            )
            # Beside the meta only while whole words still fit next to it; otherwise
            # the status gets its own lines, broken between inputs, never cut.
            status_inline = column >= META_FLOOR and widest <= column
            status_lines = [status["short"]]
            if not status_inline and status_width > full:
                # Break between inputs; "BLOCKED ·" stays with the first one.
                separator = strings("list_separator")
                pieces = status["short"].split(separator)
                status_lines, current = [], pieces[0]
                for piece in pieces[1:]:
                    if tracked_width(current + separator + piece, 10.5, 0.04) + 6 <= full:
                        current += separator + piece
                    else:
                        status_lines.append(current + separator.rstrip())
                        current = piece
                status_lines.append(current)
            meta = wrap_parts(parts, 11.5, column if status_inline else full, strings.separator)
            condition = (
                strings("row_if", conditions=condition_words(item["requires"], strings)) if item.get("requires") else ""
            )
            condition_lines = (
                wrap_text(condition, 11.5, CARD_W - TEXT_X - PAD_X, len(condition) + 1, pretty=True) if condition else []
            )
            status_rows = 0 if status_inline else len(status_lines)
            height = (
                10 + LINE_H * len(action_lines) + LINE_H
                + META_H * (len(meta) - 1 + len(condition_lines) + status_rows) + 8
            )
            rows.append(
                {
                    "id": item["id"],
                    "to": item["to"],
                    "y": row_y,
                    "h": height,
                    "action": item["action"],
                    "lines": action_lines,
                    "destination": None if stays else states[item["to"]]["label"],
                    "notes": notes,
                    "meta": meta,
                    "condition": condition,
                    "condition_lines": condition_lines,
                    "status": status,
                    "status_inline": status_inline,
                    "status_lines": status_lines,
                    "inputs": results_by_input(info, strings) if status["partial"] else [],
                    "steps": steps.get(item["id"], []),
                }
            )
            row_y += height
        cards.append(
            {
                "id": state_id,
                "y": y,
                "h": row_y - y,
                "head_h": head_h,
                "kind": strings(f"kind_{state['kind']}"),
                "roles": roles,
                "name": state["label"],
                "label": label_lines,
                "style": style,
                "rows": rows,
                "off_route": split is not None and position >= split,
            }
        )
        y = row_y + CARD_GAP
    return {"cards": cards, "route": route, "divider": divider}


def route_wires(cards: list[dict[str, Any]]) -> dict[str, Any]:
    """Give every wire a side, an entry slot on its target, and a track.

    A wire to a card further down the page runs on the right; a wire to a card
    further up runs on the left.
    """
    index = {card["id"]: position for position, card in enumerate(cards)}
    by_id = {card["id"]: card for card in cards}
    wires = []
    for card in cards:
        for row in card["rows"]:
            if row["to"] == card["id"] or row["to"] not in by_id:
                continue
            target = by_id[row["to"]]
            wires.append(
                {
                    "row": row,
                    "side": "right" if index[row["to"]] > index[card["id"]] else "left",
                    "sy": row["y"] + 19,
                    "target": target,
                    "ty": target["y"] + target["head_h"] / 2,
                }
            )

    # Entry slots: nearer sources take the slot closest to them, so wires never cross on arrival.
    for card in cards:
        for side in ("right", "left"):
            arriving = sorted(
                (wire for wire in wires if wire["target"] is card and wire["side"] == side),
                key=lambda wire: abs(wire["ty"] - wire["sy"]),
            )
            slots = max(1, int((card["head_h"] - 22) // 8) + 1)
            for position, wire in enumerate(arriving):
                slot = min(position, slots - 1)
                offset = 12 + slot * 8
                wire["ty"] = card["y"] + offset if side == "right" else card["y"] + card["head_h"] - offset

    tracks = {"right": 0, "left": 0}
    for side in ("right", "left"):
        placed: list[list[tuple[float, float]]] = []
        for wire in sorted((item for item in wires if item["side"] == side), key=lambda item: abs(item["ty"] - item["sy"])):
            low, high = sorted((wire["sy"], wire["ty"]))
            for track, spans in enumerate(placed):
                if all(high + 6 < start or low - 6 > end for start, end in spans):
                    spans.append((low, high))
                    wire["track"] = track
                    break
            else:
                placed.append([(low, high)])
                wire["track"] = len(placed) - 1
        tracks[side] = len(placed)
    return {"wires": wires, "tracks": tracks}


def stop_mark(center_x: float, center_y: float, halo: bool = False) -> str:
    """A red ×; with a halo when it sits on a line, so it reads over the wire and the route band."""
    path = (
        f"M{center_x - 3.5:.1f} {center_y - 3.5:.1f} L{center_x + 3.5:.1f} {center_y + 3.5:.1f} "
        f"M{center_x - 3.5:.1f} {center_y + 3.5:.1f} L{center_x + 3.5:.1f} {center_y - 3.5:.1f}"
    )
    return (f'<path class="stop-halo" d="{path}"/>' if halo else "") + f'<path class="stop" d="{path}"/>'


def band_cuts(layout: dict[str, Any], height: float) -> list[tuple[float, float]]:
    """Print bands, one per card, cut in the middle of the gap above each card.

    A page break can then fall between any two cards and never inside one.
    The cut above the first card off the route falls above the divider, so the
    divider stays with the cards it introduces.
    """
    first_off = next((card for card in layout["cards"] if card["off_route"]), None)
    cuts = [(layout["divider"] if card is first_off else card["y"]) - CARD_GAP / 2 for card in layout["cards"][1:]]
    edges = [0.0] + cuts + [float(height)]
    return list(zip(edges, edges[1:]))


def track_extent(routed: dict[str, Any]) -> dict[str, int]:
    """Room each side of the cards needs for its wire tracks."""
    return {side: (EDGE_GAP + (count - 1) * TRACK + 12 if count else 8) for side, count in routed["tracks"].items()}


def drawing_width(routed: dict[str, Any]) -> int:
    extent = track_extent(routed)
    return extent["left"] + CARD_W + extent["right"]


def draw_map(layout: dict[str, Any], routed: dict[str, Any], prefix: str, strings: Strings) -> tuple[str, str]:
    """The drawing as one SVG, and the print bands that reuse it with <use>."""
    cards, route = layout["cards"], set(layout["route"])
    language = strings.language
    wires = routed["wires"]
    left = track_extent(routed)["left"]
    width = drawing_width(routed)
    height = math.ceil(cards[-1]["y"] + cards[-1]["h"] + 8)

    # Paint order: route bands and every vertical run first, then the stubs that
    # leave and enter cards, then marks. A stub's halo then opens a short gap in
    # the long runs it crosses, which reads as passing under, and never chops a
    # stub. Halos have butt caps, so a wire's own halo never notches its corner.
    # A route band is one path under the whole wire, so it has no seam at the
    # corners; each stub repeats its piece of band over its own halo.
    runs: list[str] = []
    stubs: list[str] = []
    marks: list[str] = []
    for wire in sorted(wires, key=lambda item: (-abs(item["ty"] - item["sy"]), item["row"]["id"])):
        outward = 1 if wire["side"] == "right" else -1
        edge = left + CARD_W if outward == 1 else left
        track_x = edge + outward * (EDGE_GAP + wire["track"] * TRACK)
        sy, ty = wire["sy"], wire["ty"]
        direction = 1 if ty > sy else -1
        radius = min(7.0, abs(ty - sy) / 2)
        status = wire["row"]["status"]
        drift = status["key"] == "drift"
        end = edge + outward * (15 if drift else ARROW)
        turn_in, turn_out = sy + direction * radius, ty - direction * radius
        corner = track_x - outward * radius
        bend_in = f"Q{track_x:.1f} {sy:.1f} {track_x:.1f} {turn_in:.1f}"
        bend_out = f"Q{track_x:.1f} {ty:.1f} {corner:.1f} {ty:.1f} H{end:.1f}"
        first = f"M{edge:.1f} {sy:.1f} H{corner:.1f} {bend_in}"
        run = f"M{track_x:.1f} {turn_in:.1f} V{turn_out:.1f}"
        last = f"M{track_x:.1f} {turn_out:.1f} {bend_out}"
        whole = f"M{edge:.1f} {sy:.1f} H{corner:.1f} {bend_in} V{turn_out:.1f} {bend_out}"
        # Each piece starts its dashes as far into the pattern as the pieces before it are long.
        run_offset = abs(corner - edge) + radius * 1.15
        last_offset = run_offset + abs(turn_out - turn_in)
        classes = status["wire"]
        on_route = wire["row"]["id"] in route
        if on_route:
            runs.append(f'<path class="route-band" d="{whole}"/>')
        if abs(turn_out - turn_in) > 0.05:
            runs.append(f'<path class="wire {classes}" d="{run}" stroke-dashoffset="{run_offset:.1f}"/>')
        for path, offset in ((first, 0.0), (last, last_offset)):
            stubs.append(f'<path class="wire-halo" d="{path}"/>')
            if on_route:
                stubs.append(f'<path class="route-band" d="{path}"/>')
            dash = f' stroke-dashoffset="{offset:.1f}"' if offset else ""
            stubs.append(f'<path class="wire {classes}" d="{path}"{dash}/>')
        if drift:
            marks.append(stop_mark(edge + outward * 8, ty))
        else:
            base = edge + outward * ARROW
            marks.append(
                f'<path class="head {classes}" d="M{edge:.1f} {ty:.1f} L{base:.1f} {ty - 3.6:.1f} L{base:.1f} {ty + 3.6:.1f} Z"/>'
            )
        if status["partial"]:
            marks.append(stop_mark(edge + outward * 9, sy, halo=True))

    out = runs + stubs + marks
    if layout["divider"] is not None:
        label = strings("map_off_route").upper()
        top = layout["divider"]
        rule_x = left + tracked_width(label, 10.5, 0.06) + 10
        out.append(f'<text class="divider-label" x="{left}" y="{top + 9:.1f}">{escape(label)}</text>')
        out.append(
            f'<line class="divider-rule" x1="{rule_x:.1f}" y1="{top + 5.5:.1f}" x2="{left + CARD_W}" y2="{top + 5.5:.1f}"/>'
        )

    for card in cards:
        x, y = left, card["y"]
        group = f' class="{card["style"]}"' if card["style"] else ""
        out.append(f"<g{group}>")
        if card["rows"]:
            bottom = y + card["head_h"]
            out.append(
                f'<path class="card-head" d="M{x} {bottom:.1f} V{y + 6:.1f} A6 6 0 0 1 {x + 6} {y:.1f} '
                f'H{x + CARD_W - 6} A6 6 0 0 1 {x + CARD_W} {y + 6:.1f} V{bottom:.1f} Z"/>'
            )
        out.append(f'<text class="card-kind" x="{x + PAD_X}" y="{y + 21:.1f}">{escape(card["kind"])}</text>')
        if card["roles"]:
            words = escape(strings.separator).join(
                f'<tspan class="is-problem">{escape(text)}</tspan>' if problem else escape(text)
                for text, problem in card["roles"]
            )
            out.append(
                f'<text class="card-role" x="{x + CARD_W - PAD_X}" y="{y + 21:.1f}" text-anchor="end">{words}</text>'
            )
        name_lang = lang_attr(card["name"], language)
        for number, line in enumerate(card["label"]):
            out.append(
                f'<text class="card-label" x="{x + PAD_X}" y="{y + 41 + 19 * number:.1f}"{name_lang}>{escape(line)}</text>'
            )
        for row in card["rows"]:
            out.append(f'<line class="card-rule" x1="{x}" y1="{row["y"]:.1f}" x2="{x + CARD_W}" y2="{row["y"]:.1f}"/>')
            center_x, center_y = x + PAD_X + 9, row["y"] + 19
            if row["steps"]:
                step = ",".join(str(number) for number in row["steps"])
                out.append(f'<circle class="row-step" cx="{center_x}" cy="{center_y:.1f}" r="9"/>')
                out.append(f'<text class="row-step-num" x="{center_x}" y="{center_y + 3.7:.1f}">{step}</text>')
            else:
                out.append(f'<circle class="row-dot" cx="{center_x}" cy="{center_y:.1f}" r="2.5"/>')
            action_lang = lang_attr(row["action"], language)
            for number, line in enumerate(row["lines"]):
                out.append(
                    f'<text class="row-action" x="{x + TEXT_X}" y="{row["y"] + 23 + LINE_H * number:.1f}"{action_lang}>'
                    f"{escape(line)}</text>"
                )
            meta_y = row["y"] + 23 + LINE_H * len(row["lines"])
            status_y = meta_y
            if not row["status_inline"]:
                # The status has its own lines under the action; the meta follows.
                meta_y += META_H * len(row["status_lines"])
            for number, fragments in enumerate(row["meta"]):
                spans = escape(strings.separator).join(
                    f'<tspan lang="{text_lang(fragment, language)}">{escape(fragment)}</tspan>'
                    if text_lang(fragment, language)
                    else escape(fragment)
                    for fragment in fragments
                )
                out.append(f'<text class="row-meta" x="{x + TEXT_X}" y="{meta_y + META_H * number:.1f}">{spans}</text>')
            condition_y = meta_y + META_H * len(row["meta"])
            for number, line in enumerate(row["condition_lines"]):
                out.append(
                    f'<text class="row-meta" x="{x + TEXT_X}" y="{condition_y + META_H * number:.1f}"'
                    f'{lang_attr(line, language)}>{escape(line)}</text>'
                )
            tone = {"verified": " is-verified", "attention": " is-attention", "problem": " is-problem"}.get(
                row["status"]["tone"], ""
            )
            for number, line in enumerate(row["status_lines"] if not row["status_inline"] else [row["status"]["short"]]):
                out.append(
                    f'<text class="row-status{tone}" x="{x + CARD_W - PAD_X}" y="{status_y + META_H * number:.1f}">'
                    f"{escape(line)}</text>"
                )
        out.append(f'<rect class="card-box" x="{x}" y="{y:.1f}" width="{CARD_W}" height="{card["h"]:.1f}" rx="6"/>')
        out.append("</g>")

    drawing = (
        f'<svg xmlns="http://www.w3.org/2000/svg" class="map-svg" width="{width:.0f}" height="{height}" '
        f'viewBox="0 0 {width:.0f} {height}" aria-hidden="true" focusable="false">'
        f'<g id="{escape(prefix, quote=True)}-drawing">{"".join(out)}</g></svg>'
    )
    bands = "".join(
        f'<svg class="map-band" width="{width:.0f}" height="{bottom - top:.1f}" '
        f'viewBox="0 {top:.1f} {width:.0f} {bottom - top:.1f}" focusable="false">'
        f'<use href="#{escape(prefix, quote=True)}-drawing"/></svg>'
        for top, bottom in band_cuts(layout, height)
    )
    return drawing, bands


def legend(strings: Strings, has_route: bool = True) -> str:
    """Key to the drawing, led by the words the rows and cards use.

    A word made of several terms wraps only between terms.
    """
    head = '<path class="head {0}" d="M38 9 L31 5.4 L31 12.6 Z"/>'
    line = '<path class="wire {0}" d="M2 9 H31"/>'
    either = [strings("status_blocked"), strings("status_diverged")]
    card = '<g class="{0}"><rect class="card-box" x="3" y="2.5" width="34" height="13" rx="3"/></g>'
    entries = [
        (line.format("is-measured") + head.format("is-measured"), [strings("status_verified")], "legend_measured"),
        (line.format("is-observed") + head.format("is-observed"), [strings("status_seen")], "legend_observed"),
        (line.format("is-inferred") + head.format("is-inferred"), [strings("status_inferred")], "legend_inferred"),
        (line.format("is-unknown") + head.format("is-unknown"), [strings("status_unknown")], "legend_unknown"),
        ('<path class="wire is-drift" d="M2 9 H25"/>' + stop_mark(34, 9), either, "legend_drift"),
        (
            line.format("is-measured") + head.format("is-measured")
            + stop_mark(9, 9, halo=True),
            either,
            "legend_partial",
        ),
        ('<path class="route-band" d="M2 9 H31"/>' + line.format("is-measured") + head.format("is-measured"), [], "legend_route"),
        ('<circle class="row-step" cx="20" cy="9" r="8"/><text class="row-step-num" x="20" y="12.6">1</text>', [], "legend_step"),
        (
            card.format("card-failure"),
            [strings("role_failure")],
            "legend_failure",
        ),
        (
            card.format("card-stuck"),
            [strings("recovery_exit-only").upper(), strings("recovery_trapped").upper(), strings("role_stuck")],
            "legend_stuck",
        ),
        (card.format("card-goal"), [strings("role_goal")], "legend_goal"),
    ]
    if not has_route:
        entries = [entry for entry in entries if entry[2] not in ("legend_route", "legend_step")]
    items = []
    # Each term keeps its separator, so a line breaks only after a separator,
    # never before one: "EXIT ONLY / TRAPPED /" then "NO WAY ON".
    either_or = strings("or_separator")
    mark, space = either_or.rstrip(), either_or[len(either_or.rstrip()) :]
    for sample, words, key in entries:
        terms = [escape(word + mark) for word in words[:-1]] + [escape(word) for word in words[-1:]]
        lead = (
            '<b class="legend-word">' + space.join(f"<span>{term}</span>" for term in terms) + "</b>"
            if words
            else ""
        )
        items.append(
            f'<li><svg class="legend-sample" width="40" height="18" viewBox="0 0 40 18">{sample}</svg>'
            f"<span>{lead}{escape(strings(key))}</span></li>"
        )
    # The list version carries the same meaning in words, so the key is for sighted readers only.
    return f'<ul class="legend" aria-hidden="true">{"".join(items)}</ul>'


def map_list(layout: dict[str, Any], strings: Strings) -> str:
    """The map as a list, built from the same cards: the accessible map, and the map on narrow screens."""
    language = strings.language
    style = {"card-goal": " is-goal", "card-failure": " is-failure", "card-stuck": " is-stuck"}

    def row_item(row: dict[str, Any]) -> str:
        parts = []
        if row["steps"]:
            numbers = strings("list_separator").join(str(number) for number in row["steps"])
            parts.append(
                f'<span class="map-step" aria-hidden="true">{numbers}</span>'
                f'<span class="visually-hidden">{escape(strings("step_label", n=numbers) + strings("label_separator"))}</span>'
            )
        parts.append(f'<span class="map-row-action">{local(row["action"], language)}</span>')
        place = (
            escape(strings("row_stays"))
            if row["destination"] is None
            else localized(strings, "row_to", state=row["destination"])
        )
        meta = escape(strings.separator).join([place] + [escape(note) for note in row["notes"]])
        parts.append(f'<span class="map-row-meta">{meta}</span>')
        if row["condition"]:
            parts.append(f'<span class="map-row-meta">{escape(row["condition"])}</span>')
        results = "".join(
            f'<span class="small">{escape(label)}{escape(strings("label_separator"))}{escape(strings("result_" + result))}</span>'
            for label, result in row["inputs"]
        )
        parts.append(f'<span class="map-row-status">{tag(row["status"]["long"], row["status"]["tone"])}{results}</span>')
        return f'<li class="map-row">{"".join(parts)}</li>'

    def card_item(card: dict[str, Any]) -> str:
        roles = "".join(
            f'{escape(strings.separator)}<span class="map-card-role{" is-problem" if problem else ""}">{escape(text)}</span>'
            for text, problem in card["roles"]
        )
        rows = f'<ul class="map-rows">{"".join(row_item(row) for row in card["rows"])}</ul>' if card["rows"] else ""
        return (
            f'<li class="map-card{style.get(card["style"], "")}"><div class="map-card-head">'
            f'<h4>{local(card["name"], language)}</h4><p class="map-card-kind">{escape(card["kind"])}{roles}</p></div>'
            f"{rows}</li>"
        )

    on_route = [card for card in layout["cards"] if not card["off_route"]]
    off_route = [card for card in layout["cards"] if card["off_route"]]
    body = f'<ol class="map-list-group">{"".join(card_item(card) for card in on_route)}</ol>'
    if off_route:
        body += (
            f'<p class="map-list-divider">{escape(strings("map_off_route"))}</p>'
            f'<ul class="map-list-group">{"".join(card_item(card) for card in off_route)}</ul>'
        )
    return f'<div class="map-list">{body}</div>'


# --- Page -------------------------------------------------------------------


def tag(text: str, tone: str = "") -> str:
    tone_class = f" tag-{tone}" if tone in ("verified", "attention", "problem", "accent") else ""
    return f'<span class="tag{tone_class}">{escape(text)}</span>'


def ident(text: str) -> str:
    return f'<span class="id">{escape(text)}</span>'


def scroll_region(labelled_by: str, classes: str, content: str, role: str = "region") -> str:
    """A named area that scrolls sideways when its content is wider than the column.

    It is focusable so keyboard users can scroll it. The page script keeps its
    tab stop, role, and name only while it actually scrolls, so a table that
    fits, or that stacks on a phone, adds no empty tab stop or landmark;
    without the script it stays focusable. An area inside a section named by
    the same heading is a group, not a second landmark with that name.
    """
    return f'<div class="scroll {classes}" role="{role}" tabindex="0" aria-labelledby="{labelled_by}">{content}</div>'


def layer_cell(result: dict[str, Any] | None, expect: str, empty_key: str, strings: Strings) -> str:
    if result is None:
        return f'<span class="small">{escape(strings(empty_key))}</span>'
    if expect == "success":
        return tag(strings("reach_yes")) if result["meets_expectation"] else tag(strings("reach_no"), "problem")
    return tag(strings("exit_yes")) if result["meets_expectation"] else tag(strings("exit_no"), "problem")


def scenario_table(journey_result: dict[str, Any], states: dict[str, Any], strings: Strings, labelled_by: str) -> str:
    """Scenarios as a table; on phones each row stacks into a block labelled by its column names.

    The explicit roles keep table semantics where display: block would drop
    them. The region is named by the journey and the Scenarios heading, so two
    journeys' tables are told apart.
    """
    language = strings.language
    columns = ("col_scenario", "col_design", "col_product", "col_effort", "col_recovery")
    label = {key: escape(strings(key), quote=True) for key in columns}
    rows = []
    for scenario in journey_result["scenarios"]:
        if scenario["id"] == "default":
            name = f'<span>{escape(strings("scenario_default"))}</span>'
        else:
            name = f'<span>{local(scenario["description"], language)}</span>{ident(scenario["id"])}'
        judged = judged_layer(scenario)
        effort = "—"
        recovery = "—"
        if judged is not None:
            layer, result = judged
            source = result
            if not result["meets_expectation"] and scenario["intended"] and scenario["intended"]["meets_expectation"]:
                layer, source = "intended", scenario["intended"]
            if source["meets_expectation"]:
                effort = (
                    escape(strings("effort", actions=source["user_actions"], inputs=source["inputs"], screens=source["screens"]))
                    + f'<span class="small">{escape(strings("effort_basis", layer=strings("layer_" + layer)))}</span>'
                )
            failures = result["failure_states"]
            if failures:
                recovery = '<div class="cell-stack">' + "".join(
                    f'<span>{local(states[item["state"]]["label"], language)} '
                    + tag(strings("recovery_" + item["recovery"]), "" if item["recovery"] == "recoverable" else "problem")
                    + "</span>"
                    for item in failures
                ) + "</div>"
            else:
                recovery = f'<span class="small">{escape(strings("recovery_none"))}</span>'
        rows.append(
            f'<tr role="row"><th scope="row" role="rowheader"><div class="cell-stack">{name}</div></th>'
            f'<td role="cell" data-label="{label["col_design"]}">'
            f'{layer_cell(scenario["intended"], scenario["expect"], "layer_none_design", strings)}</td>'
            f'<td role="cell" data-label="{label["col_product"]}">'
            f'{layer_cell(scenario["as_built"], scenario["expect"], "layer_none_product", strings)}</td>'
            f'<td role="cell" class="num" data-label="{label["col_effort"]}">{effort}</td>'
            f'<td role="cell" data-label="{label["col_recovery"]}">{recovery}</td></tr>'
        )
    head = "".join(f'<th scope="col" role="columnheader">{label[key]}</th>' for key in columns)
    table = (
        f'<table role="table"><thead role="rowgroup"><tr role="row">{head}</tr></thead>'
        f'<tbody role="rowgroup">{"".join(rows)}</tbody></table>'
    )
    return f'<p>{escape(strings("scenarios_caption"))}</p>{scroll_region(labelled_by, "scenario-table", table)}'


def route_list(
    flow: dict[str, Any], journey_result: dict[str, Any], overlay: dict[str, dict[str, Any]], strings: Strings
) -> str:
    states = {item["id"]: item for item in flow["states"]}
    transitions = {item["id"]: item for item in flow["transitions"]}
    layer, result = default_route(journey_result)
    if result is None or not result["meets_expectation"]:
        return f'<p>{escape(strings("route_none"))}</p>'
    items = []
    for transition_id in result["route"]:
        item = transitions[transition_id]
        status = transition_status(overlay[transition_id], strings)
        detail = [localized(strings, "route_to", state=states[item["to"]]["label"])]
        if item["actor"] == "system":
            detail.append(escape(strings("row_system")))
        if item.get("visibility") in ("disclosed", "contextual"):
            detail.append(escape(strings(f"row_{item['visibility']}")))
        if item["intent"] == "none":
            detail.append(escape(strings("row_unplanned")))
        items.append(
            f'<li><span>{local(item["action"], strings.language)}</span>'
            f'<span class="small">{escape(strings.separator).join(detail)}</span>'
            f'{tag(status["long"], status["tone"])}</li>'
        )
    return f'<p>{escape(strings("route_caption_" + layer))}</p><ol class="route">{"".join(items)}</ol>'


def signal_section(flow: dict[str, Any], analysis: dict[str, Any], strings: Strings) -> str:
    language = strings.language
    states = {item["id"]: item["label"] for item in flow["states"]}
    actions = {item["id"]: item["action"] for item in flow["transitions"]}
    journeys = {item["id"]: item["goal"] for item in flow["journeys"]}
    separator = strings("list_separator")
    # Name the viewport or locale of a drift only when runs were recorded under more than one.
    varying = varying_conditions(analysis["transitions"])
    items = []
    for signal in analysis["signals"]:
        kind = signal["signal"]
        if kind == "goal-unreachable":
            text = strings("sig_goal-unreachable_built" if signal.get("designed") else "sig_goal-unreachable_text")
        elif kind == "failure-without-recovery":
            text = strings(f"sig_failure-without-recovery_{signal['recovery']}")
        elif kind == "run-drift":
            broken = separator.join(strings(f"input_{name}") for name in signal["broken"])
            working = separator.join(strings(f"input_{name}") for name in signal["working"])
            text = (
                strings("sig_run-drift_partial", working=working, broken=broken)
                if working
                else strings("sig_run-drift_text", broken=broken)
            )
        elif kind == "guard-not-enforced":
            text = strings("sig_guard-not-enforced_text", run=signal["run"], unmet=separator.join(signal["unmet"]))
        elif kind == "unmapped-step":
            text = strings("sig_unmapped-step_text", run=signal["run"], action=signal["action"])
        elif kind == "stale-evidence":
            text = strings("sig_stale-evidence_text", revision=signal["revision"])
        else:
            text = strings(f"sig_{kind}_text")
        where = ""
        joint = escape(strings.separator)
        if kind == "run-drift" and varying:
            places = dict.fromkeys(
                strings.separator.join(condition_value(name, condition[name], strings) for name in varying)
                for condition in signal["conditions"]
            )
            where = f'<span class="small">{escape(separator.join(places))}</span>'
        if "journey" in signal:
            scenario = strings("scenario_default") if signal["scenario"] == "default" else signal["scenario"]
            where = (
                f'<span class="small">{local(journeys[signal["journey"]], language)}{joint}{escape(scenario)}{joint}'
                f'{escape(strings("layer_" + signal["layer"]))}</span>'
            )
        subjects = "".join(
            f"<li>{local(states[subject], language)}</li>"
            if subject in states
            else f"<li>{local(actions.get(subject, subject), language)} {ident(subject)}</li>"
            for subject in signal["subjects"]
        )
        handoff = (
            f'<div class="chips">{tag(strings("handoff", skill=signal["route_to"]), "accent")}</div>'
            if signal["route_to"]
            else ""
        )
        problem = kind in ("goal-unreachable", "exit-missing", "dead-end", "failure-without-recovery", "run-drift", "guard-not-enforced")
        items.append(
            f'<li class="signal"><div class="signal-title">{tag(strings("sig_" + kind), "problem" if problem else "attention")}{where}</div>'
            f'<div class="signal-body"><p>{escape(text)}</p><ul class="subjects">{subjects}</ul>{handoff}</div></li>'
        )
    body = f'<ul class="signals">{"".join(items)}</ul>' if items else f'<p class="well">{escape(strings("attention_none"))}</p>'
    return (
        f'<section class="section" id="attention" aria-labelledby="attention-title"><div class="section-head">'
        f'<h2 id="attention-title">{escape(strings("attention_title"))}</h2>'
        f'<p class="lede">{escape(strings("attention_lede"))}</p></div>{body}</section>'
    )


def transitions_table(flow: dict[str, Any], overlay: dict[str, dict[str, Any]], strings: Strings) -> str:
    language = strings.language
    states = {item["id"]: item["label"] for item in flow["states"]}
    rows = []
    for item in flow["transitions"]:
        info = overlay[item["id"]]
        status = transition_status(info, strings)
        notes = [strings("row_system")] if item["actor"] == "system" else []
        if item.get("visibility") in ("disclosed", "contextual"):
            notes.append(strings(f"row_{item['visibility']}"))
        note = f'<span class="small">{escape(strings.separator.join(notes))}</span>' if notes else ""
        conditions = []
        if item.get("requires"):
            conditions.append(f'{escape(strings("needs"))} {escape(condition_words(item["requires"], strings))}')
        if item.get("effects"):
            conditions.append(f'{escape(strings("sets"))} {escape(condition_words(item["effects"], strings))}')
        design = tag(strings("intent_" + item["intent"]), "attention" if item["intent"] != "approved" else "")
        if info["parity"] != "not-evaluated":
            tone = {"aligned": "verified", "drift": "problem"}.get(info["parity"], "")
            design += tag(strings("parity_" + info["parity"]), tone)
        evidence = [tag(status["long"], status["tone"])]
        reference = item["evidence"].get("ref") or item["evidence"].get("note")
        if reference:
            evidence.append(f'<span class="small">{local(reference, language)}</span>')
        for label, result in results_by_input(info, strings):
            evidence.append(
                f'<span class="small">{escape(label)}{escape(strings("label_separator"))}{escape(strings("result_" + result))}</span>'
            )
        rows.append(
            f'<tr><th scope="row"><div class="cell-stack"><span>{local(item["action"], language)}</span>{ident(item["id"])}{note}</div></th>'
            f'<td>{local(states[item["from"]], language)} → {local(states[item["to"]], language)}</td>'
            f'<td>{"<br>".join(conditions) or "—"}</td>'
            f'<td><div class="cell-stack">{design}</div></td>'
            f'<td><div class="cell-stack">{"".join(evidence)}</div></td></tr>'
        )
    head = "".join(
        f'<th scope="col">{escape(strings(key))}</th>'
        for key in ("col_action", "col_from_to", "col_conditions", "col_design", "col_evidence")
    )
    table = f'<table><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'
    return (
        f'<section class="section" id="transitions" aria-labelledby="transitions-title"><div class="section-head">'
        f'<h2 id="transitions-title">{escape(strings("transitions_title"))}</h2>'
        f'<p class="lede">{escape(strings("transitions_lede"))}</p></div>'
        f'{scroll_region("transitions-title", "wide-table", table, "group")}</section>'
    )


def runs_table(flow: dict[str, Any], analysis: dict[str, Any], strings: Strings) -> str:
    goals = {item["id"]: item["goal"] for item in flow["journeys"]}
    rows = []
    for journey in analysis["journeys"]:
        for run in journey["runs"]:
            scenario = strings("scenario_default") if run["scenario"] == "default" else run["scenario"]
            outcome = tag(strings("outcome_" + run["outcome"]), "verified" if run["outcome"] == "success" else "problem")
            baseline = tag(strings("baseline"), "accent") if run["baseline"] else ""
            stale = f'<span class="small">{escape(strings("stale"))}</span>' if run["stale"] else ""
            rows.append(
                f'<tr><th scope="row"><div class="cell-stack">{ident(run["run"])}{baseline}</div></th>'
                f'<td>{local(goals[journey["id"]], strings.language)}<span class="small">{escape(scenario)}</span></td>'
                f'<td>{outcome}</td>'
                f'<td>{escape(strings("input_" + run["input"]))}<span class="small">{escape(run["viewport"])}</span></td>'
                f'<td>{ident(run["revision"])}{stale}</td><td class="num">{escape(run["recorded_at"])}</td></tr>'
            )
    if rows:
        head = "".join(
            f'<th scope="col">{escape(strings(key))}</th>'
            for key in ("col_run", "col_journey", "col_outcome", "col_conditions_run", "col_revision", "col_recorded")
        )
        table = f'<table><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'
        body = scroll_region("runs-title", "wide-table", table, "group")
    else:
        body = f'<p class="well">{escape(strings("runs_none"))}</p>'
    return (
        f'<section class="section" id="runs" aria-labelledby="runs-title"><div class="section-head">'
        f'<h2 id="runs-title">{escape(strings("runs_title"))}</h2>'
        f'<p class="lede">{escape(strings("runs_lede"))}</p></div>{body}</section>'
    )


def map_block(
    layout: dict[str, Any], routed: dict[str, Any], anchor: str, goal: str, wide: bool, strings: Strings
) -> str:
    """The map subsection: caption, then a figure holding the key, the drawing, its print bands, and the list.

    The drawing is always drawn at full size. It sits in a scroll region that
    scrolls sideways only when the drawing is wider than its column, and wide
    sets the key above the drawing instead of beside it. The key, drawing, and
    bands are hidden from assistive technology; the list carries the same
    cards and rows in words.
    """
    drawing, bands = draw_map(layout, routed, anchor, strings)
    caption = strings("map_caption" if layout["route"] else "map_caption_no_route")
    glue = "" if strings.language == "ja" else " "
    label = escape(strings("map_drawing_label", goal=goal), quote=True)
    return (
        f'<div class="sub" id="{anchor}-map"><h3 id="{anchor}-map-title">{escape(strings("map_title"))}</h3>'
        f'<p>{escape(caption)}{glue}<span class="map-caption-wires" aria-hidden="true">'
        f'{escape(strings("map_caption_wires"))}</span></p>'
        f'<figure class="map{" map-wide" if wide else ""}" aria-labelledby="{anchor}-title {anchor}-map-title">'
        f'<div class="map-visual">{legend(strings, bool(layout["route"]))}'
        f'<div class="scroll map-drawing" role="region" tabindex="0" aria-label="{label}">{drawing}</div>'
        f'<div class="map-bands" aria-hidden="true">{bands}</div></div>'
        f"{map_list(layout, strings)}</figure></div>"
    )


def render_page(flow: dict[str, Any], analysis: dict[str, Any], language: str, source: str) -> str:
    strings = Strings(language)
    states = {item["id"]: item for item in flow["states"]}
    overlay = {item["id"]: item for item in analysis["transitions"]}
    journeys = {item["id"]: item for item in flow["journeys"]}
    evidence = analysis["evidence"]
    total = sum(evidence.values())

    if analysis["counts"]["runs"]:
        status = tag(strings("status_runs", n=analysis["counts"]["runs"]), "verified")
    elif evidence["observed"] or evidence["inferred"]:
        status = tag(strings("status_static"))
    else:
        status = tag(strings("status_design_only"), "attention")

    segments = "".join(
        f'<span class="seg-{name}" style="flex-grow:{evidence[name]}"></span>' for name in EVIDENCE_ORDER if evidence[name]
    )
    key = "".join(
        f'<li><span class="swatch seg-{name}"></span><span><strong>{evidence[name]}</strong> {escape(strings("ev_" + name))}</span>'
        f'<span class="small">{escape(strings("ev_" + name + "_note"))}</span></li>'
        for name in EVIDENCE_ORDER
    )
    meta = "".join(
        f"<div><dt>{escape(strings(label))}</dt><dd>{value}</dd></div>"
        for label, value in (
            ("meta_product", local(flow["product"], language)),
            ("meta_journeys", str(len(analysis["journeys"]))),
            ("meta_verified", escape(strings("meta_verified_value", n=evidence["measured"], total=total))),
            ("meta_revision", escape(analysis["revision"] or strings("meta_revision_none"))),
        )
    )
    scope = f'<p class="lede">{local(flow["scope"], language)}</p>' if flow.get("scope") else ""
    intro = (
        f'<header class="intro" id="overview"><p class="eyebrow">{escape(strings("eyebrow"))}</p>'
        f'<h1>{local(flow["title"], language)}</h1>{scope}<div class="intro-status">{status}</div>'
        f'<dl class="meta">{meta}</dl>'
        f'<div class="evidence" role="group" aria-label="{escape(strings("evidence_title"), quote=True)}">'
        f'<div class="evidence-bar" aria-hidden="true">{segments}</div><ul class="evidence-key">{key}</ul></div>'
        f'<div class="well"><strong>{escape(strings("boundary_title"))}</strong>'
        f'<p>{escape(strings("boundary_text"))}</p></div></header>'
    )

    sections = [intro, signal_section(flow, analysis, strings)]
    nav = [("overview", escape(strings("nav_overview"))), ("attention", escape(strings("nav_attention")))]
    layouts = {}
    for journey_result in analysis["journeys"]:
        layout = build_cards(flow, journeys[journey_result["id"]], journey_result, overlay, strings)
        layouts[journey_result["id"]] = (layout, route_wires(layout["cards"]))
    # One layout per page: when any drawing is too wide to sit beside its key
    # at full size, every key on the page goes above its drawing.
    wide = any(drawing_width(routed) > KEY_BESIDE_MAX for _, routed in layouts.values())
    for journey_result in analysis["journeys"]:
        journey = journeys[journey_result["id"]]
        anchor = f"journey-{journey['id']}"
        nav.append((anchor, local(journey["goal"], language)))
        layout, routed = layouts[journey["id"]]
        critical = tag(strings("critical"), "accent") if journey["critical"] else ""
        facts = "".join(
            f"<div><dt>{escape(strings(label))}</dt><dd>{local(value, language)}</dd></div>"
            for label, value in (
                ("journey_user", journey["user"]),
                ("journey_success", journey["success_condition"]),
                ("journey_entry", states[journey["entry"]]["label"]),
            )
        )
        sections.append(
            f'<section class="section" id="{anchor}" aria-labelledby="{anchor}-title"><div class="section-head">'
            f'<h2 id="{anchor}-title">{local(journey["goal"], language)}</h2>'
            f'<div class="chips">{ident(journey["id"])}{critical}</div></div>'
            f'<dl class="journey-facts">{facts}</dl>'
            f'<div class="sub"><h3 id="{anchor}-scenarios-title">{escape(strings("scenarios_title"))}</h3>'
            f'{scenario_table(journey_result, states, strings, f"{anchor}-title {anchor}-scenarios-title")}</div>'
            f'{map_block(layout, routed, anchor, journey["goal"], wide, strings)}'
            f'<div class="sub"><h3>{escape(strings("route_title"))}</h3>{route_list(flow, journey_result, overlay, strings)}</div>'
            f"</section>"
        )
    sections.append(transitions_table(flow, overlay, strings))
    sections.append(runs_table(flow, analysis, strings))
    unknowns = flow["unknowns"]
    open_body = (
        '<ul class="plain-list">' + "".join(f"<li>{local(item, language)}</li>" for item in unknowns) + "</ul>"
        if unknowns
        else f'<p class="well">{escape(strings("open_none"))}</p>'
    )
    sections.append(
        f'<section class="section" id="open" aria-labelledby="open-title"><div class="section-head">'
        f'<h2 id="open-title">{escape(strings("open_title"))}</h2><p class="lede">{escape(strings("open_lede"))}</p></div>'
        f'{open_body}<p class="small doc-footer">{escape(strings("footer", file=source))}</p></section>'
    )
    nav += [
        ("transitions", escape(strings("nav_transitions"))),
        ("runs", escape(strings("nav_runs"))),
        ("open", escape(strings("nav_open"))),
    ]

    template = (ASSETS / "flow-page-template.html").read_text(encoding="utf-8")
    slots = {
        "LANG": language,
        "TITLE": escape(f"{flow['title']}{strings.separator}{strings('kind')}"),
        "SKIP": escape(strings("skip")),
        "PRODUCT": local(flow["product"], language),
        "KIND": escape(strings("kind")),
        "NAV_LABEL": escape(strings("nav_label")),
        "NAV": "<ul>" + "".join(f'<li><a href="#{anchor}">{text}</a></li>' for anchor, text in nav) + "</ul>",
        "CONTENT": "\n".join(sections),
    }
    for name, value in slots.items():
        template = template.replace("{{" + name + "}}", value)
    return template


# --- Mermaid ----------------------------------------------------------------


def render_mermaid(flow: dict[str, Any], analysis: dict[str, Any], language: str) -> str:
    """A flowchart for places that render Mermaid, such as a pull request description."""
    strings = Strings(language)
    overlay = {item["id"]: item for item in analysis["transitions"]}
    shapes = {"screen": ('["', '"]'), "overlay": ('[["', '"]]'), "inline": ('("', '")'), "external": ('[/"', '"/]')}

    def quote(text: str) -> str:
        return text.replace('"', "#quot;")

    goals = {state_id for journey in flow["journeys"] for state_id in journey["success"]}
    entries = {journey["entry"] for journey in flow["journeys"]}
    lines = ["flowchart TD"]
    for state in flow["states"]:
        opening, closing = shapes[state["kind"]]
        roles = [
            strings(key).lower()
            for key, applies in (
                ("role_start", state["id"] in entries),
                ("role_goal", state["id"] in goals),
                ("role_failure", state.get("role") == "failure"),
            )
            if applies
        ]
        label = state["label"] + (f" ({', '.join(roles)})" if roles else "")
        lines.append(f'  {state["id"].replace("-", "_")}{opening}{quote(label)}{closing}')
    arrows = {"measured": "==>", "observed": "-->", "inferred": "-.->", "unknown": "-.->", "drift": "--x"}
    for item in flow["transitions"]:
        status = transition_status(overlay[item["id"]], strings)
        label = quote(f"{truncate(item['action'], 10, 300)} [{status['long']}]")
        lines.append(
            f'  {item["from"].replace("-", "_")} {arrows[status["key"]]}|"{label}"| {item["to"].replace("-", "_")}'
        )
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Render a flow map as a self-contained HTML page or a Mermaid flowchart."
    )
    parser.add_argument("map", type=Path, help="Path to the flow map (*.flow.json).")
    add_run_arguments(parser)
    parser.add_argument("--format", choices=("html", "mermaid"), default="html", help="Output format. Defaults to html.")
    parser.add_argument("--language", choices=LANGUAGES, default="en", help="Language of the page chrome. Defaults to en.")
    parser.add_argument("--journey", help="Render only this journey id.")
    parser.add_argument("--revision", help="Product revision being reviewed; other evidence is marked as stale.")
    parser.add_argument("--output", type=Path, help="Write to this file instead of standard output.")
    args = parser.parse_args()

    flow, runs = load_checked(args.map, args.runs_dir, args.no_runs, args.run)
    if args.journey is not None and args.journey not in {item["id"] for item in flow["journeys"]}:
        die(f"journey {args.journey!r} is not in the map")
    try:
        analysis = analyze(flow, runs, args.revision, args.journey)
    except ValueError as exc:
        die(str(exc))
    if args.format == "mermaid":
        rendered = render_mermaid(flow, analysis, args.language)
    else:
        rendered = render_page(flow, analysis, args.language, args.map.name)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
