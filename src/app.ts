import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { config, type IssueInput, type Mark } from "./types.ts";
import { db, insertIssue, latestIssues, getIssue, itemByShortId } from "./db.ts";
import { publishIssue, deliverIssue, cleanupMove, notifyFailure } from "./publish.ts";
import { ingestAll } from "./ingest.ts";
import { pollGithubIssues } from "./github-issues.ts";
import { buildDailyIssue, buildWeeklyIssue } from "./editor.ts";

const app = new Hono();
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function requireToken(c: { req: { header: (n: string) => string | undefined } }): boolean {
  if (!config.apiToken) return true;
  return c.req.header("authorization") === `Bearer ${config.apiToken}`;
}

app.get("/health", (c) => c.json({ ok: true, service: "daily-essence" }));

app.post("/api/issues", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const input = await c.req.json() as IssueInput;
  if (!input.issue_date || !input.edition || !input.items?.length)
    return c.json({ error: "issue_date, edition, items are required" }, 400);
  const id = insertIssue(input);
  publishIssue(id).catch((e) => console.error(e));
  return c.json({ id, status: "publishing" }, 202);
});

app.post("/api/issues/:id/retry", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const id = Number(c.req.param("id"));
  await publishIssue(id);
  return c.json({ id, status: "published" });
});

app.post("/api/ingest", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  return c.json(await ingestAll());
});

app.post("/api/publish-daily", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const id = insertIssue(await buildDailyIssue());
  await publishIssue(id);
  return c.json({ id });
});

app.post("/api/publish-weekly", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const id = insertIssue(buildWeeklyIssue());
  await publishIssue(id);
  return c.json({ id });
});

app.get("/opds", (c) => {
  const issues = latestIssues(30);
  const entries = issues.map((i) => `
  <entry>
    <title>${i.edition === "weekly" ? "The Weekly Essence" : "The Daily Essence"} ${esc(i.issue_date)} (r${i.revision})</title>
    <id>urn:daily-essence:${i.id}</id>
    <updated>${esc(i.issue_date)}T07:50:00+09:00</updated>
    <summary>${esc(i.theme)}</summary>
    <author><name>The Daily Essence</name></author>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip"
      href="${config.baseUrl}/opds/issues/${i.id}.epub"/>
  </entry>`).join("");
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:daily-essence:catalog</id>
  <title>The Daily Essence</title>
  <updated>${new Date().toISOString()}</updated>
  <link rel="self" href="${config.baseUrl}/opds" type="application/atom+xml;profile=opds-catalog"/>
  ${entries}
</feed>`, 200, { "content-type": "application/atom+xml;profile=opds-catalog" });
});

app.get("/opds/issues/:file", (c) => {
  const id = Number(c.req.param("file").replace(".epub", ""));
  const art = db.query("SELECT path FROM artifacts WHERE issue_id=? AND kind='x4_epub'").get(id) as { path: string } | null;
  if (!art) { console.error(`opds download: no artifact for issue ${id}`); return c.notFound(); }
  const issue = getIssue(id)!;
  const bytes = readFileSync(art.path);
  console.log(`opds download issue=${id} bytes=${bytes.length}`);
  return c.body(bytes, 200, {
    "content-type": "application/epub+zip",
    "content-length": String(bytes.length),
    "content-disposition": `attachment; filename="${issue.issue_date}-daily-essence-${issue.edition}-r${issue.revision}.epub"`,
  });
});

app.get("/r/:shortId", (c) => {
  const item = itemByShortId(c.req.param("shortId"));
  if (!item) return c.notFound();
  return c.redirect(item.url, 302);
});

app.get("/r/:shortId/mark/:mark", (c) => {
  const item = itemByShortId(c.req.param("shortId"));
  const mark = c.req.param("mark") as Mark;
  if (!item || !["essence", "question", "try", "not_for_me"].includes(mark)) return c.notFound();
  db.query("INSERT INTO feedback(short_id,mark) VALUES(?,?)").run(item.short_id, mark);
  const label = { essence: "◎ エッセンス", question: "？ 問い", try: "→ 試したい", not_for_me: "× 合わない" }[mark];
  return c.html(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <body style="font-family:sans-serif;padding:2rem"><h1>${label}</h1>
    <p>${esc(item.title)}</p><p>記録しました。</p>
    <p><a href="${esc(item.url)}">原文を開く</a></p></body>`);
});

const MARK_LABELS = { essence: "◎ エッセンス", question: "？ 問い", try: "→ 試したい", not_for_me: "× 合わない" } as const;

app.get("/r/:shortId/respond", (c) => {
  const item = itemByShortId(c.req.param("shortId"));
  if (!item) return c.notFound();
  const buttons = (Object.keys(MARK_LABELS) as Mark[]).map((m) =>
    `<button name="mark" value="${m}" style="display:block;width:100%;padding:1.1rem;margin:.6rem 0;font-size:1.3rem;border-radius:.8rem;border:1px solid #888;background:#fff">${MARK_LABELS[m]}</button>`).join("");
  return c.html(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <body style="font-family:sans-serif;padding:1.5rem;max-width:480px;margin:auto">
    <div style="color:#666">${esc(item.short_id)} ・ ${esc(item.source)}</div>
    <h2>${esc(item.title)}</h2>
    <form method="post">${buttons}
    <textarea name="memo" rows="3" placeholder="メモ（任意）" style="width:100%;font-size:1rem;padding:.6rem;box-sizing:border-box"></textarea>
    </form>
    <p><a href="${esc(item.url)}">原文を開く</a></p></body>`);
});

app.post("/r/:shortId/respond", async (c) => {
  const item = itemByShortId(c.req.param("shortId"));
  if (!item) return c.notFound();
  const form = await c.req.formData();
  const mark = String(form.get("mark") ?? "") as Mark;
  const memo = String(form.get("memo") ?? "").trim();
  if (!(mark in MARK_LABELS)) return c.text("invalid mark", 400);
  db.query("INSERT INTO feedback(short_id,mark,memo) VALUES(?,?,?)").run(item.short_id, mark, memo);
  return c.html(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <body style="font-family:sans-serif;padding:2rem;text-align:center">
    <h1>${MARK_LABELS[mark]}</h1><p>${esc(item.title)}</p>
    ${memo ? `<p>メモ: ${esc(memo)}</p>` : ""}<p>記録しました。閉じて大丈夫です。</p></body>`);
});

app.get("/api/search", (c) => {
  const q = c.req.query("q") ?? "";
  const rows = db.query(`SELECT short_id,title,source,url,substr(full_text,1,200) AS excerpt
    FROM issue_items WHERE title LIKE ? OR essence LIKE ? OR full_text LIKE ? LIMIT 50`)
    .all(`%${q}%`, `%${q}%`, `%${q}%`);
  return c.json(rows);
});

app.get("/", (c) => {
  const issues = latestIssues(30);
  const deliveries = db.query(`SELECT d.*, i.issue_date, i.edition FROM deliveries d
    JOIN issues i ON i.id=d.issue_id ORDER BY d.id DESC LIMIT 30`).all() as Record<string, unknown>[];
  return c.html(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>The Daily Essence</title>
  <body style="font-family:sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.6">
  <h1>The Daily Essence</h1>
  <p>OPDS: <code>${esc(config.baseUrl)}/opds</code></p>
  <h2>号</h2><ul>${issues.map((i) => `<li>${esc(i.issue_date)} ${esc(i.edition)} r${i.revision} — ${esc(i.theme)}
    (<a href="${config.baseUrl}/opds/issues/${i.id}.epub">EPUB</a>)</li>`).join("")}</ul>
  <h2>配信</h2><ul>${deliveries.map((d) => `<li>${esc(String(d.issue_date))} ${esc(String(d.channel))}:
    ${esc(String(d.status))}${d.last_error ? ` — ${esc(String(d.last_error))}` : ""}</li>`).join("")}</ul>
  </body>`);
});

// Scheduler (Asia/Tokyo wall clock, checked every minute)
const fired = new Set<string>();
function jstNow(): { date: string; hhmm: string; dow: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hour12: false, weekday: "short" }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`,
    hhmm: `${get("hour")}:${get("minute")}`, dow };
}

async function tick(): Promise<void> {
  const { date, hhmm, dow } = jstNow();
  const once = async (key: string, fn: () => Promise<void>) => {
    const k = `${date}:${key}`;
    if (fired.has(k)) return;
    fired.add(k);
    try { await fn(); } catch (e) { await notifyFailure(`${key} failed: ${e}`); }
  };
  if (Number(hhmm.slice(3)) % 10 === 0) {
    try { await pollGithubIssues(); }
    catch (e) { console.error("github poll failed:", e); }
  }
  if (hhmm === "06:50") await once("ingest", async () => { await ingestAll(); });
  if (hhmm === "10:00") await once("daily", async () => {
    const exists = db.query("SELECT id FROM issues WHERE issue_date=? AND edition='daily' AND status='published'")
      .get(date);
    if (!exists) await publishIssue(insertIssue(await buildDailyIssue(date)));
  });
  if (dow === 6 && hhmm === "07:00") await once("weekly", async () => {
    const exists = db.query("SELECT id FROM issues WHERE issue_date=? AND edition='weekly' AND status='published'")
      .get(date);
    if (!exists) await publishIssue(insertIssue(buildWeeklyIssue(date)));
  });
  if (hhmm === "08:30") await once("retry", async () => {
    const failed = db.query("SELECT DISTINCT issue_id FROM deliveries WHERE status='failed' AND attempts<3")
      .all() as { issue_id: number }[];
    for (const f of failed) await deliverIssue(f.issue_id);
  });
  if (hhmm === "03:00") await once("cleanup", async () => { await cleanupMove(7); });
}

if (import.meta.main) {
  setInterval(() => { tick().catch(console.error); }, 60000);
  console.log(`daily-essence listening on :${config.port} base=${config.baseUrl}`);
  Bun.serve({ port: config.port, fetch: app.fetch });
}
