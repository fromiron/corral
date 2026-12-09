#!/usr/bin/env python3
"""Render a validated design-token proposal JSON file as one review HTML page.

The page reuses the stylesheet, localized chrome strings, and behavior script
from assets/token-proposal-template.html, so hand-filled and rendered pages
share one design. Invalid proposals are not rendered.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from html import escape
from pathlib import Path
from typing import Any

# Import the sibling validator without leaving bytecode in installed skill folders.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from validate_token_proposal import (  # noqa: E402
    CSS_GENERIC_FAMILIES,
    FOUNDATIONS,
    TYPE_FIELDS,
    UNKNOWN,
    color_formats,
    context_target,
    contrast_ratio,
    die,
    load_question_bank,
    parse_color,
    read_json,
    relative_luminance,
    validate,
    validate_html,
)

# Keep UTF-8 output stable on Windows consoles with legacy code pages.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

DEFAULT_TEMPLATE = Path(__file__).resolve().parent.parent / "assets" / "token-proposal-template.html"
SHELL = re.compile(r"<!-- shell:start -->.*?<!-- shell:end -->", re.S)
STRINGS = re.compile(r'<script type="application/json" id="chrome-strings">(.*?)</script>', re.S)
SECTION_KEYS = {
    "color": ("color_intro", "color_primitives_caption", "color_semantic_caption"),
    "typography": ("typography_intro", "type_primitives_caption", "type_semantic_caption"),
    "spacing": ("spacing_intro", "space_primitives_caption", "space_semantic_caption"),
    "layout": ("layout_intro", "layout_primitives_caption", "layout_semantic_caption"),
    "radius": ("radius_intro", "radius_primitives_caption", "radius_semantic_caption"),
}


LENGTH = re.compile(r"^\s*(\d+(?:\.\d+)?)(px|rem)\s*$", re.ASCII)
MEDIA_LENGTH = re.compile(r"^\s*(\d+(?:\.\d+)?)(px|rem|em)?\s*$", re.ASCII)
FULL_RADIUS_PX = 999


def length_px(value: Any) -> float | None:
    """A px or rem length in CSS pixels (1rem = 16px), or None for anything else."""
    match = LENGTH.match(value) if isinstance(value, str) else None
    if not match:
        return None
    number = float(match.group(1))
    return number * 16 if match.group(2) == "rem" else number


def media_px(value: Any) -> float | None:
    """A media-query width in CSS pixels; em and rem use the initial 16px. None when not a length."""
    match = MEDIA_LENGTH.match(value) if isinstance(value, str) else None
    if not match or (match.group(2) is None and float(match.group(1)) != 0):
        return None
    number = float(match.group(1))
    return number * 16 if match.group(2) in ("rem", "em") else number


def svg_number(value: float) -> str:
    return f"{value:.1f}".rstrip("0").rstrip(".")


class Page:
    """Small helpers that turn proposal data into escaped markup."""

    def __init__(
        self,
        data: dict[str, Any],
        strings: dict[str, str],
        report: dict[str, Any],
        questions: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        self.data = data
        self.s = strings
        self.report = report
        self.questions = questions or {}
        language = data["language"].lower().split("-")[0]
        self.question_language = language if language in ("en", "ko", "ja") else "en"
        self.foundations = data["foundations"]
        self.primitives: dict[str, Any] = {}
        self.semantic: dict[str, dict[str, Any]] = {}
        for foundation in FOUNDATIONS:
            block = self.foundations.get(foundation) or {}
            for item in block.get("primitives", []):
                self.primitives[item["name"]] = item.get("value")
            for item in block.get("semantic", []):
                self.semantic[item["name"]] = item

    def t(self, key: str) -> str:
        return escape(self.s.get(key, key))

    def unknown(self) -> str:
        return f'<span class="unknown">{self.t("unknown")}</span>'

    def value(self, value: Any) -> str:
        if value in (None, "", UNKNOWN):
            return self.unknown()
        return escape(str(value))

    @staticmethod
    def style(**properties: Any) -> str:
        """Inline custom properties for known values only; values were validated as safe."""
        parts = [
            f"--{name.replace('_', '-')}: {value}"
            for name, value in properties.items()
            if isinstance(value, str) and value and value != UNKNOWN
        ]
        return escape("; ".join(parts), quote=True)

    def evidence(self, items: list[str] | None) -> str:
        if not items:
            return self.unknown()
        return "<br>".join(escape(item) for item in items)

    def basis(self, item: dict[str, Any]) -> str:
        """Evidence for observed values; a marked rationale for design hypotheses."""
        if item.get("basis") != "hypothesis":
            return self.evidence(item.get("evidence"))
        marker = f'<span class="tag" data-basis="hypothesis">{self.t("hypothesis")}</span>'
        parts = [marker, escape(item.get("rationale", ""))]
        parts += [escape(entry) for entry in item.get("evidence") or []]
        return "<br>".join(parts)

    def choices(self) -> str:
        """The user's guided answers and the tokens each answer shaped."""
        if not self.report.get("choices"):
            return ""
        language = self.question_language
        rows = []
        for question_id, answer in self.report["choices"].items():
            question = self.questions[question_id]
            if answer["choice"] == "custom":
                reply = f'{self.t("choice_custom")}: {escape(answer["detail"])}'
            else:
                option = next(item for item in question["options"] if item["id"] == answer["choice"])
                reply = escape(option["label"][language])
            shaped = ", ".join(f'<code class="token">{escape(name)}</code>' for name in answer["shaped"])
            if not shaped:
                shaped = '<span class="muted-small">—</span>'
            rows.append(
                f'<tr><th scope="row">{escape(question["prompt"][language])}</th><td>{reply}</td>'
                f'<td>{shaped}</td></tr>'
            )
        table = self.table("choices", "choices_caption", ["th_question", "th_answer", "th_shaped"], rows)
        return (
            f'<div class="sub"><h2 id="choices-title">{self.t("choices_title")}</h2>'
            f'<p>{self.t("choices_intro")}</p>{table}</div>'
        )

    def contrast_check(self, check: dict[str, Any], show_context: bool) -> str:
        context = f' · {escape(check["context"])}' if show_context else ""
        against = f'<p class="muted-small">{escape(check["against"])}{context}</p>'
        if check["status"] == "unknown":
            return f'<div class="contrast-check">{self.unknown()}{against}</div>'
        verdict = self.t("contrast_pass") if check["status"] == "pass" else self.t("contrast_fail")
        pair = self.style(token_fg=check["foreground"], token_bg=check["background"])
        return (
            f'<div class="contrast-check"><span class="pair" style="{pair}" aria-hidden="true">Aa 가 あ</span>'
            f'<p class="value">{check["ratio"]}:1 · ≥ {check["minimum"]} {verdict}</p>{against}</div>'
        )

    def color_listing(self, items: list[str] | None) -> str:
        """Current colors, one per line, each with a small swatch.

        Only values that parse as hex, rgb(), or oklch() get a swatch, drawn from
        the converted rgb() value so free text never reaches a style attribute.
        """
        if not items:
            return self.listing(items)
        lines = []
        for item in items:
            color = parse_color(item)
            swatch = ""
            if color is not None:
                value = color_formats(color)["rgb"]
                swatch = f'<span class="mini-swatch" style="{self.style(token_value=value)}" aria-hidden="true"></span>'
            lines.append(f"{swatch}{escape(item)}")
        return "<br>".join(lines)

    def listing(self, items: list[str] | None) -> str:
        if not items:
            return f'<span class="muted-small">{self.t("none")}</span>'
        return ", ".join(escape(item) for item in items)

    def status(self, status: str) -> str:
        return self.t(f"status_{status}")

    @staticmethod
    def context_columns(items: list[dict[str, Any]]) -> list[str]:
        """Ordered union of reference contexts, shown as one column each."""
        columns: list[str] = []
        for item in items:
            for context in item.get("references", {}):
                if context not in columns:
                    columns.append(context)
        return columns

    def ref(self, target: str | None, context: str, swatch: bool = False) -> str:
        if target is None:
            return '<span class="muted-small">—</span>'
        if target == UNKNOWN:
            return self.unknown()
        dark = " is-dark" if "dark" in context.lower() else ""
        chip = ""
        color = self.primitives.get(target)
        if swatch and isinstance(color, str) and color != UNKNOWN:
            chip = f'<span class="chip" style="{self.style(token_value=color)}" aria-hidden="true"></span>'
        return f'<span class="ref{dark}">{chip}{escape(target)}</span>'

    def ref_cells(self, item: dict[str, Any], columns: list[str], swatch: bool = False) -> str:
        references = item["references"]
        if list(references) == ["default"] and len(columns) > 1:
            # A default-only mapping applies in every context; span the columns instead of implying gaps.
            return f'<td colspan="{len(columns)}">{self.ref(references["default"], "default", swatch)}</td>'
        return "".join(f"<td>{self.ref(references.get(column), column, swatch)}</td>" for column in columns)

    def role(self, item: dict[str, Any]) -> str:
        notes = ""
        if item.get("owner"):
            notes += f'<p class="muted-small">{self.t("th_owner")}: {escape(item["owner"])}</p>'
        if item.get("usage"):
            notes += f'<p class="muted-small">{escape(item["usage"])}</p>'
        # The whole page is a proposal, so only exceptions to "proposed" get a marker.
        status = ""
        if item["status"] == "retained":
            status = f'<p><span class="tag">{self.status("retained")}</span></p>'
        elif item["status"] == "unknown":
            status = f"<p>{self.unknown()}</p>"
        return f'<td class="role"><p>{escape(item["role"])}</p>{notes}{status}</td>'

    def legend(self) -> str:
        """Explain the markers this page actually uses."""
        statuses = {
            item.get("status") for block in self.foundations.values() for item in block.get("semantic", [])
        }
        entries = []
        if "retained" in statuses:
            entries.append((f'<span class="tag">{self.status("retained")}</span>', "legend_retained"))
        if self.report["hypothesis_values"]:
            entries.append((f'<span class="tag">{self.t("hypothesis")}</span>', "legend_hypothesis"))
        if self.report["unknown_values"] or "unknown" in statuses:
            entries.append((self.unknown(), "legend_unknown"))
        if any(not item["in_srgb_gamut"] for item in self.report["color_formats"].values()):
            entries.append((f'<span class="tag">{self.t("srgb_mapped")}</span>', "legend_srgb"))
        rows = "".join(f"<div><dt>{marker}</dt><dd>{self.t(key)}</dd></div>" for marker, key in entries)
        listing = f'<dl class="legend">{rows}</dl>' if rows else ""
        return f'<div class="sub"><h2>{self.t("legend_title")}</h2><p>{self.t("legend_intro")}</p>{listing}</div>'

    def has_current(self, foundation: str) -> bool:
        """Whether any primitive in the foundation consolidates existing raw values."""
        return any(item.get("current_values") for item in self.foundations[foundation].get("primitives", []))

    def headers(self, foundation: str, keys: list[str]) -> list[str]:
        # A new system has nothing to consolidate; drop the empty column.
        return [key for key in keys if key != "th_consolidates" or self.has_current(foundation)]

    def table(self, ident: str, caption_key: str, headers: list[str], rows: list[str]) -> str:
        # Header keys are chrome strings; "=" marks literal text such as a context name.
        head = "".join(
            f'<th scope="col">{escape(key[1:]) if key.startswith("=") else self.t(key)}</th>' for key in headers
        )
        return (
            f'<div class="table-wrap" role="region" aria-labelledby="{ident}-caption" tabindex="0">'
            f'<table><caption id="{ident}-caption">{self.t(caption_key)}</caption>'
            f"<thead><tr>{head}</tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
        )

    def sub(self, title_key: str, body: str, note_key: str | None = None) -> str:
        note = f"<p>{self.t(note_key)}</p>" if note_key else ""
        return f'<div class="sub"><h3>{self.t(title_key)}</h3>{note}{body}</div>'

    # Cover ---------------------------------------------------------------

    def cover_art(self) -> str:
        """Line art drawn from the proposal's own radius and spacing tokens.

        Each finite radius becomes one rounded corner and a full radius a half
        circle, scaled together so their ratios stay true. The spacing scale
        becomes concentric quarter circles whose radii keep the scale's ratios.
        A token whose value is unknown or not a px or rem length is not drawn.
        """
        height = 160.0
        gap = 28.0
        shapes: list[str] = []
        names: list[str] = []
        x = 0.0
        corners: list[tuple[str, float | None]] = []
        for item in self.foundations.get("radius", {}).get("primitives", []):
            value = item.get("value")
            px = length_px(value)
            if px is None and value not in ("50%", "9999px"):
                continue
            corners.append((item["name"], None if px is None or px >= FULL_RADIUS_PX else px))
        finite = [px for _, px in corners if px]
        scale = (height * 0.92) / max(finite) if finite else 0.0
        for name, px in sorted(corners, key=lambda pair: (pair[1] is None, pair[1] or 0)):
            names.append(name)
            if px is None:
                r = height / 2
                shapes.append(
                    f'<path d="M{svg_number(x)} 0 V{svg_number(height)} '
                    f'A{svg_number(r)} {svg_number(r)} 0 0 0 {svg_number(x)} 0"/>'
                )
                x += r + gap
                continue
            r = max(px * scale, 1.0)
            shapes.append(
                f'<path d="M{svg_number(x)} {svg_number(height)} V{svg_number(r)} '
                f'A{svg_number(r)} {svg_number(r)} 0 0 1 {svg_number(x + r)} 0 H{svg_number(x + height)}"/>'
            )
            x += height + gap
        spacing = [
            (item["name"], length_px(item.get("value")))
            for item in self.foundations.get("spacing", {}).get("primitives", [])
        ]
        spacing = sorted(((name, px) for name, px in spacing if px), key=lambda pair: pair[1])
        if spacing:
            unit = height / spacing[-1][1]
            for name, px in spacing:
                r = px * unit
                names.append(name)
                shapes.append(
                    f'<path d="M{svg_number(x)} {svg_number(height - r)} '
                    f'A{svg_number(r)} {svg_number(r)} 0 0 1 {svg_number(x + r)} {svg_number(height)}"/>'
                )
            shapes.append(f'<path d="M{svg_number(x)} 0 V{svg_number(height)} H{svg_number(x + height)}"/>')
            x += height
        if not shapes:
            return ""
        x = max(x - gap, 1.0) if x and not spacing else x
        return (
            f'<div class="cover-art"><svg viewBox="-1 -1 {svg_number(x + 2)} {svg_number(height + 2)}" '
            f'preserveAspectRatio="xMinYMid meet" aria-hidden="true" focusable="false">{"".join(shapes)}</svg></div>'
        )

    def color_target(self, token: str, context: str = "light") -> tuple[str | None, str | None]:
        """The primitive a color token uses in a context, and its CSS color."""
        target = context_target(token, context, self.semantic)
        if not isinstance(target, str) or target == UNKNOWN:
            return None, None
        value = self.primitives.get(target)
        return target, value if parse_color(value) is not None else None

    def ramp_of(self, primitive: str | None) -> list[tuple[str, str]]:
        """The (name, color) steps of a primitive's color group, lightest first."""
        if not primitive:
            return []
        items = self.foundations.get("color", {}).get("primitives", [])
        group_of = {item["name"]: item.get("group") or item["name"].rsplit("-", 1)[0] for item in items}
        group = group_of.get(primitive)
        steps = []
        for item in items:
            color = parse_color(item.get("value"))
            if group_of[item["name"]] == group and color is not None and color.alpha == 1:
                steps.append((relative_luminance(color.rgb), item["name"], item["value"]))
        return [(name, value) for _, name, value in sorted(steps, reverse=True)]

    @staticmethod
    def by_lightness(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """A lightness ramp lightest first; any other group in the order it was written.

        A group whose known colors already run one way in lightness is a ramp and
        is turned to start light. A categorical group, such as chart colors, does
        not run one way and keeps its authored order.
        """
        known = [
            relative_luminance(color.rgb)
            for color in (parse_color(item.get("value")) for item in items) if color is not None
        ]
        rising = all(a <= b for a, b in zip(known, known[1:]))
        falling = all(a >= b for a, b in zip(known, known[1:]))
        if not (rising or falling):
            return list(items)

        def key(pair: tuple[int, dict[str, Any]]) -> tuple[int, float, int]:
            index, item = pair
            color = parse_color(item.get("value"))
            if color is None:
                return (1, 0.0, index)
            return (0, -relative_luminance(color.rgb), index)
        return [item for _, item in sorted(enumerate(items), key=key)]

    @staticmethod
    def readable_on(background: str, candidates: list[str | None], large: bool) -> str | None:
        """The first candidate color that reads on the background.

        When none does, white or black: against any opaque color one of the two
        reaches at least about 4.58:1.
        """
        minimum = 3.0 if large else 4.5
        scored = [(contrast_ratio(color, background) or 0.0, color) for color in candidates if color]
        for ratio, color in scored:
            if ratio >= minimum:
                return color
        extremes = [(contrast_ratio(color, background) or 0.0, color) for color in ("#ffffff", "#000000")]
        return max(scored + extremes)[1]

    LADDER_SAMPLE = {"latin": ("Typeface", "en"), "hangul": ("서체", "ko"), "kana": ("書体", "ja"), "han": ("書体", "ja")}
    PAGE_SCRIPT = {"en": "latin", "ko": "hangul", "ja": "kana"}

    def cover(self) -> str:
        """Page one: the proposal's title, summary, and status on its brand color."""
        data = self.data
        background = None
        brand = self.report.get("brand_colors") or []
        if brand and parse_color(brand[0].get("value")) is not None:
            background = brand[0]["value"]
        if background is None:
            for token in ("primary", "action-primary", "brand"):
                _, value = self.color_target(token)
                if value:
                    background = value
                    break
        style = ""
        if background:
            _, on_primary = self.color_target("primary-foreground")
            foreground = self.readable_on(background, [on_primary, "#ffffff", "#111111"], large=False)
            style = f' style="{self.style(cover_bg=background, cover_fg=foreground)}"'
        meta = (
            ("meta_prepared", escape(data["prepared"])),
            ("meta_approach", self.t("approach_" + self.report["approach"])),
            ("meta_status", self.t("status_value")),
        )
        rows = "".join(f"<div><dt>{self.t(key)}</dt><dd>{value}</dd></div>" for key, value in meta)
        return (
            f'<section class="cover" aria-labelledby="cover-title"{style}><div class="cover-inner">'
            f'<div class="cover-top">{self.cover_art()}<dl class="cover-meta">{rows}</dl></div>'
            f'<div class="cover-text"><h1 id="cover-title">{escape(data["title"])}</h1>'
            f'<p class="cover-summary">{escape(data["summary"])}</p></div></div></section>'
        )

    # Sections -----------------------------------------------------------

    ORDER = ("brand", "color", "typography", "spacing", "layout", "radius", "export", "overview", "changes", "decisions")

    def present(self) -> list[str]:
        """The sections this proposal has, in page order."""
        names = []
        for name in self.ORDER:
            if name == "brand" and not self.report.get("brand_colors"):
                continue
            if name in FOUNDATIONS and name not in self.foundations:
                continue
            names.append(name)
        return names

    def section(self, ident: str, body: str, titled: bool = True) -> str:
        index = self.present().index(ident) + 1 if ident in self.present() else 0
        title_key = "model_title" if ident == "overview" else ident
        intro_key = "model_intro" if ident == "overview" else (
            SECTION_KEYS[ident][0] if ident in SECTION_KEYS else f"{ident}_intro"
        )
        intro = f'<p class="section-intro">{self.t(intro_key)}</p>' if titled else ""
        head = (
            f'<header class="section-head"><span class="section-index" aria-hidden="true">{index:02d}</span>'
            f'<h2 id="{ident}-title">{self.t(title_key)}</h2>{intro}</header>'
        )
        return f'<section id="{ident}" class="doc-section" aria-labelledby="{ident}-title">{head}{body}</section>'

    @staticmethod
    def lch(value: str) -> tuple[float, float, float] | None:
        color = parse_color(value)
        if color is None:
            return None
        lightness, chroma, hue = color.oklch
        return lightness, chroma, (hue or 0.0) % 360

    def brand(self) -> str:
        """Brand colors first: large fields with oklch leading, then hex and rgb."""
        fields = []
        for index, item in enumerate(self.report.get("brand_colors") or []):
            value = item.get("value")
            formats = item.get("formats") or {}
            if parse_color(value) is None:
                continue
            foreground = self.readable_on(value, ["#ffffff", "#111111"], large=False)
            coords = self.lch(value)
            meters = ""
            if coords:
                lightness, chroma, hue = coords
                axes = (
                    ("L", lightness * 100, f"{lightness * 100:.0f}%", "lch-l"),
                    ("C", min(chroma / 0.37, 1.0) * 100, f"{chroma:.3f}", "lch-c"),
                    ("H", hue / 360 * 100, f"{hue:.0f}°", "lch-h"),
                )
                meters = "".join(
                    f'<div class="lch-row"><span class="lch-key">{key}</span>'
                    f'<span class="lch-track {track}" aria-hidden="true"><span class="lch-mark" style="{self.style(at=f"{at:.1f}%")}"></span></span>'
                    f'<span class="lch-val">{label}</span></div>'
                    for key, at, label, track in axes
                )
                meters = f'<div class="lch" style="{self.style(field_hue=f"{hue:.1f}")}">{meters}</div>'
            notation = [("oklch", formats.get("oklch") or value), ("hex", formats.get("hex")), ("rgb", formats.get("rgb"))]
            lead_class = ' class="is-lead"'
            values = "".join(
                f'<div{lead_class if key == "oklch" else ""}><dt>{key}</dt><dd>{escape(str(text))}</dd></div>'
                for key, text in notation if text
            )
            gamut = ""
            if formats and not formats.get("in_srgb_gamut", True):
                gamut = f'<p class="brand-note">{self.t("srgb_mapped")}</p>'
            role = f'<p class="brand-role">{escape(item["role"])}</p>' if item.get("role") else ""
            lead = " is-lead" if index == 0 else ""
            # A field as light as the page needs an edge to read as a field.
            if (contrast_ratio(value, "#ffffff") or 21) < 1.15:
                lead += " has-edge"
            fields.append(
                f'<article class="brand-field{lead}" style="{self.style(field_bg=value, field_fg=foreground)}">'
                f'<div class="brand-head"><h3 class="brand-name">{escape(item["name"])}</h3>'
                f'<code class="brand-token">{escape(item["token"])}</code>{role}</div>'
                f'<dl class="brand-values">{values}</dl>{meters}{gamut}</article>'
            )
        return self.section("brand", f'<div class="brand-fields">{"".join(fields)}</div>')

    def overview(self) -> str:
        model = (
            '<figure class="stage"><ol class="model">'
            f'<li><strong>{self.t("model_primitive")}</strong><span>{self.t("model_primitive_desc")}</span></li>'
            f'<li><strong>{self.t("model_semantic")}</strong><span>{self.t("model_semantic_desc")}</span></li>'
            f'<li><strong>{self.t("model_component")}</strong><span>{self.t("model_component_desc")}</span></li>'
            "</ol></figure>"
        )
        parts = [model]
        naming = self.data.get("naming") or {}
        figures = []
        for kind in ("primitive", "semantic"):
            spec = naming.get(kind)
            if not spec:
                continue
            separator = escape(spec.get("separator", "-"))
            pieces = []
            for index, part in enumerate(spec["parts"]):
                if index:
                    pieces.append(f'<span class="anatomy-sep" aria-hidden="true">{separator}</span>')
                pieces.append(
                    f'<div class="anatomy-part"><span class="anatomy-text">{escape(part["text"])}</span>'
                    f'<span class="anatomy-label">{escape(part["label"])}</span></div>'
                )
            figures.append(
                f'<figure class="stage"><div class="anatomy" role="group" aria-labelledby="anatomy-{kind}-label">'
                f'{"".join(pieces)}</div><figcaption id="anatomy-{kind}-label" class="muted-small">'
                f'{self.t("anatomy_" + kind)}</figcaption></figure>'
            )
        if figures:
            parts.append(
                f'<div class="sub"><h3>{self.t("naming_title")}</h3><p>{self.t("naming_intro")}</p>{"".join(figures)}</div>'
            )
        stats = []
        for foundation, counts in self.report["foundation_counts"].items():
            if foundation == "layout" or not counts["primitives"]:
                continue
            stats.append(
                f'<div class="stat"><dt>{self.t(foundation)}</dt>'
                f'<dd>{counts["current_values"]} → {counts["primitives"]}</dd></div>'
            )
        if stats and any(counts["current_values"] for counts in self.report["foundation_counts"].values()):
            parts.append(
                f'<div class="sub"><h3>{self.t("summary_title")}</h3><dl class="stats">{"".join(stats)}</dl>'
                f'<p class="muted-small">{self.t("stats_note")}</p></div>'
            )
        return self.section("overview", "".join(parts))

    def formats(self, name: str) -> str:
        """The color in oklch(), hex, and rgb()/rgba(), oklch first, converted by the validator."""
        converted = self.report["color_formats"].get(name)
        if not converted:
            return self.unknown()
        lines = [f'<code>{escape(converted[kind])}</code>' for kind in ("oklch", "hex", "rgb")]
        if not converted["in_srgb_gamut"]:
            lines.append(f'<span class="tag">{self.t("srgb_mapped")}</span>')
        return "<br>".join(lines)

    def primitive_rows(self, foundation: str, preview_class: str | None, formats: bool = False) -> list[str]:
        rows = []
        for item in self.foundations[foundation].get("primitives", []):
            value = item.get("value")
            preview = ""
            if preview_class:
                inner = ""
                if value != UNKNOWN:
                    inner = f'<span class="{preview_class}" style="{self.style(token_value=value)}" aria-hidden="true"></span>'
                preview = f'<td class="preview">{inner}</td>'
            converted = f'<td class="value">{self.formats(item["name"])}</td>' if formats else ""
            consolidated = ""
            if self.has_current(foundation):
                listing = self.color_listing if foundation == "color" else self.listing
                consolidated = f'<td class="value">{listing(item.get("current_values"))}</td>'
            rows.append(
                f'<tr><th scope="row"><code class="token">{escape(item["name"])}</code></th>{preview}'
                f'<td class="value">{self.value(value)}</td>{converted}'
                f'{consolidated}'
                f'<td class="evidence">{self.basis(item)}</td></tr>'
            )
        return rows

    def semantic_table(self, foundation: str, ident: str, caption_key: str, extra: str | None = None) -> str:
        items = self.foundations[foundation].get("semantic", [])
        columns = self.context_columns(items)
        headers = ["th_name"] + [f"={column}" for column in columns]
        if extra == "relationship":
            headers.append("th_relationship")
        headers.append("th_role")
        rows = []
        for item in items:
            cells = self.ref_cells(item, columns)
            if extra == "relationship":
                cells += f'<td>{self.t("relationship_" + item.get("relationship", ""))}</td>'
            rows.append(f'<tr><th scope="row"><code class="token">{escape(item["name"])}</code></th>{cells}{self.role(item)}</tr>')
        return self.table(ident, caption_key, headers, rows)

    # Color --------------------------------------------------------------

    UI_ROLES = ("background", "foreground", "primary", "primary-foreground")

    def context_values(self, context: str) -> dict[str, str]:
        """Every semantic color token's CSS color in one context."""
        values = {}
        for item in self.foundations.get("color", {}).get("semantic", []):
            _, value = self.color_target(item["name"], context)
            if value:
                values[item["name"]] = value
        return values

    def ui_specimen(self, context: str) -> str:
        """A small interface painted only with the proposal's own roles in one context."""
        values = self.context_values(context)
        style = self.style(**{f"ui_{name.replace('-', '_')}": value for name, value in values.items()})
        charts = "".join(
            f'<span class="ui-bar" data-role="chart-{index}" style="{self.style(bar=f"{30 + index * 12}%")}"></span>'
            for index in range(1, 6) if f"chart-{index}" in values
        )
        chart = f'<div class="ui-chart">{charts}</div>' if charts else ""
        return (
            f'<div class="ui-spec" data-context="{escape(context, quote=True)}" data-role="background foreground" style="{style}">'
            f'<p class="ui-context">{escape(context)}</p>'
            f'<div class="ui-card" data-role="card card-foreground border">'
            f'<p class="ui-title">{self.t("ui_title")}</p>'
            f'<p class="ui-muted" data-role="muted-foreground">{self.t("ui_muted")}</p>'
            f'<span class="ui-chip" data-role="muted muted-foreground">{self.t("ui_chip")}</span>'
            f'{chart}'
            f'<div class="ui-input" data-role="input ring"><span>{self.t("ui_input")}</span></div>'
            f'<div class="ui-actions"><span class="ui-btn is-primary" data-role="primary primary-foreground">{self.t("ui_primary")}</span>'
            f'<span class="ui-btn is-secondary" data-role="secondary secondary-foreground">{self.t("ui_secondary")}</span>'
            f'<span class="ui-btn is-accent" data-role="accent accent-foreground">{self.t("ui_accent")}</span></div>'
            f'<div class="ui-popover" data-role="popover popover-foreground"><span>{self.t("ui_menu_week")}</span><span>{self.t("ui_menu_month")}</span></div>'
            f'<p class="ui-alert" data-role="destructive">{self.t("ui_destructive")}</p>'
            f"</div></div>"
        )

    def color_story(self) -> str:
        """A pinned stage beside the color roles, one role per step.

        With surface-and-text roles the stage is a small interface painted in each
        theme; otherwise it is the ramps. The stage repeats what the steps and
        tables say, so it is hidden from assistive technology.
        """
        items = self.foundations["color"].get("semantic", [])
        if len(items) < 2:
            return ""
        names = {item["name"] for item in items}
        contexts = self.context_columns(items) or ["light"]
        ui = all(role in names for role in self.UI_ROLES)
        if ui:
            painted = [context for context in contexts if context != "default"] or ["default"]
            panels = "".join(self.ui_specimen(context) for context in painted)
            stage_body = f'<div class="ui-specs">{panels}</div>'
        else:
            groups: dict[str, list[dict[str, Any]]] = {}
            for item in self.foundations["color"].get("primitives", []):
                groups.setdefault(item.get("group") or item["name"].rsplit("-", 1)[0], []).append(item)
            ramps = []
            for group, members in groups.items():
                tiles = []
                for item in self.by_lightness(members):
                    value = item.get("value")
                    step = escape(str(item.get("step") or item["name"].rsplit("-", 1)[-1]))
                    known = value != UNKNOWN and parse_color(value) is not None
                    style = f' style="{self.style(token_value=value)}"' if known else ""
                    state = "" if known else " is-unknown"
                    tiles.append(
                        f'<li class="story-tile{state}" data-tile="{escape(item["name"], quote=True)}"{style}><span>{step}</span></li>'
                    )
                ramps.append(f'<div class="story-ramp"><span class="story-group">{escape(group)}</span><ol>{"".join(tiles)}</ol></div>')
            stage_body = (
                f'<div class="story-ramps">{"".join(ramps)}</div>'
                '<div class="story-pair"><span class="story-sample">Aa 가 あ</span><code class="story-name"></code></div>'
            )
        checks: dict[str, list[dict[str, Any]]] = {}
        for check in self.report["contrast"]:
            checks.setdefault(check["token"], []).append(check)
        steps = []
        for item in items:
            refs = item["references"]
            used = [target for target in refs.values() if isinstance(target, str) and target in self.primitives]
            chips = "".join(
                f'<span class="story-ref"><span class="story-context">{escape(context)}</span>'
                f"{self.ref(target, context, swatch=True)}</span>"
                for context, target in refs.items()
            )
            pair = next((check for check in checks.get(item["name"], []) if check["status"] != "unknown"), None)
            data = (
                f' data-refs="{escape(" ".join(used), quote=True)}" data-name="{escape(item["name"], quote=True)}"'
            )
            if pair:
                data += f' data-fg="{escape(pair["foreground"], quote=True)}" data-bg="{escape(pair["background"], quote=True)}"'
            results = "".join(
                f'<li><strong>{check["ratio"]}:1</strong> '
                f'{self.t("contrast_pass") if check["status"] == "pass" else self.t("contrast_fail")} '
                f'<span class="muted-small">≥ {check["minimum"]} · {escape(check["against"])} · {escape(check["context"])}</span></li>'
                for check in checks.get(item["name"], []) if check["status"] != "unknown"
            )
            results_list = f'<ul class="story-checks">{results}</ul>' if results else ""
            steps.append(
                f'<li class="story-step"{data}><h4><code class="token">{escape(item["name"])}</code></h4>'
                f'<p>{escape(item["role"])}</p><p class="story-refs">{chips}</p>{results_list}</li>'
            )
        kind = " is-ui" if ui else ""
        return (
            f'<div class="sub story{kind}" id="color-story" data-story><h3>{self.t("story_title")}</h3>'
            f'<p>{self.t("story_intro_ui" if ui else "story_intro")}</p>'
            f'<div class="story-grid"><div class="story-stage" aria-hidden="true">{stage_body}'
            '<div class="story-progress"></div></div>'
            f'<ol class="story-steps">{"".join(steps)}</ol></div></div>'
        )

    def ramps(self) -> str:
        brand_tokens = {item.get("token") for item in self.report.get("brand_colors") or []}
        groups: dict[str, list[dict[str, Any]]] = {}
        for item in self.foundations["color"].get("primitives", []):
            groups.setdefault(item.get("group") or item["name"].rsplit("-", 1)[0], []).append(item)
        out = []
        for group, items in groups.items():
            steps = []
            for index, item in enumerate(self.by_lightness(items)):
                value = item.get("value")
                step = item.get("step") or item["name"].rsplit("-", 1)[-1]
                state = " is-unknown" if value == UNKNOWN else ""
                if item["name"] in brand_tokens:
                    state += " is-brand"
                style = self.style(token_value=value if value != UNKNOWN else None, i=str(index))
                label = self.t("unknown") if value == UNKNOWN else escape(str(value))
                mark = f'<em class="ramp-mark">{self.t("brand_mark")}</em>' if item["name"] in brand_tokens else ""
                steps.append(
                    f'<li class="ramp-step{state}" style="{style}"><strong>{escape(str(step))}</strong>{mark}<span>{label}</span></li>'
                )
            out.append(
                f'<div class="ramp-group"><h4>{escape(group)}</h4>'
                f'<ol class="ramp" aria-label="{escape(group, quote=True)}">{"".join(steps)}</ol></div>'
            )
        return "".join(out)

    def color(self) -> str:
        block = self.foundations["color"]
        primitives = self.ramps() + self.table(
            "color-primitives", "color_primitives_caption",
            self.headers("color", ["th_name", "th_preview", "th_value", "th_formats", "th_consolidates", "th_evidence"]),
            self.primitive_rows("color", "color-swatch", formats=True),
        )
        checks: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for check in self.report["contrast"]:
            checks.setdefault((check["token"], check["context"]), []).append(check)
        items = block.get("semantic", [])
        columns = self.context_columns(items)
        rows = []
        for item in items:
            cells = []
            references = item["references"]
            for column in columns:
                target = references.get(column, references.get("default") if list(references) == ["default"] else None)
                context_checks = checks.get((item["name"], column), [])
                verdicts = "".join(self.contrast_check(check, False) for check in context_checks)
                # A language or breakpoint is also checked in dark; that result sits in its column, labeled.
                verdicts += "".join(
                    self.contrast_check(check, True)
                    for (token, context), combined in checks.items()
                    if token == item["name"] and context.startswith(f"{column}+")
                    for check in combined
                )
                cells.append(f"<td>{self.ref(target, column, swatch=True)}{verdicts}</td>")
            rows.append(
                f'<tr><th scope="row"><code class="token">{escape(item["name"])}</code></th>{"".join(cells)}{self.role(item)}</tr>'
            )
        semantic = self.table(
            "color-semantic", "color_semantic_caption",
            ["th_name"] + [f"={column}" for column in columns] + ["th_role"], rows,
        )
        return self.section(
            "color",
            self.sub("primitives", primitives, "color_formats_note") + self.color_story() + self.sub("semantic", semantic),
        )

    # Typography ----------------------------------------------------------

    def type_roles_for(self) -> dict[str, list[str]]:
        """Primitive name -> the semantic type roles that use it."""
        roles: dict[str, list[str]] = {}
        for item in self.foundations.get("typography", {}).get("semantic", []):
            for target in item.get("references", {}).values():
                if isinstance(target, str):
                    roles.setdefault(target, [])
                    if item["name"] not in roles[target]:
                        roles[target].append(item["name"])
        return roles

    def ladder(self, spec: dict[str, Any], source: dict[str, Any], colors: dict[str, Any], surface_token: str | None, context: str) -> str:
        """The proposal's type sizes set in this face, over the surface color's ramp.

        Only sizes the proposal defines are drawn, and only when there are at
        least three. Each row names its size in px and the roles that use it;
        row colors are the ramp's own primitives, and the text color is chosen
        by contrast.
        """
        primitives = self.foundations.get("typography", {}).get("primitives", [])
        roles_for = self.type_roles_for()
        sizes: dict[str, dict[str, Any]] = {}
        for item in primitives:
            size = (item.get("value") or {}).get("font_size")
            if not isinstance(size, str) or not size or size == UNKNOWN:
                continue
            entry = sizes.setdefault(size, {"px": length_px(size), "roles": []})
            entry["roles"] += [role for role in roles_for.get(item["name"], []) if role not in entry["roles"]]
        if len(sizes) < 3:
            return ""
        ordered = sorted(sizes, key=lambda label: (sizes[label]["px"] is None, sizes[label]["px"] or 0.0))
        primitive, _ = self.color_target(surface_token or "", context) if surface_token else (None, None)
        ramp = self.ramp_of(primitive) or [(primitive or "", colors["background"])]
        scripts = source.get("scripts") or spec.get("scripts") or ["latin"]
        preferred = self.PAGE_SCRIPT.get(self.question_language, "latin")
        script = preferred if preferred in scripts else ("latin" if "latin" in scripts else scripts[0])
        sample, sample_lang = self.LADDER_SAMPLE.get(script, self.LADDER_SAMPLE["latin"])
        rows = []
        for index, label in enumerate(ordered):
            _, background = ramp[min(len(ramp) - 1, index * len(ramp) // len(ordered))]
            px = sizes[label]["px"]
            # The row also holds the small size and role labels, so it needs the text minimum.
            foreground = self.readable_on(
                background, [colors.get("foreground"), colors.get("background"), "#ffffff", "#111111"], False
            )
            number = svg_number(px) if px else escape(label)
            roles = ", ".join(sizes[label]["roles"])
            role_note = f'<span class="ladder-role">{escape(roles)}</span>' if roles else ""
            row_style = self.style(row_bg=background, row_fg=foreground, row_size=label, i=str(index))
            rows.append(
                f'<li class="ladder-row" style="{row_style}"><span class="ladder-size">{number}{role_note}</span>'
                f'<span class="ladder-sample" lang="{sample_lang}">{escape(sample)}</span></li>'
            )
        return (
            f'<div class="poster-ladder"><p class="poster-label">{self.t("ladder_title")} · px</p>'
            f'<ol class="ladder">{"".join(rows)}</ol></div>'
        )

    def posters(self) -> str:
        """Typeface posters: every face on each surface the proposal declares for it."""
        specimens = self.report.get("specimens") or []
        if not specimens:
            return ""
        cards = []
        plan = []
        for spec in specimens:
            surfaces = spec.get("surfaces") or [{"id": "default", "label": spec["category_label"], "context": "light", "colors": spec["colors"]}]
            for surface in surfaces:
                plan.append((spec, surface))
        for index, (spec, surface) in enumerate(plan, start=1):
            cards.append(self.poster(index, len(plan), spec, surface))
        notes = []
        if any(spec["delivery"] == "google-fonts" for spec in specimens):
            notes.append(f'<p class="muted-small">{self.t("poster_network_note")}</p>')
        if any(spec["delivery"] != "google-fonts" and spec["family"] not in CSS_GENERIC_FAMILIES for spec in specimens):
            notes.append(f'<p class="muted-small">{self.t("poster_local_note")}</p>')
        return (
            f'<div class="sub"><h3>{self.t("posters_title")}</h3><p>{self.t("posters_intro")}</p>'
            f'{"".join(notes)}<div class="posters">{"".join(cards)}</div></div>'
        )

    def poster(self, index: int, total: int, spec: dict[str, Any], surface: dict[str, Any] | None = None) -> str:
        source = next(
            (item for item in self.data.get("typeface_specimens", []) if item.get("id") == spec.get("id")), {}
        )
        surface = surface or {"id": "default", "label": spec["category_label"], "context": "light", "colors": spec["colors"]}
        # Without declared poster_surfaces the card uses poster_surface as is. A declared
        # surface is never recognized by its id, which the author is free to choose.
        if not source.get("poster_surfaces"):
            colors = dict(spec["colors"])
        else:
            colors = dict(surface.get("colors") or {})
            colors.setdefault("background", spec["colors"]["background"])
            colors.setdefault("foreground", spec["colors"]["foreground"])
        context = surface.get("context", "light")
        ident = f'poster-{spec["id"]}-{surface.get("id", "default")}'
        style = self.style(
            poster_bg=colors["background"], poster_fg=colors["foreground"], poster_muted=colors.get("muted"),
            poster_line=colors.get("border"), poster_display=colors.get("display"), poster_radius=spec.get("radius"),
            poster_font=spec["stack"], i=str(index - 1),
        )
        scripts = source.get("scripts") or spec.get("scripts") or ["latin"]
        cjk = ""
        if self.question_language == "ko" and "hangul" in scripts:
            cjk = "가"
        elif self.question_language == "ja" and ("kana" in scripts or "han" in scripts):
            cjk = "あ"
        hero_class = "poster-hero" if cjk else "poster-hero is-latin"
        hero = "Aa" + (f" {cjk}" if cjk else "")
        marker = ""
        if spec["basis"] == "hypothesis":
            marker = f'<span class="tag" data-basis="hypothesis">{self.t("hypothesis")}</span>'
        lines = ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz", "0123456789 &amp;@#%?!"]
        if "hangul" in scripts:
            lines.append('<span lang="ko">가나다라마바사 아자차카타파하</span>')
        if "kana" in scripts or "han" in scripts:
            lines.append('<span lang="ja">あいうえお アイウエオ 漢字</span>')
        glyphs = "<br>".join(lines)
        weights = sorted(spec["weights"]) if spec.get("weights") else [400]
        shown = [weights[0], weights[-1]] if len(weights) > 1 else weights
        pills = []
        variants = bool(spec.get("surfaces")) and len(spec.get("surfaces") or []) > 1
        if variants:
            # On a series of surface posters each card shows its delivered
            # weights on its own surface instead of repeating the same pills.
            samples = "".join(
                f'<span class="poster-weight" style="{self.style(pill_weight=str(weight))}">Aa<small>{weight}</small></span>'
                for weight in weights
            )
            pills.append(f'<div class="poster-weights">{samples}</div>')
        for theme in ("light", "dark"):
            if variants or f"{theme}_surface" not in spec["colors"]:
                continue
            chips = "".join(
                f'<span class="poster-pill" style="{self.style(pill_bg=spec["colors"][theme + "_surface"], pill_fg=spec["colors"][theme + "_text"], pill_weight=str(weight))}">'
                f"Aa {weight}</span>"
                for weight in shown
            )
            pills.append(
                f'<div class="poster-pair"><p class="poster-label">{self.t("poster_" + theme)}</p>'
                f'<div class="poster-pills">{chips}</div></div>'
            )
        polarity = f'<div class="poster-polarity">{"".join(pills)}</div>' if pills else ""
        license_ = spec["license"]
        facts = []
        if spec.get("designer"):
            facts.append(("poster_designer", escape(spec["designer"])))
        facts.append(("poster_weights", escape(spec["weights_text"])))
        facts.append(("poster_delivery", self.t("delivery_" + spec["delivery"].replace("-", "_"))))
        if license_.get("name") in (None, UNKNOWN):
            facts.append(("poster_license", self.unknown()))
        else:
            facts.append(("poster_license", escape(license_["name"])))
        rows = "".join(f"<div><dt>{self.t(key)}</dt><dd>{value}</dd></div>" for key, value in facts)
        surface_token = None
        poster_surfaces = source.get("poster_surfaces") or []
        match = next((item for item in poster_surfaces if item.get("id") == surface.get("id")), None)
        if match:
            surface_token = match.get("background")
        elif source.get("poster_surface"):
            surface_token = source["poster_surface"].get("background")
        return (
            f'<article class="poster" data-context="{escape(context, quote=True)}" style="{style}" aria-labelledby="{ident}">'
            f'<div class="poster-top"><span>{index:02d} / {total:02d}</span>'
            f'<span class="poster-badge">{escape(surface.get("label") or spec["category_label"])}</span></div>'
            f'<h4 class="poster-family" id="{ident}">{escape(spec["family"])}</h4>'
            f'<p class="poster-token"><code>{escape(spec["token_ref"])}</code>{marker}</p>'
            f'<p class="{hero_class}" aria-hidden="true">{hero}</p>'
            f'<div class="poster-block"><p class="poster-label">{self.t("poster_glyphs")}</p>'
            f'<p class="poster-glyphs">{glyphs}</p></div>'
            f'<div class="poster-block"><p class="poster-label">{self.t("poster_headline")}</p>'
            f'<p class="poster-headline">{escape(spec["headline"])}</p></div>'
            f'<div class="poster-block"><p class="poster-label">{self.t("poster_body")}</p>'
            f'<p class="poster-body">{escape(spec["body"])}</p></div>'
            f'<dl class="poster-facts">{rows}</dl>{polarity}'
            f"{self.ladder(spec, source, colors, surface_token, context)}</article>"
        )

    def type_roles(self) -> str:
        """Each type role set in its own style, with its numbers beside it."""
        items = self.foundations.get("typography", {}).get("semantic", [])
        by_name = {item["name"]: item for item in self.foundations.get("typography", {}).get("primitives", [])}
        default_text = self.data.get("specimen_text") or self.s.get("specimen_text", "")
        rows = []
        for item in items:
            target = context_target(item["name"], "default", self.semantic)
            primitive = by_name.get(target) if isinstance(target, str) else None
            if not primitive:
                continue
            value = primitive.get("value") or {}
            style = self.style(**{f"token_{field}": value.get(field) for field in TYPE_FIELDS})
            size = value.get("font_size")
            px = length_px(size)
            numbers = " · ".join(
                part for part in (
                    f"{svg_number(px)}px" if px else (size if isinstance(size, str) else ""),
                    f"lh {value.get('line_height')}" if value.get("line_height") not in (None, UNKNOWN) else "",
                    f"w {value.get('font_weight')}" if value.get("font_weight") not in (None, UNKNOWN) else "",
                ) if part
            )
            specimen = escape(primitive.get("specimen") or default_text)
            rows.append(
                f'<li class="type-role"><div class="type-role-meta"><code class="token">{escape(item["name"])}</code>'
                f'<span class="muted-small">{escape(numbers)} · {escape(str(target))}</span></div>'
                f'<p class="specimen" style="{style}">{specimen}</p></li>'
            )
        if not rows:
            return ""
        return self.sub("type_roles_title", f'<ol class="type-roles">{"".join(rows)}</ol>')

    def typography(self) -> str:
        block = self.foundations["typography"]
        default_text = self.data.get("specimen_text") or self.s.get("specimen_text", "")
        rows = []
        for item in block.get("primitives", []):
            value = item.get("value") or {}
            style = self.style(**{f"token_{field}": value.get(field) for field in TYPE_FIELDS})
            order = ("font_size", "font_weight", "line_height", "letter_spacing", "font_family")
            values = "".join(
                f'<div><dt>{self.t(field)}</dt><dd>{self.value(value.get(field))}</dd></div>' for field in order
            )
            specimen = escape(item.get("specimen") or default_text)
            rows.append(
                f'<tr><th scope="row"><code class="token">{escape(item["name"])}</code>'
                f'<p class="muted-small">{self.basis(item)}</p></th>'
                f'<td><p class="specimen" style="{style}">{specimen}</p><dl class="type-values">{values}</dl></td></tr>'
            )
        primitives = self.table(
            "type-primitives", "type_primitives_caption", ["th_name", "th_specimen"], rows,
        )
        semantic = self.semantic_table("typography", "type-semantic", "type_semantic_caption")
        return self.section(
            "typography",
            self.posters() + self.type_roles() + self.sub("primitives", primitives) + self.sub("semantic", semantic),
        )

    # Spacing -----------------------------------------------------------

    def spacing_scale(self) -> str:
        """The scale as squares on one baseline, each with its size in px."""
        steps = []
        items = [
            (item, length_px(item.get("value")))
            for item in self.foundations["spacing"].get("primitives", [])
        ]
        known = [(item, px) for item, px in items if px]
        if not known:
            return ""
        for index, (item, px) in enumerate(sorted(known, key=lambda pair: pair[1])):
            steps.append(
                f'<li class="space-step" style="{self.style(space=item["value"], i=str(index))}">'
                f'<span class="space-square" aria-hidden="true"></span>'
                f'<span class="space-num">{svg_number(px)}</span><code>{escape(item["name"])}</code></li>'
            )
        return (
            f'<figure class="zoomed" style="{self.style(zoom=str(self.zoom()))}"><ol class="space-scale">{"".join(steps)}</ol>'
            f'<figcaption class="zoom-note">{self.t("zoom_note").replace("{zoom}", svg_number(self.zoom()))}</figcaption></figure>'
        )

    def zoom(self) -> float:
        """One magnification for every spacing drawing, so sizes stay comparable."""
        values = [length_px(item.get("value")) for item in self.foundations.get("spacing", {}).get("primitives", [])]
        largest = max([value for value in values if value] or [16.0])
        return float(max(1, min(4, int(160 // largest))))

    def spacing_roles(self) -> str:
        """Each spacing role drawn as the distance it sets between two things."""
        rows = []
        for index, item in enumerate(self.foundations["spacing"].get("semantic", [])):
            references = item.get("references", {})
            contexts = []
            for context, target in references.items():
                value = self.primitives.get(target) if isinstance(target, str) else None
                px = length_px(value)
                if not px:
                    continue
                contexts.append(
                    f'<div class="gap-demo" style="{self.style(gap=value, i=str(index))}">'
                    f'<span class="gap-block" aria-hidden="true"></span>'
                    f'<span class="gap-measure" aria-hidden="true"><span>{svg_number(px)}</span></span>'
                    f'<span class="gap-block" aria-hidden="true"></span>'
                    f'<span class="gap-context">{escape(context)} · {escape(str(target))}</span></div>'
                )
            if not contexts:
                continue
            rows.append(
                f'<li class="gap-role"><div class="gap-meta"><code class="token">{escape(item["name"])}</code>'
                f'<p>{escape(item["role"])}</p></div><div class="gap-demos">{"".join(contexts)}</div></li>'
            )
        if not rows:
            return ""
        note = f'<p class="zoom-note">{self.t("zoom_note").replace("{zoom}", svg_number(self.zoom()))}</p>'
        body = f'<div class="zoomed" style="{self.style(zoom=str(self.zoom()))}"><ol class="gap-roles">{"".join(rows)}</ol>{note}</div>'
        return self.sub("space_roles_title", body)

    def spacing(self) -> str:
        primitives = self.table(
            "space-primitives", "space_primitives_caption",
            self.headers("spacing", ["th_name", "th_preview", "th_value", "th_consolidates", "th_evidence"]),
            self.primitive_rows("spacing", "space-bar"),
        )
        semantic = self.semantic_table("spacing", "space-semantic", "space_semantic_caption")
        return self.section(
            "spacing",
            self.spacing_scale() + self.spacing_roles()
            + self.sub("primitives", primitives, "space_note") + self.sub("semantic", semantic),
        )

    # Layout --------------------------------------------------------------

    def layout(self) -> str:
        block = self.foundations["layout"]
        body = ""
        diagram = {item.get("diagram"): item for item in block.get("semantic", []) if item.get("diagram")}
        breakpoints = self.data.get("breakpoints", [])
        widths = [length_px(item.get("min_width")) for item in breakpoints]
        widest = max([width for width in widths if width] or [0]) or None

        def resolve(kind: str, name: str) -> tuple[str | None, str | None]:
            item = diagram.get(kind)
            if not item:
                return None, None
            target = item["references"].get(name) or item["references"].get("default")
            value = self.primitives.get(target) if target and target != UNKNOWN else None
            return (target if isinstance(target, str) else None), value

        frames = []
        for index, breakpoint in enumerate(breakpoints):
            name = breakpoint["name"]
            width = length_px(breakpoint.get("min_width"))
            share = f"{max(width / widest * 100, 32):.1f}%" if width and widest else "32%"
            pad_name, pad = resolve("page-padding", name)
            content_name, content = resolve("content-width", name)
            pad_px = length_px(pad)
            # A frame without a width is drawn at a 360px phone so its padding keeps a true proportion.
            basis_px = width if width and width >= 360 else 360.0
            pad_share = f"{max(pad_px / basis_px * 100, 2.5):.2f}%" if pad_px else "4%"
            # The container caps its width only where the frame is wider than it.
            content_px = length_px(content)
            available = basis_px - 2 * (pad_px or 0)
            inner_share = f"{min(content_px / available, 1) * 100:.1f}%" if content_px and available > 0 else "100%"
            hypothesis = (
                f' <span class="tag" data-basis="hypothesis">{self.t("hypothesis")}</span>'
                if breakpoint.get("basis") == "hypothesis" and breakpoint.get("min_width") not in (None, "", UNKNOWN)
                else ""
            )
            pad_label = f'{escape(str(pad_name))} · {self.value(pad)}' if pad_name else self.unknown()
            content_label = f'{escape(str(content_name))} · {self.value(content)}' if content_name else self.unknown()
            width_label = f"{svg_number(width)}px" if width else self.value(breakpoint.get("min_width"))
            frames.append(
                f'<figure class="frame" style="{self.style(frame_share=share, pad_share=pad_share, inner_share=inner_share, i=str(index))}">'
                f'<figcaption><strong>{escape(name)}</strong> <span class="frame-width">≥ {self.value(breakpoint.get("min_width"))} · {width_label}</span>{hypothesis}</figcaption>'
                f'<div class="frame-canvas"><span class="frame-pad" aria-hidden="true"><span>{svg_number(pad_px) if pad_px else ""}</span></span>'
                f'<div class="frame-content"><span class="frame-dim">{self.t("frame_width")} {content_label}</span></div>'
                f'<span class="frame-pad" aria-hidden="true"></span></div>'
                f'<p class="frame-note">{self.t("frame_padding")} {pad_label}</p></figure>'
            )
        if frames:
            body += self.sub("breakpoints", f'<div class="frames">{"".join(frames)}</div>')
        if block.get("primitives"):
            body += self.sub("primitives", self.table(
                "layout-primitives", "layout_primitives_caption",
                self.headers("layout", ["th_name", "th_value", "th_consolidates", "th_evidence"]),
                self.primitive_rows("layout", None),
            ))
        body += self.sub("semantic", self.semantic_table("layout", "layout-semantic", "layout_semantic_caption", "owner"))
        return self.section("layout", body)

    # Radius --------------------------------------------------------------

    @staticmethod
    def radius_px(value: Any) -> float | None:
        """A drawable radius in px: FULL_RADIUS_PX for a full rounding, None when it cannot be drawn."""
        if not isinstance(value, str):
            return None
        text = value.strip()
        if text == "0":
            return 0.0
        if text in ("50%", "100%"):
            return float(FULL_RADIUS_PX)
        px = length_px(text)
        if px is None:
            return None
        return float(FULL_RADIUS_PX) if px >= FULL_RADIUS_PX else px

    def radius_shapes(self) -> str:
        """Every radius at one magnification, so small differences stay visible.

        Values the figure cannot draw, such as em or calc(), stay in the table only.
        """
        items = [
            (index, item, self.radius_px(item.get("value")))
            for index, item in enumerate(self.foundations["radius"].get("primitives", []))
        ]
        finite = [px for _, _, px in items if px is not None and 0 < px < FULL_RADIUS_PX]
        zoom = float(max(1, min(4, int(64 // max(finite))))) if finite else 1.0
        shapes = []
        for index, item, px in items:
            value = item.get("value")
            if px is None:
                continue
            full = px >= FULL_RADIUS_PX
            number = self.t("radius_full") if full else f"{svg_number(px)}px"
            drawn = "50%" if full else f"{svg_number(px * zoom)}px"
            shapes.append(
                f'<li class="radius-shape" style="{self.style(token_value=value, drawn=drawn, i=str(index))}">'
                f'<span class="radius-box" aria-hidden="true"></span>'
                f'<span class="radius-num">{number}</span><code>{escape(item["name"])} · {escape(str(value))}</code></li>'
            )
        if not shapes:
            return ""
        note = self.t("zoom_note").replace("{zoom}", svg_number(zoom))
        return f'<figure class="zoomed"><ol class="radius-shapes">{"".join(shapes)}</ol><figcaption class="zoom-note">{note}</figcaption></figure>'

    def radius(self) -> str:
        primitives = self.table(
            "radius-primitives", "radius_primitives_caption",
            self.headers("radius", ["th_name", "th_preview", "th_value", "th_consolidates", "th_evidence"]),
            self.primitive_rows("radius", "radius-corner"),
        )
        semantic = self.semantic_table("radius", "radius-semantic", "radius_semantic_caption", "relationship")
        return self.section(
            "radius",
            self.radius_shapes() + self.sub("primitives", primitives, "radius_note") + self.sub("semantic", semantic),
        )

    # Export --------------------------------------------------------------

    def css_name(self, name: str) -> str:
        return "--" + re.sub(r"[^a-z0-9-]", "-", name.lower())

    @staticmethod
    def context_selector(context: str) -> str:
        """An attribute on the root for a context the CSS cannot target by itself.

        Tied to the root like the language selectors, so a .dark class anywhere
        still wins over it.
        """
        return f":where(:root)[data-context={json.dumps(context, ensure_ascii=False)}]"

    def export_contexts(self) -> dict[str, str]:
        """Selector or media query for each mapping context.

        Themes and languages keep their selectors. A breakpoint with a stated width
        becomes a min-width media query, one starting at 0 is the base :root, and one
        without a known width gets an attribute selector instead of overriding :root.
        A language selector has the specificity of one class, like .dark, so the
        order of the blocks decides between them (see export_css).
        """
        selectors = {"default": ":root", "light": ":root", "dark": ".dark"}
        for language in ("en", "ko", "ja"):
            selectors[language] = f":where(:root):lang({language})"
        for breakpoint in self.data.get("breakpoints", []):
            name, width = breakpoint.get("name"), breakpoint.get("min_width")
            if not isinstance(name, str) or name in selectors:
                continue
            px = media_px(width)
            if px is None:
                selectors[name] = self.context_selector(name)
            else:
                # A breakpoint starting at 0 is a media block too, so it wins over the
                # base the way every breakpoint does, never by declaration order.
                selectors[name] = f"@media (min-width: {str(width).strip()})"
        return selectors

    @staticmethod
    def media_order(selector: str) -> float:
        """Min-width of a media block, so wider blocks come later and win."""
        match = re.match(r"@media \(min-width: (.+)\)$", selector)
        px = media_px(match.group(1)) if match else None
        return px if px is not None else 0.0

    def export_css(self) -> str:
        """The proposal as CSS custom properties, ready to paste."""
        # "*/" in the title would close the comment early.
        title = str(self.data["title"]).replace("*/", "* /")
        lines = [f"/* {title} · {self.t('status_value')} */"]
        root: list[str] = []
        for foundation in FOUNDATIONS:
            for item in self.foundations.get(foundation, {}).get("primitives", []):
                value = item.get("value")
                note = " /* hypothesis */" if item.get("basis") == "hypothesis" else ""
                if foundation == "typography" and isinstance(value, dict):
                    for field in TYPE_FIELDS:
                        part = value.get(field)
                        name = f"{self.css_name(item['name'])}-{field.replace('_', '-')}"
                        root.append(f"  {name}: {part};{note}" if part not in (None, "", UNKNOWN) else f"  /* {name}: unknown */")
                elif value in (None, "", UNKNOWN):
                    root.append(f"  /* {self.css_name(item['name'])}: unknown */")
                else:
                    root.append(f"  {self.css_name(item['name'])}: {value};{note}")
        blocks: dict[str, list[str]] = {":root": root}
        selectors = self.export_contexts()
        type_names = {item["name"] for item in self.foundations.get("typography", {}).get("primitives", [])}
        for foundation in FOUNDATIONS:
            for item in self.foundations.get(foundation, {}).get("semantic", []):
                for context, target in item.get("references", {}).items():
                    # A context without a known selector gets an attribute selector to opt in.
                    selector = selectors.get(context) or self.context_selector(context)
                    block = blocks.setdefault(selector, [])
                    name = self.css_name(item["name"])
                    if not isinstance(target, str) or target == UNKNOWN:
                        block.append(f"  /* {name}: unknown */")
                    elif target in type_names:
                        for field in TYPE_FIELDS:
                            suffix = field.replace("_", "-")
                            block.append(f"  {name}-{suffix}: var({self.css_name(target)}-{suffix});")
                    else:
                        block.append(f"  {name}: var({self.css_name(target)});")
        notes: dict[str, str] = {}
        for breakpoint in self.data.get("breakpoints", []):
            selector = selectors.get(breakpoint.get("name"))
            if isinstance(selector, str) and selector.startswith("@media"):
                label = str(breakpoint["name"]).replace("*/", "* /")
                notes[selector] = f"{label} · hypothesis" if breakpoint.get("basis") == "hypothesis" else label
        # The base comes first, then breakpoints narrowest first so a wider one wins,
        # then languages and other contexts, and the theme last, so a theme value
        # always wins: every selector here has the specificity of one class, and a
        # .dark set on a descendant overrides what the root declares in any case.
        media = sorted((selector for selector in blocks if selector.startswith("@media")), key=self.media_order)
        rest = [selector for selector in blocks if not selector.startswith("@media") and selector not in (":root", ".dark")]
        ordered = [selector for selector in (":root",) if selector in blocks] + media + rest
        ordered += [selector for selector in (".dark",) if selector in blocks]
        for selector in ordered:
            block = blocks[selector]
            if not block:
                continue
            if selector.startswith("@media"):
                # Name the breakpoint and keep its hypothesis label, as the page does.
                note = notes.get(selector)
                head = f"{selector} {{ /* {note} */" if note else f"{selector} {{"
                lines.append(f"{head}\n  :root {{\n" + "\n".join("  " + line for line in block) + "\n  }\n}")
            else:
                lines.append(f"{selector} {{\n" + "\n".join(block) + "\n}")
        return "\n\n".join(lines) + "\n"

    # Design-token JSON follows the Design Tokens Format Module 2025.10: colors and
    # dimensions are objects, typography has all five parts, names carry no dots.
    EXTENSION = "io.github.fromiron.leeskills"
    DIMENSION = re.compile(r"^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em)?\s*$", re.ASCII)
    FONT_WEIGHTS = frozenset({
        "thin", "hairline", "extra-light", "ultra-light", "light", "normal", "regular", "book", "medium",
        "semi-bold", "demi-bold", "bold", "extra-bold", "ultra-bold", "black", "heavy", "extra-black", "ultra-black",
    })

    @staticmethod
    def dtcg_number(value: float) -> int | float:
        rounded = round(value, 4)
        return int(rounded) if rounded == int(rounded) else rounded

    def dtcg_color(self, value: Any) -> dict[str, Any] | None:
        """A color object in the space the value was written in: oklch, else sRGB."""
        color = parse_color(value)
        if color is None:
            return None
        if value.strip().lower().startswith("oklch"):
            lightness, chroma, hue = (self.dtcg_number(part) for part in color.oklch)
            # Rounding can lift a hue just under 360 to 360, outside the format's range.
            space, components = "oklch", [lightness, chroma, self.dtcg_number(hue % 360)]
        else:
            space, components = "srgb", [self.dtcg_number(channel) for channel in color.rgb]
        result: dict[str, Any] = {"colorSpace": space, "components": components}
        if color.alpha < 1:
            result["alpha"] = self.dtcg_number(color.alpha)
        if color.in_gamut:
            result["hex"] = color_formats(color)["hex"][:7]
        return result

    def dtcg_dimension(self, value: Any, em_base: dict[str, Any] | None = None) -> dict[str, Any] | None:
        """A px or rem dimension; an em length only when a font size gives it a base."""
        match = self.DIMENSION.match(value) if isinstance(value, str) else None
        if not match:
            return None
        number, unit = float(match.group(1)), match.group(2)
        if unit is None:
            return {"value": 0, "unit": "px"} if number == 0 else None
        if unit == "em":
            if em_base is None:
                return None
            return {"value": self.dtcg_number(number * em_base["value"]), "unit": em_base["unit"]}
        return {"value": self.dtcg_number(number), "unit": unit}

    def dtcg_typography(self, value: dict[str, Any]) -> dict[str, Any] | None:
        """All five typography parts, or None when one cannot be written in the format."""
        family_text = value.get("font_family")
        if not isinstance(family_text, str) or "(" in family_text or family_text == UNKNOWN:
            return None
        families = [part.strip().strip("'\"") for part in family_text.split(",") if part.strip()]
        size = self.dtcg_dimension(value.get("font_size"))
        weight_text = str(value.get("font_weight", "")).strip().lower()
        weight: int | str | None = None
        if weight_text.isdigit() and 1 <= int(weight_text) <= 1000:
            weight = int(weight_text)
        elif weight_text in self.FONT_WEIGHTS:
            weight = weight_text
        spacing_text = str(value.get("letter_spacing", "")).strip().lower()
        # CSS computes letter-spacing: normal to zero.
        spacing = {"value": 0, "unit": "px"} if spacing_text == "normal" else self.dtcg_dimension(spacing_text, size)
        line = None
        line_text = str(value.get("line_height", "")).strip()
        if size is not None:
            if re.fullmatch(r"\d+(?:\.\d+)?", line_text):
                line = self.dtcg_number(float(line_text))
            elif re.fullmatch(r"\d+(?:\.\d+)?%", line_text):
                line = self.dtcg_number(float(line_text[:-1]) / 100)
            else:
                height = self.dtcg_dimension(line_text)
                if height is not None and size["value"] != 0:
                    scale = {"px": 1, "rem": 16}
                    line = self.dtcg_number(height["value"] * scale[height["unit"]] / (size["value"] * scale[size["unit"]]))
        if not families or size is None or weight is None or spacing is None or line is None:
            return None
        return {
            "fontFamily": families[0] if len(families) == 1 else families,
            "fontSize": size, "fontWeight": weight, "letterSpacing": spacing, "lineHeight": line,
        }

    def css_only(self, group: dict[str, Any], name: str, value: Any, basis: str | None = None) -> None:
        """Keep a value the format cannot express, as CSS, in the group's extension, with its basis."""
        extension = group.setdefault("$extensions", {}).setdefault(self.EXTENSION, {})
        extension.setdefault("css", {})[name] = value
        if basis:
            extension.setdefault("basis", {})[name] = basis

    def export_json(self) -> str:
        """The proposal as design-token JSON (Design Tokens Format Module 2025.10).

        Primitives sit under their foundation with their evidence basis in
        $extensions; semantic tokens sit under one group per context, such as light
        and dark, and alias the primitives. A value the format cannot express, such
        as min() or an em length without a font size, stays as CSS in the group's
        $extensions, so nothing is dropped silently. Unknown values are left out.
        """
        tree: dict[str, Any] = {}
        owner: dict[str, str] = {}
        kind_of: dict[str, str] = {}
        flat = lambda name: name.replace(".", "-")  # noqa: E731
        for foundation in FOUNDATIONS:
            group: dict[str, Any] = {}
            for item in self.foundations.get(foundation, {}).get("primitives", []):
                value, name = item.get("value"), flat(item["name"])
                if value in (None, "", UNKNOWN):
                    continue
                if foundation == "typography" and isinstance(value, dict):
                    kind, converted = "typography", self.dtcg_typography(value)
                    # Field names as the CSS export writes them, such as font-size.
                    css: Any = {
                        field.replace("_", "-"): value[field]
                        for field in TYPE_FIELDS if value.get(field) not in (None, "", UNKNOWN)
                    }
                elif foundation == "color":
                    kind, converted, css = "color", self.dtcg_color(value), value
                else:
                    kind, converted, css = "dimension", self.dtcg_dimension(value), value
                if converted is None:
                    self.css_only(group, name, css, item.get("basis", "observed"))
                    continue
                entry: dict[str, Any] = {
                    "$type": kind, "$value": converted,
                    "$extensions": {self.EXTENSION: {"basis": item.get("basis", "observed")}},
                }
                group[name] = entry
                owner[item["name"]] = foundation
                kind_of[item["name"]] = kind
            if group:
                tree[foundation] = group
        breakpoints: dict[str, Any] = {}
        for breakpoint in self.data.get("breakpoints", []):
            name, raw = breakpoint.get("name"), breakpoint.get("min_width")
            if not isinstance(name, str) or raw in (None, "", UNKNOWN):
                continue
            basis = breakpoint.get("basis", "observed")
            # In a media query em and rem both use the initial font size, so em converts exactly.
            width = self.dtcg_dimension(raw, {"value": 1, "unit": "rem"})
            if width is None:
                self.css_only(breakpoints, name, str(raw).strip(), basis)
                continue
            breakpoints[name] = {
                "$type": "dimension", "$value": width, "$extensions": {self.EXTENSION: {"basis": basis}},
            }
        themes: dict[str, dict[str, Any]] = {}
        for foundation in FOUNDATIONS:
            for item in self.foundations.get(foundation, {}).get("semantic", []):
                for context, target in item.get("references", {}).items():
                    if not isinstance(target, str) or target == UNKNOWN:
                        continue
                    group = themes.setdefault(context, {}).setdefault(foundation, {})
                    name = flat(item["name"])
                    if target not in owner:
                        # The primitive is CSS only, so the role is too, as the CSS export writes it.
                        if foundation == "typography":
                            # Only the fields the CSS export defines; unknown ones are comments there.
                            source = next(
                                (item.get("value") for item in self.foundations["typography"].get("primitives", [])
                                 if item["name"] == target and isinstance(item.get("value"), dict)), {}
                            )
                            fields = {
                                field.replace("_", "-"): f"var({self.css_name(target)}-{field.replace('_', '-')})"
                                for field in TYPE_FIELDS if source.get(field) not in (None, "", UNKNOWN)
                            }
                            self.css_only(group, name, fields)
                        else:
                            self.css_only(group, name, f"var({self.css_name(target)})")
                        continue
                    alias: dict[str, Any] = {
                        "$type": kind_of[target],
                        "$value": "{" + f"{owner[target]}.{flat(target)}" + "}",
                    }
                    if isinstance(item.get("role"), str) and item["role"].strip():
                        alias["$description"] = item["role"].strip()
                    group[name] = alias
        if breakpoints:
            tree["breakpoint" if "breakpoint" not in themes else "breakpoint-width"] = breakpoints
        for context, groups in themes.items():
            tree[context if context not in tree else f"{context}-theme"] = groups
        return json.dumps(tree, ensure_ascii=False, indent=2) + "\n"

    def export(self) -> str:
        blocks = []
        for ident, title_key, code in (("export-css", "export_css_title", self.export_css()), ("export-json", "export_json_title", self.export_json())):
            blocks.append(
                f'<div class="export-block"><div class="export-head"><h3 id="{ident}-title">{self.t(title_key)}</h3>'
                f'<button type="button" class="copy-button" data-copy="{ident}">{self.t("copy")}</button></div>'
                f'<pre class="export-code" id="{ident}" role="region" tabindex="0" aria-labelledby="{ident}-title"><code>{escape(code)}</code></pre></div>'
            )
        status = '<p class="copy-status" role="status" aria-live="polite"></p>'
        return self.section("export", f'<div class="export">{"".join(blocks)}{status}</div>')

    def changes(self) -> str:
        rows = []
        for change in self.data.get("changes", []):
            proposed = change.get("proposed")
            target = f'<code class="token">{escape(proposed)}</code>' if proposed else "—"
            rows.append(
                f'<tr><td class="value">{escape(change["current"])}</td><td>{target}</td>'
                f'<td>{self.t("action_" + change["action"])}</td>'
                f'<td class="evidence">{self.evidence(change.get("evidence"))}</td></tr>'
            )
        if not rows:
            rows.append(f'<tr><td colspan="4" class="muted-small">{self.t("none")}</td></tr>')
        table = self.table("changes", "changes_caption", ["th_current", "th_proposed", "th_action", "th_evidence"], rows)
        return self.section("changes", f'<div class="sub">{table}</div>')

    def decisions(self) -> str:
        cards = []
        decisions = self.data.get("decisions", {})
        for group in ("proposed", "retained", "rejected", "open"):
            items = decisions.get(group) or []
            body = "".join(f"<li>{escape(item)}</li>" for item in items) or f'<li>{self.t("none")}</li>'
            cards.append(f'<div class="decision"><h3 class="decision-title">{self.t("decision_" + group)}</h3><ul>{body}</ul></div>')
        return self.section("decisions", f'<div class="sub decisions">{"".join(cards)}</div>')

    def shell(self) -> str:
        order = self.present()
        nav = "".join(
            f'<li><a href="#{name}"><span class="nav-index" aria-hidden="true">{index:02d}</span>'
            f'{self.t("model_title" if name == "overview" else name)}</a></li>'
            for index, name in enumerate(order, start=1)
        )
        sections = [getattr(self, name)() for name in order]
        data = self.data
        basis = "<br>".join(escape(item) for item in data["evidence_basis"])
        boundary = "boundary_text_new_system" if data.get("mode") == "new-system" else "boundary_text"
        return f"""<!-- shell:start -->
  <a class="skip-link" href="#content">{self.t("skip")}</a>
  {self.cover()}
  <div class="app">
    <aside class="sidebar">
      <p class="brand"><strong>{escape(data["project"])}</strong></p>
      <nav class="nav" aria-labelledby="nav-label">
        <p id="nav-label" class="nav-group">{self.t("nav_label")}</p>
        <ol>{nav}</ol>
      </nav>
    </aside>
    <main id="content" class="panel" tabindex="-1">
      <div class="doc">
        <header class="intro">
          <p class="eyebrow">{self.t("breadcrumb")}</p>
          <div class="notice"><strong>{self.t("boundary_title")}</strong><p>{self.t(boundary)}</p></div>
          <dl class="meta"><div><dt>{self.t("meta_basis")}</dt><dd>{basis}</dd></div></dl>
          {self.legend()}
          {self.choices()}
        </header>
        {"".join(sections)}
        <footer class="doc-footer">{self.t("footer")}</footer>
      </div>
    </main>
  </div>
  <!-- shell:end -->"""


def render(data: dict[str, Any], template: str, report: dict[str, Any]) -> str:
    match = STRINGS.search(template)
    if not match:
        die("template is missing the chrome-strings JSON block")
    catalog = json.loads(match.group(1))
    language = data["language"].lower().split("-")[0]
    strings = catalog.get(language, catalog["en"])
    questions = {question["id"]: question for question in load_question_bank()["questions"]}
    page = Page(data, strings, report, questions)
    html = SHELL.sub(lambda _: page.shell(), template, count=1)
    html = html.replace("{{DOCUMENT_LANGUAGE}}", escape(data["language"], quote=True), 1)
    html = html.replace("{{DOCUMENT_TITLE}}", escape(data["title"]), 1)
    # The hand-fill instructions mention placeholders; the rendered page does not need them.
    html = re.sub(r"\n  <!--\n    Manual fill:.*?-->", "", html, count=1, flags=re.S)
    stylesheets = report.get("font_stylesheets") or []
    if stylesheets:
        # Only a typeface that opted into Google Fonts adds network requests, and
        # only these validated URLs; validate_html() refuses anything else.
        links = [
            '<link rel="preconnect" href="https://fonts.googleapis.com">',
            '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
        ] + [f'<link rel="stylesheet" href="{escape(url, quote=True)}">' for url in stylesheets]
        html = html.replace("</title>", "</title>\n  " + "\n  ".join(links), 1)
    return html


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Render a design-token proposal JSON file as one HTML page.")
    parser.add_argument("input", type=Path, help="Path to token proposal JSON")
    parser.add_argument("--output", type=Path, required=True, help="HTML file to write")
    parser.add_argument("--template", type=Path, default=DEFAULT_TEMPLATE, help="Template providing styles and strings")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    data = read_json(args.input)
    report = validate(data)
    if not report["valid"]:
        sys.stdout.write(json.dumps({"rendered": False, "proposal": report}, ensure_ascii=False, indent=2) + "\n")
        return 1
    try:
        template = args.template.read_text(encoding="utf-8")
    except FileNotFoundError:
        die(f"template not found: {args.template}")
    html = render(data, template, report)
    page_check = validate_html(html, report["font_stylesheets"])
    if page_check["valid"]:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(html, encoding="utf-8")
    result = {
        "rendered": page_check["valid"],
        "output": str(args.output) if page_check["valid"] else None,
        "unknown_values": report["unknown_values"],
        "hypothesis_values": report["hypothesis_values"],
        "warnings": report["warnings"],
        "html": page_check,
    }
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return 0 if page_check["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
