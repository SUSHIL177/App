#!/usr/bin/env python3
"""Render docs/USER-GUIDE.md (+ quick-start appendix) into a polished PDF."""

import re
import sys
from pathlib import Path

from reportlab.lib.colors import HexColor, white
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    HRFlowable,
    ListFlowable,
    ListItem,
    PageBreak,
    Paragraph,
    Preformatted,
    SimpleDocTemplate,
    Spacer,
)

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "UAP-User-Guide.pdf"

ACCENT = HexColor("#4f46e5")
DARK = HexColor("#0f172a")
MUTED = HexColor("#475569")
LINE = HexColor("#e2e8f0")
CODE_BG = HexColor("#f1f5f9")


def build_styles():
    base = getSampleStyleSheet()
    styles = {
        "title": ParagraphStyle(
            "Title2", parent=base["Title"], fontName="Helvetica-Bold",
            fontSize=24, leading=28, textColor=DARK, alignment=TA_LEFT, spaceAfter=4,
        ),
        "subtitle": ParagraphStyle(
            "Sub", parent=base["Normal"], fontSize=11, leading=15,
            textColor=MUTED, spaceAfter=18,
        ),
        "h1": ParagraphStyle(
            "H1", parent=base["Heading1"], fontName="Helvetica-Bold",
            fontSize=16, leading=20, textColor=DARK, spaceBefore=18, spaceAfter=8,
        ),
        "h2": ParagraphStyle(
            "H2", parent=base["Heading2"], fontName="Helvetica-Bold",
            fontSize=12.5, leading=16, textColor=ACCENT, spaceBefore=12, spaceAfter=6,
        ),
        "h3": ParagraphStyle(
            "H3", parent=base["Heading3"], fontName="Helvetica-Bold",
            fontSize=11, leading=14, textColor=DARK, spaceBefore=8, spaceAfter=4,
        ),
        "body": ParagraphStyle(
            "Body2", parent=base["Normal"], fontSize=9.5, leading=13.5,
            textColor=DARK, spaceAfter=6,
        ),
        "bullet": ParagraphStyle(
            "Bul", parent=base["Normal"], fontSize=9.5, leading=13.5,
            textColor=DARK, spaceAfter=2, leftIndent=10,
        ),
        "code": ParagraphStyle(
            "Code", parent=base["Code"], fontName="Courier",
            fontSize=8.2, leading=11, textColor=DARK,
            backColor=CODE_BG, borderPadding=6, spaceBefore=4, spaceAfter=8,
        ),
        "inline": ParagraphStyle(
            "Inl", parent=base["Normal"], fontName="Courier",
            fontSize=8.5, textColor=HexColor("#334155"),
        ),
        "tablecell": ParagraphStyle(
            "Tc", parent=base["Normal"], fontSize=8.5, leading=11.5, textColor=DARK,
        ),
        "tablehead": ParagraphStyle(
            "Th", parent=base["Normal"], fontName="Helvetica-Bold",
            fontSize=8.5, leading=11.5, textColor=white,
        ),
    }
    return styles


def md_inline(text: str, styles) -> str:
    """Convert a fragment of markdown inline syntax to reportlab markup."""
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"`([^`]+)`", lambda m: f'<font face="Courier" size="8.5">{m.group(1)}</font>', text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<i>\1</i>", text)
    return text


def parse_table(lines, start, styles):
    """Parse a markdown table starting at `start`. Returns (flowables, next_index)."""
    def cells(line):
        return [c.strip() for c in line.strip().strip("|").split("|")]

    header = cells(lines[start])
    rows = []
    i = start + 2  # skip separator
    while i < len(lines) and lines[i].strip().startswith("|"):
        rows.append(cells(lines[i]))
        i += 1

    from reportlab.platypus import Table, TableStyle

    data = [
        [Paragraph(md_inline(h, styles), styles["tablehead"]) for h in header]
    ]
    for row in rows:
        data.append([Paragraph(md_inline(c, styles), styles["tablecell"]) for c in row])

    t = Table(data, colWidths=None, repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
        ("TEXTCOLOR", (0, 0), (-1, 0), white),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [white, CODE_BG]),
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return t, i


def md_to_flowables(md: str, styles):
    lines = md.split("\n")
    out = []
    i = 0
    in_code = False
    code_buf = []
    bullets = []

    def flush_bullets():
        nonlocal bullets
        if bullets:
            out.append(ListFlowable(
                [ListItem(Paragraph(md_inline(b, styles), styles["bullet"]), leftIndent=14) for b in bullets],
                bulletType="bullet", start="•", leftIndent=14, bulletFontSize=8,
            ))
            bullets = []

    while i < len(lines):
        line = lines[i]

        # code fences
        if line.strip().startswith("```"):
            if in_code:
                flush_bullets()
                out.append(Preformatted("\n".join(code_buf), styles["code"]))
                code_buf = []
                in_code = False
            else:
                flush_bullets()
                in_code = True
            i += 1
            continue
        if in_code:
            code_buf.append(line)
            i += 1
            continue

        stripped = line.strip()

        # tables
        if stripped.startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s:\-|]+\|$", lines[i + 1].strip()):
            flush_bullets()
            t, i = parse_table(lines, i, styles)
            out.append(t)
            out.append(Spacer(1, 8))
            continue

        # headings
        m = re.match(r"^(#{1,4})\s+(.*)$", stripped)
        if m:
            flush_bullets()
            level = len(m.group(1))
            text = md_inline(m.group(2), styles)
            if level == 1 and not out:  # first h1 = doc title handled by cover
                out.append(Paragraph(text, styles["title"]))
            elif level == 1:
                out.append(Paragraph(text, styles["h1"]))
                out.append(HRFlowable(width="100%", thickness=0.8, color=LINE, spaceAfter=6))
            elif level == 2:
                out.append(Paragraph(text, styles["h2"]))
            else:
                out.append(Paragraph(text, styles["h3"]))
            i += 1
            continue

        # horizontal rule
        if re.match(r"^(-{3,}|\*{3,})$", stripped):
            flush_bullets()
            out.append(HRFlowable(width="100%", thickness=0.6, color=LINE, spaceBefore=4, spaceAfter=8))
            i += 1
            continue

        # bullets
        mb = re.match(r"^[-*]\s+(.*)$", stripped)
        if mb:
            bullets.append(mb.group(1))
            i += 1
            continue

        # numbered list — keep as plain paragraph with number intact
        mn = re.match(r"^(\d+)\.\s+(.*)$", stripped)
        if mn:
            flush_bullets()
            # escape/markdown-convert the body FIRST, then wrap the number in
            # bold tags (md_inline escapes raw HTML, so it must run first)
            body = md_inline(mn.group(2), styles)
            out.append(Paragraph(f"<b>{mn.group(1)}.</b> {body}", styles["body"]))
            i += 1
            continue

        # blank
        if not stripped:
            flush_bullets()
            i += 1
            continue

        # blockquote
        if stripped.startswith(">"):
            flush_bullets()
            out.append(Paragraph(md_inline(stripped.lstrip("> "), styles), styles["body"]))
            i += 1
            continue

        # paragraph (merge consecutive plain lines)
        flush_bullets()
        para = [stripped]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(
            r"^(#|```|\||[-*]\s|\d+\.\s|>)", lines[i].strip()
        ):
            para.append(lines[i].strip())
            i += 1
        out.append(Paragraph(md_inline(" ".join(para), styles), styles["body"]))

    flush_bullets()
    if in_code and code_buf:
        out.append(Preformatted("\n".join(code_buf), styles["code"]))
    return out


def footer(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(LINE)
    canvas.line(18 * mm, 14 * mm, A4[0] - 18 * mm, 14 * mm)
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(MUTED)
    canvas.drawString(18 * mm, 9 * mm, "UAP — Universal Automation Platform · User Guide · Confidential")
    canvas.drawRightString(A4[0] - 18 * mm, 9 * mm, f"Page {doc.page}")
    canvas.restoreState()


def main():
    guide = (ROOT / "docs" / "USER-GUIDE.md").read_text(encoding="utf-8")
    styles = build_styles()

    doc = SimpleDocTemplate(
        str(OUT),
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=20 * mm,
        title="UAP User & Operator Guide",
        author="UAP Platform",
    )

    story = []
    # Cover block
    story.append(Spacer(1, 30 * mm))
    story.append(Paragraph("UAP", styles["title"]))
    story.append(Paragraph("Universal Secure Enterprise Workflow<br/>Automation &amp; Orchestration Platform", styles["title"]))
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph("User &amp; Operator Guide · Version 0.1", styles["subtitle"]))
    story.append(HRFlowable(width="40%", thickness=2, color=ACCENT, spaceBefore=4, spaceAfter=12, hAlign="LEFT"))
    story.append(Paragraph(
        "Installation · Configuration · Daily operation · Security · Recovery · Reporting",
        styles["body"],
    ))
    story.append(Spacer(1, 8 * mm))
    story.append(Paragraph(
        "This document describes how to install, operate, and govern the UAP platform. "
        "All processing is local — the platform contains no external AI or LLM integrations "
        "and never transmits credentials, sessions, or business data to third-party services.",
        styles["body"],
    ))
    story.append(PageBreak())

    story.extend(md_to_flowables(guide, styles))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    print(f"Wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    sys.exit(main())
