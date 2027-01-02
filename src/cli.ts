import { readFileSync } from "node:fs";
import { db, insertIssue } from "./db.ts";
import { publishIssue, sendTestMail } from "./publish.ts";
import { ingestAll } from "./ingest.ts";
import { pollGithubIssues } from "./github-issues.ts";
import { buildDailyIssue, buildWeeklyIssue } from "./editor.ts";
import type { IssueInput } from "./types.ts";

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case "ingest":
    console.log(await ingestAll());
    break;
  case "publish-file": {
    const input = JSON.parse(readFileSync(arg, "utf8")) as IssueInput;
    const id = insertIssue(input);
    await publishIssue(id);
    console.log(`published issue ${id}`);
    break;
  }
  case "publish-daily": {
    const id = insertIssue(await buildDailyIssue(arg));
    await publishIssue(id);
    console.log(`published daily issue ${id}`);
    break;
  }
  case "publish-weekly": {
    const id = insertIssue(buildWeeklyIssue(arg));
    await publishIssue(id);
    console.log(`published weekly issue ${id}`);
    break;
  }
  case "poll-github":
    console.log(await pollGithubIssues());
    break;
  case "test-mail":
    console.log("sent:", await sendTestMail(arg));
    break;
  case "rerun": {
    // rerun <YYYY-MM-DD> [daily|weekly] : re-render + re-deliver latest revision, overwriting on Move
    const edition = process.argv[4] ?? "daily";
    const row = db.query(`SELECT id FROM issues WHERE issue_date=? AND edition=?
      ORDER BY revision DESC LIMIT 1`).get(arg, edition) as { id: number } | null;
    if (!row) { console.error(`no ${edition} issue for ${arg}`); process.exit(1); }
    db.query("UPDATE deliveries SET status='pending' WHERE issue_id=?").run(row.id);
    await publishIssue(row.id);
    console.log(`reran ${arg} ${edition} issue ${row.id}`);
    break;
  }
  case "republish":
    await publishIssue(Number(arg));
    console.log(`republished issue ${arg}`);
    break;
  default:
    console.log("usage: cli.ts ingest | publish-file <issue.json> | publish-daily [date] | publish-weekly [date] | test-mail [address] | poll-github | rerun <date> [daily|weekly] | republish <id>");
    process.exit(1);
}
