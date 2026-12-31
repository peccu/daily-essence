import { db, insertIssue } from "./db.ts";
import { publishIssue } from "./publish.ts";
import { config, type IssueInput } from "./types.ts";

db.exec(`CREATE TABLE IF NOT EXISTS github_ingested(
  path TEXT PRIMARY KEY, sha TEXT NOT NULL, issue_id INTEGER,
  ingested_at TEXT NOT NULL DEFAULT (datetime('now')))`);

/** Poll <repo>/issues/*.json on GitHub and publish any new/changed issue.
 *  This is the transport for Muse's daily digest: Muse commits
 *  issues/YYYY-MM-DD.json, the ZimaBoard picks it up within 10 minutes.
 *  No inbound exposure of the home server is needed. */
export async function pollGithubIssues(): Promise<string[]> {
  if (!config.githubIssuesRepo) return [];
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json", "User-Agent": "daily-essence",
  };
  if (config.githubToken) headers.Authorization = `Bearer ${config.githubToken}`;
  const listRes = await fetch(
    `${config.githubApiBase}/repos/${config.githubIssuesRepo}/contents/issues`, { headers });
  if (listRes.status === 404) return [];
  if (!listRes.ok) throw new Error(`github list ${listRes.status}`);
  const entries = (await listRes.json()) as { name: string; path: string; sha: string; download_url: string }[];
  const done: string[] = [];
  for (const e of entries.filter((x) => x.name.endsWith(".json"))) {
    const seen = db.query("SELECT sha FROM github_ingested WHERE path=?").get(e.path) as { sha: string } | null;
    if (seen?.sha === e.sha) continue;
    const res = await fetch(e.download_url, { headers });
    if (!res.ok) throw new Error(`github fetch ${e.path} ${res.status}`);
    const input = (await res.json()) as IssueInput;
    const id = insertIssue({ ...input, origin: input.origin ?? "claude-digest" });
    db.query("INSERT OR REPLACE INTO github_ingested(path,sha,issue_id) VALUES(?,?,?)")
      .run(e.path, e.sha, id);
    await publishIssue(id);
    done.push(`${e.path} -> issue ${id}`);
    console.log(`github issue ingested: ${e.path} -> issue ${id}`);
  }
  return done;
}
