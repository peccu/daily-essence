import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config, type Candidate, type IssueInput } from "./types.ts";

mkdirSync(config.dataDir, { recursive: true });
export const db = new Database(join(config.dataDir, "daily-essence.sqlite"), { create: true });
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS issues(
  id INTEGER PRIMARY KEY, issue_date TEXT NOT NULL, edition TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, theme TEXT NOT NULL,
  day_in_brief TEXT NOT NULL DEFAULT '[]', weather TEXT,
  input_count INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'api',
  status TEXT NOT NULL DEFAULT 'draft', created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(issue_date, edition, revision));
CREATE TABLE IF NOT EXISTS issue_items(
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, short_id TEXT NOT NULL, section TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, source TEXT NOT NULL,
  url TEXT NOT NULL, minutes INTEGER, why_selected TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '', essence TEXT NOT NULL DEFAULT '[]',
  watch_points TEXT NOT NULL DEFAULT '[]', action TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', full_text TEXT NOT NULL DEFAULT '',
  full_text_status TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE IF NOT EXISTS non_picks(
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  title TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
  reason_code TEXT NOT NULL, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifacts(
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(issue_id, kind));
CREATE TABLE IF NOT EXISTS deliveries(
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  channel TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '', delivered_at TEXT,
  UNIQUE(issue_id, channel));
CREATE TABLE IF NOT EXISTS feedback(
  id INTEGER PRIMARY KEY, short_id TEXT NOT NULL, mark TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS candidates(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL, excerpt TEXT NOT NULL DEFAULT '', published_at TEXT,
  score REAL NOT NULL DEFAULT 0, social_score REAL NOT NULL DEFAULT 0,
  origin TEXT NOT NULL, seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_issue_id INTEGER);
CREATE TABLE IF NOT EXISTS runs(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(title, source, essence, full_text, content='');
CREATE UNIQUE INDEX IF NOT EXISTS issue_items_issue_short ON issue_items(issue_id, short_id);
`);
{ // migration: summary column added 2027-01-02
  const cols = db.query("PRAGMA table_info(issue_items)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "summary"))
    db.exec("ALTER TABLE issue_items ADD COLUMN summary TEXT NOT NULL DEFAULT ''");
}

// Migration: early builds made short_id globally UNIQUE, which breaks
// re-publishing the same issue_date as a new revision. Rebuild without it.
{
  const row = db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='issue_items'")
    .get() as { sql: string } | null;
  if (row?.sql.includes("short_id TEXT NOT NULL UNIQUE")) {
    db.exec(`
      PRAGMA foreign_keys=OFF;
      ALTER TABLE issue_items RENAME TO issue_items_old;
      CREATE TABLE issue_items(
        id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, short_id TEXT NOT NULL, section TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, source TEXT NOT NULL,
        url TEXT NOT NULL, minutes INTEGER, why_selected TEXT NOT NULL DEFAULT '',
        question TEXT NOT NULL DEFAULT '', essence TEXT NOT NULL DEFAULT '[]',
        watch_points TEXT NOT NULL DEFAULT '[]', action TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '', full_text TEXT NOT NULL DEFAULT '',
        full_text_status TEXT NOT NULL DEFAULT 'pending');
      INSERT INTO issue_items SELECT * FROM issue_items_old;
      DROP TABLE issue_items_old;
      CREATE UNIQUE INDEX issue_items_issue_short ON issue_items(issue_id, short_id);
      PRAGMA foreign_keys=ON;
    `);
  }
}

export function shortIdFor(date: string, edition: string, index: number): string {
  const mmdd = date.slice(5).replace("-", "");
  return `DE-${mmdd}${edition === "weekly" ? "W" : ""}-${String(index + 1).padStart(2, "0")}`;
}

export function insertIssue(input: IssueInput): number {
  const prev = db.query("SELECT MAX(revision) AS r FROM issues WHERE issue_date=? AND edition=?")
    .get(input.issue_date, input.edition) as { r: number | null };
  const revision = (prev?.r ?? 0) + 1;
  const tx = db.transaction(() => {
    const row = db.query(
      "INSERT INTO issues(issue_date,edition,revision,theme,day_in_brief,weather,input_count,origin) VALUES(?,?,?,?,?,?,?,?) RETURNING id",
    ).get(input.issue_date, input.edition, revision, input.theme,
      JSON.stringify(input.day_in_brief ?? []),
      input.weather ? JSON.stringify(input.weather) : null,
      input.input_count ?? input.items.length, input.origin ?? "api") as { id: number };
    const issueId = row.id;
    const insItem = db.prepare(`INSERT INTO issue_items
      (issue_id,position,short_id,section,category,title,source,url,minutes,why_selected,question,essence,watch_points,action,note,summary,full_text,full_text_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    input.items.forEach((item, i) => {
      const essence = Array.isArray(item.essence) ? item.essence : item.essence ? [item.essence] : [];
      insItem.run(issueId, i, item.short_id ?? shortIdFor(input.issue_date, input.edition, i),
        item.section, item.category ?? "", item.title, item.source, item.url,
        item.minutes ?? null, item.why_selected ?? "", item.question ?? "",
        JSON.stringify(essence), JSON.stringify(item.watch_points ?? []),
        item.action ?? "", item.note ?? "", item.summary ?? "", item.full_text ?? "",
        item.full_text ? "provided" : "pending");
    });
    const insNon = db.prepare("INSERT INTO non_picks(issue_id,title,source,url,reason_code,reason) VALUES(?,?,?,?,?,?)");
    for (const n of input.non_picks ?? []) insNon.run(issueId, n.title, n.source ?? "", n.url ?? "", n.reason_code, n.reason);
    const channels = input.edition === "weekly" ? ["move", "opds", "kindle"] : ["move", "opds"];
    const insDel = db.prepare("INSERT INTO deliveries(issue_id,channel) VALUES(?,?)");
    for (const ch of channels) insDel.run(issueId, ch);
    return issueId;
  });
  return tx();
}

export interface IssueRow {
  id: number; issue_date: string; edition: string; revision: number; theme: string;
  day_in_brief: string; weather: string | null; input_count: number; status: string;
}
export interface ItemRow {
  id: number; issue_id: number; position: number; short_id: string; section: string;
  category: string; title: string; source: string; url: string; minutes: number | null;
  why_selected: string; question: string; essence: string; watch_points: string;
  action: string; note: string; full_text: string; full_text_status: string;
}

export const getIssue = (id: number) =>
  db.query("SELECT * FROM issues WHERE id=?").get(id) as IssueRow | null;
export const getItems = (issueId: number) =>
  db.query("SELECT * FROM issue_items WHERE issue_id=? ORDER BY position").all(issueId) as ItemRow[];
export const latestIssues = (limit = 30) =>
  db.query(`SELECT * FROM issues i WHERE status='published'
    AND revision = (SELECT MAX(revision) FROM issues WHERE issue_date=i.issue_date AND edition=i.edition AND status='published')
    ORDER BY issue_date DESC, edition LIMIT ?`).all(limit) as IssueRow[];
export const itemByShortId = (shortId: string) =>
  db.query("SELECT * FROM issue_items WHERE short_id=? ORDER BY issue_id DESC LIMIT 1").get(shortId) as ItemRow | null;

export function upsertCandidate(c: Candidate): void {
  db.query(`INSERT INTO candidates(title,url,source,excerpt,published_at,score,social_score,origin)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET
    title=excluded.title, excerpt=excluded.excerpt, score=MAX(candidates.score, excluded.score),
    social_score=MAX(candidates.social_score, excluded.social_score), seen_at=datetime('now')`)
    .run(c.title, c.url, c.source, c.excerpt ?? "", c.published_at ?? null, c.score ?? 0, c.social_score ?? 0, c.origin);
}

export function recentCandidates(days = 2, limit = 200): Candidate[] {
  return db.query(`SELECT * FROM candidates WHERE used_issue_id IS NULL
    AND seen_at >= datetime('now', ?) ORDER BY score DESC LIMIT ?`)
    .all(`-${days} days`, limit) as Candidate[];
}

export function recordRun(kind: string, status: string, detail = ""): void {
  db.query("INSERT INTO runs(kind,status,detail,finished_at) VALUES(?,?,?,datetime('now'))").run(kind, status, detail);
}
