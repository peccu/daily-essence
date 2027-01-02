#!/usr/bin/env python3
"""Render one Daily Essence issue: Move PDF + X4 EPUB + Kindle EPUB.

Usage: render.py <issue.json> <output-dir>
Writes move.pdf, x4.epub, kindle.epub, full-texts.json into output-dir.
Full article text is extracted (trafilatura when available) and placed in an
appendix at the end of every edition as a fallback behind essence + source link.
"""
from __future__ import annotations

import html
import json
import re
import sys
import urllib.request
import uuid
import zipfile
from html.parser import HTMLParser
from pathlib import Path

import segno
from PIL import Image, ImageDraw, ImageFont
from weasyprint import HTML

ACCENTS = ["#173f5f", "#167a7a", "#b54434", "#7a5c16", "#4a5d23", "#5b3a6e", "#8a4b2a", "#276fbf"]


def esc(v) -> str:
    return html.escape(str(v or ""), quote=True)


# ---------- full-text extraction ----------
class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.skip = 0
        self.parts: list[str] = []
        self.current: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "nav", "header", "footer", "aside", "form"):
            self.skip += 1
        if tag in ("p", "h1", "h2", "h3", "li", "blockquote", "pre"):
            self.current = []

    def handle_endtag(self, tag):
        if tag in ("script", "style", "nav", "header", "footer", "aside", "form") and self.skip:
            self.skip -= 1
        if tag in ("p", "h1", "h2", "h3", "li", "blockquote", "pre") and self.current:
            text = " ".join("".join(self.current).split())
            if len(text) > 40:
                self.parts.append(text)
            self.current = []

    def handle_data(self, data):
        if not self.skip:
            self.current.append(data)


def extract_full_text(url: str, provided: str) -> dict:
    if provided:
        return {"status": "provided", "text": provided}
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 DailyEssence/1.0"})
        with urllib.request.urlopen(req, timeout=25) as res:
            raw = res.read(3_000_000)
            charset = res.headers.get_content_charset() or "utf-8"
        page = raw.decode(charset, errors="replace")
    except Exception as e:  # noqa: BLE001
        return {"status": f"fetch_failed: {e}", "text": ""}
    try:
        import trafilatura

        text = trafilatura.extract(page, include_comments=False, include_tables=False)
        if text and len(text) > 400:
            return {"status": "extracted", "text": text.strip()}
    except Exception:  # noqa: BLE001
        pass
    parser = TextExtractor()
    try:
        parser.feed(page)
    except Exception:  # noqa: BLE001
        pass
    text = "\n\n".join(parser.parts)
    if len(text) > 400:
        return {"status": "extracted_fallback", "text": text}
    return {"status": "extraction_too_short", "text": text}


# ---------- shared fragments ----------
def paper_name(issue: dict) -> str:
    return "The Weekly Essence" if issue["edition"] == "weekly" else "The Daily Essence"


def paper_subtitle(issue: dict) -> str:
    return "エッセンス週刊" if issue["edition"] == "weekly" else "エッセンス日報"


def short_url(issue: dict, item: dict) -> str:
    return f"{issue['base_url']}/r/{item['short_id']}"


def source_html(issue, item, qr_src: str, pdf: bool = True) -> str:
    respond_qr = qr_src.replace(".png", "-respond.png")
    app_href = f"#app-{item['short_id']}" if pdf else f"appendix.xhtml#app-{item['short_id']}"
    return f"""
    <div class="source-box">
      <div class="qr-cell"><img class="qr" src="{esc(qr_src)}" alt="原文QR"/><div class="qr-label">原文</div></div>
      <div class="qr-cell"><img class="qr" src="{esc(respond_qr)}" alt="評価QR"/><div class="qr-label">評価 ◎？→×</div></div>
      <div class="source-text">
        <div class="source-code">{esc(item['short_id'])}</div>
        <div class="app-link"><a href="{esc(app_href)}">付録の全文へ →</a></div>
        <a href="{esc(short_url(issue, item))}">{esc(short_url(issue, item))}</a>
        <div class="source-note">{esc(item['url'])}</div>
        <div class="marks">印: <a href="{esc(short_url(issue, item))}/mark/essence">◎</a>
        <a href="{esc(short_url(issue, item))}/mark/question">？</a>
        <a href="{esc(short_url(issue, item))}/mark/try">→</a>
        <a href="{esc(short_url(issue, item))}/mark/not_for_me">×</a></div>
      </div>
    </div>"""


def article_html(issue, item, qr_src: str, pdf: bool) -> str:
    essence = "\n".join(f"<p>{esc(p)}</p>" for p in item.get("essence") or [])
    watch = "\n".join(f"<li>{esc(w)}</li>" for w in item.get("watch_points") or [])
    lines = '<div class="writing"><div class="writing-label">余白メモ</div><div class="line"></div><div class="line"></div></div>' if pdf else ""
    minutes = f" ・ 原文約{item['minutes']}分" if item.get("minutes") else ""
    return f"""
    <section class="article" id="{esc(item['short_id'])}">
      <div class="kicker">{esc(item.get('category') or 'Deep')}</div>
      <h2>{esc(item['title'])}</h2>
      <div class="meta">{esc(item['source'])}{minutes}</div>
      {f'<div class="summary"><strong>要約</strong><p>{esc(item["summary"])}</p></div>' if item.get('summary') else ''}
      {f'<div class="why"><strong>なぜ今日これか</strong><p>{esc(item["why_selected"])}</p></div>' if item.get('why_selected') else ''}
      {f'<div class="question"><span>問いを持って読む</span><p>{esc(item["question"])}</p></div>' if item.get('question') else ''}
      <h3>エッセンス</h3>{essence}
      {f'<h3>見るところ</h3><ul>{watch}</ul>' if watch else ''}
      {f'<div class="action"><strong>読後の小さな一手</strong><p>{esc(item["action"])}</p></div>' if item.get('action') else ''}
      {lines}
      {source_html(issue, item, qr_src, pdf)}
    </section>"""


def short_html(issue, item, qr_src: str, pdf: bool = True) -> str:
    return f"""
    <article class="note" id="{esc(item['short_id'])}">
      <h3>{esc(item['title'])}</h3>
      <div class="meta">{esc(item['source'])}</div>
      <p>{esc(item.get('note') or '')}</p>
      {source_html(issue, item, qr_src, pdf)}
    </article>"""


def front_html(issue, pdf: bool) -> str:
    deep = [i for i in issue["items"] if i["section"] == "deep"]
    short = [i for i in issue["items"] if i["section"] != "deep"]
    brief = "\n".join(f"<li>{esc(b)}</li>" for b in issue.get("day_in_brief") or [])
    contents = []
    for n, item in enumerate(issue["items"], 1):
        href = f"#{item['short_id']}" if pdf else f"{item['short_id']}.xhtml#{item['short_id']}"
        contents.append(f'<li><span>{n:02d}</span><a href="{esc(href)}">{esc(item["title"])}</a>'
                        f'<em>{esc(item["source"])}</em></li>')
    appendix_href = "#appendix" if pdf else "appendix.xhtml#appendix"
    contents.append(f'<li><span>{len(issue["items"]) + 1:02d}</span><a href="{appendix_href}">付録：全文</a><em>Appendix</em></li>')
    weather = issue.get("weather")
    weather_html = ""
    if weather and issue["edition"] == "daily":
        pop = f"<span>降水確率 {weather['pop_percent']}%</span>" if weather.get("pop_percent") is not None else ""
        weather_html = f"""<div class="weather"><div class="weather-place">{esc(weather['place'])}</div>
          <div class="weather-main">{esc(weather['summary'])}</div>
          <div class="weather-temp"><span class="high">最高 {weather['high_c']}℃</span>
          <span class="low">最低 {weather['low_c']}℃</span>{pop}</div></div>"""
    edition_label = "朝刊" if issue["edition"] == "daily" else "週刊深掘り"
    return f"""
    <section class="front" id="front">
      <div class="edition-badge {'weekly' if issue['edition'] == 'weekly' else 'daily'}"><span class="badge-date">{esc(issue['issue_date'][5:].replace('-', '/'))}</span><span class="badge-kind">{'週刊' if issue['edition'] == 'weekly' else '朝刊'}</span></div>
      <div class="masthead-rule"></div>
      <div class="edition-line"><span>{esc(issue['issue_date'])}・{edition_label} r{issue.get('revision',1)}</span><span>Osaka</span></div>
      <h1>{paper_name(issue)}</h1>
      <div class="subtitle">{paper_subtitle(issue)}</div>
      <div class="theme">{esc(issue['theme'])}</div>
      {f'<div class="brief-box"><h2>Day in Brief</h2><ul>{brief}</ul></div>' if brief else ''}
      {weather_html}
      <h2 class="contents-title">Contents</h2>
      <ol class="contents">{''.join(contents)}</ol>
      <div class="system-box"><h2>編集の仕組み</h2>
        <div class="flow"><span>候補<br/><strong>{issue.get('input_count', 0)}件</strong></span><b>→</b>
        <span>pick<br/><strong>{len(issue['items'])}件</strong></span><b>→</b>
        <span>紙面<br/><strong>深掘り{len(deep)}＋短信{len(short)}</strong></span><b>→</b>
        <span>履歴<br/><strong>理由と評価</strong></span></div></div>
    </section>"""


def appendix_html(issue, full_texts: dict, pdf: bool) -> str:
    blocks = []
    for item in issue["items"]:
        ft = full_texts.get(item["short_id"], {})
        text = ft.get("text", "")
        if text:
            paras = "\n".join(f"<p>{esc(p)}</p>" for p in re.split(r"\n\s*\n", text) if p.strip())
        else:
            paras = f'<p class="missing">全文を取得できませんでした（{esc(ft.get("status", "unknown"))}）。原典リンクから読んでください。</p>'
        blocks.append(f"""
        <article class="appendix-item" id="app-{esc(item['short_id'])}">
          <div class="kicker">Appendix / {esc(item['short_id'])}</div>
          <h3>{esc(item['title'])}</h3>
          <div class="meta">{esc(item['source'])} ・ <a href="{esc(item['url'])}">{esc(item['url'])}</a></div>
          <div class="app-link"><a href="{esc('#' + item['short_id'] if pdf else item['short_id'] + '.xhtml#' + item['short_id'])}">← エッセンスへ戻る</a></div>
          {paras}
        </article>""")
    return f"""
    <section class="appendix" id="appendix">
      <div class="kicker">Appendix / 付録</div>
      <h2>全文（fallback）</h2>
      <p class="lede">エッセンスで足りないときだけ、ここを開く。読まなくても借金にはならない。</p>
      {''.join(blocks)}
    </section>"""


def after_html(pdf: bool) -> str:
    lines = '<div class="line tall"></div>' * 3 if pdf else ""
    return f"""
    <section class="after" id="after-reading">
      <div class="kicker">After Reading / 読後</div>
      <h2>残すのは一行でよい</h2>
      <div class="prompt"><strong>残ったエッセンス</strong>{lines}</div>
      <div class="prompt"><strong>使える場面</strong>{lines}</div>
      <div class="prompt"><strong>試すこと一つ</strong>{lines}</div>
      <p>各記事の ◎ / ？ / → / × はQRの短縮URLから記録できます。端末上の号は期限切れにし、候補・理由・評価はアーカイブに残ります。</p>
    </section>"""


PDF_CSS = """
@page { size: 108mm 192mm; margin: 12mm 6mm 6mm 6mm;
  @bottom-left { content: "The Daily Essence"; font-family: "Noto Sans CJK JP", sans-serif; font-size: 7pt; color: #666; }
  @bottom-right { content: counter(page) " / " counter(pages); font-family: "Noto Sans CJK JP", sans-serif; font-size: 7pt; color: #666; } }
@page article { margin-right: 10mm; }
* { box-sizing: border-box; }
body { margin: 0; color: #17202a; font-family: "Noto Serif CJK JP", serif; font-size: 9.7pt; line-height: 1.48; }
a { color: #173f5f; }
.article { page: article; border-top: .6mm solid #173f5f; margin-top: 5mm; padding-top: 3mm; }
.article:first-of-type { border-top: none; margin-top: 0; }
.source-box, .why, .question, .action, .summary { break-inside: avoid; }
.after, .appendix { break-before: page; }
.notes { border-top: .6mm solid #173f5f; margin-top: 5mm; }
.appendix-item { break-before: page; font-size: 9pt; }
.masthead-rule { height: 2mm; background: linear-gradient(90deg,#173f5f 0 62%,#167a7a 62% 84%,#d98e2b 84% 100%); margin-bottom: 2mm; }
.edition-line { display: flex; justify-content: space-between; font-family: "Noto Sans CJK JP", sans-serif; font-size: 7.5pt; border-bottom: .35mm solid #173f5f; padding-bottom: 2mm; }
h1 { font-size: 22pt; line-height: 1.02; margin: 3mm 0 1mm; }
.subtitle { font-family: "Noto Sans CJK JP", sans-serif; font-weight: 700; letter-spacing: .42em; font-size: 9pt; margin-bottom: 1.8mm; }
.theme { font-size: 14pt; line-height: 1.38; font-weight: 700; color: #173f5f; border-top: .5mm solid #167a7a; border-bottom: .5mm solid #167a7a; padding: 2mm 0; }
.brief-box { border: .45mm solid #173f5f; background: #eef5f8; padding: 2mm 3mm; margin-top: 2mm; }
.brief-box h2, .contents-title, .system-box h2 { font-family: "Noto Sans CJK JP", sans-serif; font-size: 10pt; letter-spacing: .12em; text-transform: uppercase; margin: 0 0 2mm; }
.brief-box ul { margin: 0; padding-left: 5mm; }
.weather { display: flex; align-items: center; gap: 3mm; background: #e8f3f3; border-left: 1.6mm solid #167a7a; padding: 1.8mm 3mm; margin: 2mm 0; font-family: "Noto Sans CJK JP", sans-serif; }
.weather-place { font-size: 8pt; font-weight: 700; color: #173f5f; }
.weather-main { font-size: 11pt; font-weight: 700; }
.weather-temp { margin-left: auto; text-align: right; font-size: 8pt; }
.weather-temp span { display: block; }
.weather-temp .high { color: #b54434; font-weight: 700; }
.weather-temp .low { color: #276fbf; font-weight: 700; }
.contents { list-style: none; padding: 0; margin: 0; }
.contents li { border-top: .2mm solid #b9c8d2; padding: .7mm 0; line-height: 1.35; }
.contents span { display: inline-block; width: 9mm; font-family: "Noto Sans CJK JP", sans-serif; font-weight: 700; color: #167a7a; }
.contents em { display: block; margin-left: 9mm; font-family: "Noto Sans CJK JP", sans-serif; font-style: normal; font-size: 7.5pt; color: #66727d; }
.system-box { border: .45mm solid #173f5f; background: #f4f8fa; padding: 2mm 3mm; margin-top: 2mm; }
.flow { display: flex; align-items: center; gap: 2mm; font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; text-align: center; }
.flow span { flex: 1; line-height: 1.3; } .flow strong { font-size: 10pt; }
.kicker { font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: #167a7a; }
h2 { font-size: 16pt; line-height: 1.28; margin: 1.2mm 0; }
h3 { font-family: "Noto Sans CJK JP", sans-serif; font-size: 10.5pt; margin: 2.5mm 0 1mm; color: #173f5f; }
.meta { font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; color: #66727d; margin-bottom: 1.8mm; }
.why { background: #eef5f8; border-left: 1.4mm solid #173f5f; padding: 1.8mm 3mm; margin-top: 2mm; }
.summary { background: #f7f7f2; border-left: 1.4mm solid #66727d; padding: 1.8mm 3mm; }
.summary strong { font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; color: #445; }
.summary p, .why p, .question p, .action p { margin: .6mm 0 0; }
.question { background: #fdf3e3; border-left: 1.4mm solid #d98e2b; padding: 1.8mm 3mm; margin-top: 2mm; }
.question span { font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; font-weight: 700; color: #8a5a12; }
.action { background: #eaf4ec; border-left: 1.4mm solid #4a7a3a; padding: 1.8mm 3mm; }
.note { border-top: .35mm solid #173f5f; padding: 2mm 0; }
.source-box { display: flex; gap: 2.5mm; border: .3mm solid #b9c8d2; padding: 2mm; margin-top: 2.5mm; font-family: "Noto Sans CJK JP", sans-serif; }
.qr { width: 15mm; height: 15mm; }
.source-code { font-size: 8pt; font-weight: 700; color: #173f5f; }
.source-text a { font-size: 8.5pt; word-break: break-all; }
.source-note { font-size: 6.5pt; color: #66727d; word-break: break-all; }
.marks { font-size: 12pt; margin-top: 2.5mm; }
.marks a { display: inline-block; padding: 2mm 4mm; margin-right: 3mm; border: .3mm solid #b9c8d2; border-radius: 1.5mm; text-decoration: none; }
.qr-cell { text-align: center; }
.qr-label { font-size: 6.5pt; margin-top: 1mm; }
.app-link { font-size: 9pt; font-weight: bold; margin: 1mm 0; }
.edition-badge { display: flex; align-items: baseline; gap: 4mm; padding: 2mm 4mm; margin-bottom: 2mm; color: #ffffff; background: #173f5f; font-family: "Noto Sans CJK JP", sans-serif; }
.edition-badge.weekly { background: #8a3324; }
.badge-date { font-size: 22pt; font-weight: bold; line-height: 1; }
.badge-kind { font-size: 14pt; font-weight: bold; }
.writing { margin-top: 2.5mm; } .writing-label { font-family: "Noto Sans CJK JP", sans-serif; font-size: 8pt; color: #66727d; }
.line { border-bottom: .25mm solid #c8d4dc; height: 7mm; } .line.tall { height: 10mm; }
.lede { color: #444; } .missing { color: #8a4b2a; }
.prompt { margin: 2.5mm 0; } .big-question { font-size: 14pt; font-weight: 700; }
"""

EPUB_CSS = """
body { font-family: serif; line-height: 1.65; margin: 4%; }
h1 { font-size: 1.9em; } h2 { font-size: 1.45em; line-height: 1.35; }
.kicker { font-family: sans-serif; font-size: .75em; letter-spacing: .12em; text-transform: uppercase; }
.meta { font-family: sans-serif; font-size: .8em; color: #555; }
.why, .question, .action, .brief-box, .system-box { border-left: 3px solid #173f5f; padding: .4em .8em; margin: .8em 0; }
.question { border-color: #d98e2b; } .action { border-color: #4a7a3a; }
.contents { list-style: none; padding: 0; } .contents li { margin: .55em 0; }
.contents em { display: block; font-size: .8em; color: #555; }
.qr { width: 96px; height: 96px; }
.qr-cell { display: inline-block; text-align: center; margin-right: 8px; }
.qr-label { font-size: .7em; }
.summary { background: #f7f7f2; border-left: 3px solid #66727d; padding: .5em .8em; }
.marks { margin-top: .8em; font-size: 1.15em; }
.marks a { display: inline-block; padding: .55em .9em; margin-right: .7em; border: 1px solid #999; border-radius: .4em; text-decoration: none; }
.app-link { font-weight: bold; margin: .4em 0; }
.edition-badge { padding: .4em .6em; margin-bottom: .6em; color: #fff; background: #173f5f; }
.edition-badge.weekly { background: #8a3324; }
.badge-date { font-size: 2em; font-weight: bold; margin-right: .4em; }
.badge-kind { font-size: 1.3em; font-weight: bold; }
.source-note { font-size: .7em; color: #555; word-break: break-all; }
.weather { border-left: 3px solid #167a7a; padding: .4em .8em; }
.flow span { margin-right: .6em; }
"""


def make_cover(issue: dict, path: Path) -> None:
    img = Image.new("RGB", (800, 1200), "#f7f3ea")
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, 800, 26], fill="#173f5f")
    draw.rectangle([496, 0, 672, 26], fill="#167a7a")
    draw.rectangle([672, 0, 800, 26], fill="#d98e2b")
    def font(size, bold=False):
        candidates = [
            "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc" if bold else "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
        ]
        for c in candidates:
            if Path(c).exists():
                try:
                    return ImageFont.truetype(c, size, index=0)
                except Exception:  # noqa: BLE001
                    continue
        return ImageFont.load_default()
    draw.text((56, 90), "The Weekly" if issue["edition"] == "weekly" else "The Daily", font=font(92, True), fill="#17202a")
    draw.text((56, 190), "Essence", font=font(92, True), fill="#17202a")
    draw.text((58, 320), paper_subtitle(issue), font=font(40, True), fill="#167a7a")
    theme = issue["theme"]
    y = 430
    for i in range(0, len(theme), 14):
        draw.text((56, y), theme[i:i + 14], font=font(44, True), fill="#173f5f")
        y += 64
    draw.text((56, 1060), f"{issue['issue_date']}  {issue['edition']}  r{issue.get('revision',1)}", font=font(36), fill="#444444")
    img.save(path)


def build_pdf(issue, full_texts, out_dir: Path, qr_dir: Path) -> None:
    deep = [i for i in issue["items"] if i["section"] == "deep"]
    short = [i for i in issue["items"] if i["section"] != "deep"]
    body = [front_html(issue, pdf=True)]
    for item in deep:
        body.append(article_html(issue, item, f"qr/{item['short_id']}.png", pdf=True))
    if short:
        body.append('<section class="notes" id="short-notes"><div class="kicker">Short Notes / 短信</div>'
                    '<h2>見出しで足りるもの</h2>' +
                    "".join(short_html(issue, i, f"qr/{i['short_id']}.png", pdf=True) for i in short) + "</section>")
    body.append(after_html(pdf=True))
    body.append(appendix_html(issue, full_texts, pdf=True))
    doc = f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
      <title>{paper_name(issue)} {esc(issue['issue_date'])}</title><style>{PDF_CSS}</style></head>
      <body>{''.join(body)}</body></html>"""
    (out_dir / "move.html").write_text(doc, encoding="utf-8")
    HTML(string=doc, base_url=str(out_dir)).write_pdf(out_dir / "move.pdf")


def xhtml(title: str, body: str) -> str:
    return f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head><title>{esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>{body}</body></html>"""


def build_epub(issue, full_texts, out_dir: Path, filename: str) -> None:
    book_id = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, issue['base_url'] + issue['issue_date'] + issue['edition'] + str(issue.get('revision',1)))}"
    chapters: list[tuple[str, str, str]] = []  # file, title, body
    chapters.append(("front.xhtml", "表紙・目次", front_html(issue, pdf=False)))
    for item in issue["items"]:
        if item["section"] == "deep":
            body = article_html(issue, item, f"qr-{item['short_id']}.png", pdf=False)
        else:
            body = f'<section class="notes">{short_html(issue, item, f"qr-{item["short_id"]}.png")}</section>'
        chapters.append((f"{item['short_id']}.xhtml", item["title"], body))
    chapters.append(("after-reading.xhtml", "読後", after_html(pdf=False)))
    chapters.append(("appendix.xhtml", "付録：全文", appendix_html(issue, full_texts, pdf=False)))

    manifest = ['<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>',
                '<item id="style" href="style.css" media-type="text/css"/>',
                '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
    spine = []
    for n, (fname, _title, _body) in enumerate(chapters):
        manifest.append(f'<item id="ch{n}" href="{fname}" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="ch{n}"/>')
    for item in issue["items"]:
        manifest.append(f'<item id="qr-{item["short_id"]}" href="qr-{item["short_id"]}.png" media-type="image/png"/>')
        manifest.append(f'<item id="qr-{item["short_id"]}-respond" href="qr-{item["short_id"]}-respond.png" media-type="image/png"/>')

    nav_items = "\n".join(f'<li><a href="{fname}">{esc(title)}</a></li>' for fname, title, _ in chapters)
    nav = xhtml("目次", f'<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><h1>目次</h1><ol>{nav_items}</ol></nav>')
    opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">{book_id}</dc:identifier>
<dc:title>{paper_name(issue)} {esc(issue['issue_date'])} (r{issue.get('revision',1)})</dc:title>
<dc:language>ja</dc:language>
<dc:creator>The Daily Essence</dc:creator>
<meta property="dcterms:modified">{esc(issue['issue_date'])}T00:00:00Z</meta>
</metadata>
<manifest>{''.join(manifest)}</manifest>
<spine>{''.join(spine)}</spine>
</package>"""
    container = """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""
    with zipfile.ZipFile(out_dir / filename, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", container)
        z.writestr("OEBPS/content.opf", opf)
        z.writestr("OEBPS/nav.xhtml", nav)
        z.writestr("OEBPS/style.css", EPUB_CSS)
        z.write(out_dir / "cover.png", "OEBPS/cover.png")
        for fname, title, body in chapters:
            z.writestr(f"OEBPS/{fname}", xhtml(title, body))
        for item in issue["items"]:
            z.write(out_dir / "qr" / f"{item['short_id']}.png", f"OEBPS/qr-{item['short_id']}.png")
            z.write(out_dir / "qr" / f"{item['short_id']}-respond.png", f"OEBPS/qr-{item['short_id']}-respond.png")


def main() -> int:
    issue = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    qr_dir = out_dir / "qr"
    qr_dir.mkdir(exist_ok=True)
    full_texts = {}
    for item in issue["items"]:
        segno.make(short_url(issue, item), error="m").save(
            qr_dir / f"{item['short_id']}.png", scale=8, border=2, dark="#111111", light="#ffffff")
        segno.make(short_url(issue, item) + "/respond", error="m").save(
            qr_dir / f"{item['short_id']}-respond.png", scale=8, border=2, dark="#8a3324", light="#ffffff")
        full_texts[item["short_id"]] = extract_full_text(item["url"], item.get("full_text") or "")
        print(item["short_id"], full_texts[item["short_id"]]["status"],
              len(full_texts[item["short_id"]]["text"]))
    (out_dir / "full-texts.json").write_text(json.dumps(full_texts, ensure_ascii=False), encoding="utf-8")
    make_cover(issue, out_dir / "cover.png")
    build_pdf(issue, full_texts, out_dir, qr_dir)
    build_epub(issue, full_texts, out_dir, "x4.epub")
    build_epub(issue, full_texts, out_dir, "kindle.epub")
    print("rendered", issue["issue_date"], issue["edition"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
