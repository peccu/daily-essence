import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { config } from "./types.ts";
import { db, getIssue, getItems, recordRun } from "./db.ts";

export async function notifyFailure(message: string): Promise<void> {
  console.error("[daily-essence]", message);
  if (!config.pocketAlertToken) return;
  try {
    await fetch("https://api.pocketalert.app/v1/messages", {
      method: "POST", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json", Token: config.pocketAlertToken },
      body: JSON.stringify({ title: "Daily Essence", message }),
    });
  } catch (e) { console.error("pocketalert failed", e); }
}

function issueDir(issueId: number): string {
  const issue = getIssue(issueId)!;
  const dir = join(config.dataDir, "issues", `${issue.issue_date}-${issue.edition}-r${issue.revision}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export async function renderIssue(issueId: number): Promise<void> {
  const issue = getIssue(issueId);
  if (!issue) throw new Error(`issue ${issueId} not found`);
  const items = getItems(issueId);
  const dir = issueDir(issueId);
  const payload = {
    issue_date: issue.issue_date, edition: issue.edition, revision: issue.revision,
    theme: issue.theme, day_in_brief: JSON.parse(issue.day_in_brief),
    weather: issue.weather ? JSON.parse(issue.weather) : null,
    input_count: issue.input_count, base_url: config.baseUrl,
    items: items.map((i) => ({ ...i, essence: JSON.parse(i.essence), watch_points: JSON.parse(i.watch_points) })),
  };
  const inputPath = join(dir, "issue.json");
  writeFileSync(inputPath, JSON.stringify(payload, null, 2));
  const proc = Bun.spawn(["python3", resolve("renderer/render.py"), inputPath, dir],
    { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`renderer failed: ${err.slice(-2000)}`);
  console.log(out.trim());
  const fullTexts = JSON.parse(readFileSync(join(dir, "full-texts.json"), "utf8")) as
    Record<string, { status: string; text: string }>;
  const upd = db.prepare("UPDATE issue_items SET full_text=?, full_text_status=? WHERE short_id=?");
  for (const [shortId, ft] of Object.entries(fullTexts)) upd.run(ft.text, ft.status, shortId);
  const files: Record<string, string> = {
    move_pdf: join(dir, "move.pdf"), x4_epub: join(dir, "x4.epub"), kindle_epub: join(dir, "kindle.epub"),
  };
  const ins = db.prepare(`INSERT INTO artifacts(issue_id,kind,path,sha256,bytes) VALUES(?,?,?,?,?)
    ON CONFLICT(issue_id,kind) DO UPDATE SET path=excluded.path, sha256=excluded.sha256, bytes=excluded.bytes`);
  for (const [kind, path] of Object.entries(files)) {
    const bytes = readFileSync(path);
    ins.run(issueId, kind, path, createHash("sha256").update(bytes).digest("hex"), statSync(path).size);
  }
  db.query("UPDATE issues SET status='published' WHERE id=?").run(issueId);
  writeArchiveMarkdown(issueId, dir);
}

function writeArchiveMarkdown(issueId: number, dir: string): void {
  const issue = getIssue(issueId)!;
  const items = getItems(issueId);
  const lines = [`# The Daily Essence ${issue.issue_date} (${issue.edition})`, "", issue.theme, ""];
  for (const i of items) {
    lines.push(`## ${i.title}`, "", `- Source: ${i.source}`, `- URL: ${i.url}`, `- Short ID: ${i.short_id}`, "");
    if (i.why_selected) lines.push(`なぜ選んだか: ${i.why_selected}`, "");
    for (const p of JSON.parse(i.essence) as string[]) lines.push(p, "");
    if (i.note) lines.push(i.note, "");
  }
  writeFileSync(join(dir, "archive.md"), lines.join("\n"));
}

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd[0]} failed: ${err.slice(-1000)}`);
}

async function deliverMove(issueId: number): Promise<void> {
  if (!config.rmapiEnabled) return;
  const issue = getIssue(issueId)!;
  const art = db.query("SELECT path FROM artifacts WHERE issue_id=? AND kind='move_pdf'").get(issueId) as { path: string };
  try { await run([config.rmapiBin, "mkdir", config.rmapiFolder]); } catch { /* exists */ }
<<<<<<< HEAD
  const named = join(issueDir(issueId), `${issue.issue_date}-daily-essence-${issue.edition}.pdf`);
=======
  const named = join(issueDir(issueId), `${issue.issue_date}-daily-essence-${issue.edition}-r${issue.revision}.pdf`);
>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
  writeFileSync(named, readFileSync(art.path));
  await run([config.rmapiBin, "put", named, config.rmapiFolder]);
}

<<<<<<< HEAD
=======
export async function sendTestMail(to?: string): Promise<string> {
  if (!config.smtpHost) throw new Error("SMTP_HOST not configured");
  const dest = to ?? config.kindleEmail;
  if (!dest) throw new Error("no recipient: pass an address or set KINDLE_EMAIL");
  const transport = nodemailer.createTransport({
    host: config.smtpHost, port: config.smtpPort, secure: config.smtpPort === 465,
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
  });
  await transport.verify();
  const art = db.query("SELECT path FROM artifacts WHERE kind='kindle_epub' ORDER BY id DESC LIMIT 1").get() as { path: string } | null;
  const info = await transport.sendMail({
    from: config.smtpFrom, to: dest,
    subject: "The Daily Essence test mail",
    text: "SMTP test from Daily Essence. If this reached the Kindle, Send to Kindle is working.",
    attachments: art ? [{ filename: "daily-essence-test.epub", path: art.path }] : [],
  });
  return `${dest} messageId=${info.messageId} attachment=${art ? "epub" : "none"}`;
}

>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
async function deliverKindle(issueId: number): Promise<void> {
  const issue = getIssue(issueId)!;
  if (issue.edition !== "weekly") return;
  if (!config.kindleEmail || !config.smtpHost) throw new Error("KINDLE_EMAIL/SMTP_HOST not configured");
  const art = db.query("SELECT path FROM artifacts WHERE issue_id=? AND kind='kindle_epub'").get(issueId) as { path: string };
  const transport = nodemailer.createTransport({
    host: config.smtpHost, port: config.smtpPort, secure: config.smtpPort === 465,
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
  });
  await transport.sendMail({
    from: config.smtpFrom, to: config.kindleEmail,
    subject: `The Daily Essence Weekly ${issue.issue_date}`,
    text: "Weekly edition attached.",
<<<<<<< HEAD
    attachments: [{ filename: `${issue.issue_date}-daily-essence-weekly.epub`, path: art.path }],
=======
    attachments: [{ filename: `${issue.issue_date}-daily-essence-weekly-r${issue.revision}.epub`, path: art.path }],
>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
  });
}

export async function deliverIssue(issueId: number): Promise<void> {
  const rows = db.query("SELECT channel,status FROM deliveries WHERE issue_id=?").all(issueId) as
    { channel: string; status: string }[];
  for (const row of rows) {
    if (row.status === "delivered") continue;
    try {
      if (row.channel === "move") await deliverMove(issueId);
      else if (row.channel === "kindle") await deliverKindle(issueId);
      else if (row.channel === "opds") { /* published by serving the feed */ }
      db.query(`UPDATE deliveries SET status='delivered', attempts=attempts+1,
        delivered_at=datetime('now'), last_error='' WHERE issue_id=? AND channel=?`).run(issueId, row.channel);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      db.query(`UPDATE deliveries SET status='failed', attempts=attempts+1, last_error=?
        WHERE issue_id=? AND channel=?`).run(msg, issueId, row.channel);
      await notifyFailure(`配信失敗 issue=${issueId} channel=${row.channel}: ${msg.slice(0, 300)}`);
    }
  }
}

export async function publishIssue(issueId: number): Promise<void> {
  try {
    await renderIssue(issueId);
    await deliverIssue(issueId);
    recordRun("publish", "ok", `issue=${issueId}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    recordRun("publish", "failed", `issue=${issueId} ${msg}`);
    await notifyFailure(`発行失敗 issue=${issueId}: ${msg.slice(0, 300)}`);
    throw e;
  }
}

export async function cleanupMove(keepDays = 7): Promise<void> {
  if (!config.rmapiEnabled) return;
  const proc = Bun.spawn([config.rmapiBin, "ls", config.rmapiFolder], { stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return;
  const cutoff = new Date(Date.now() - keepDays * 86400000).toISOString().slice(0, 10);
  for (const line of out.split("\n")) {
    const m = line.match(/(\d{4}-\d{2}-\d{2})-daily-essence-(daily|weekly)/);
    if (m && m[1] < cutoff) {
      try { await run([config.rmapiBin, "rm", `${config.rmapiFolder}/${line.trim().split(/\s+/).pop()}`]); }
      catch (e) { console.error("cleanup", e); }
    }
  }
}
