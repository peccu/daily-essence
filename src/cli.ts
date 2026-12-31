import { readFileSync } from "node:fs";
import { insertIssue } from "./db.ts";
<<<<<<< HEAD
import { publishIssue } from "./publish.ts";
=======
import { publishIssue, sendTestMail } from "./publish.ts";
>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
import { ingestAll } from "./ingest.ts";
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
<<<<<<< HEAD
=======
  case "test-mail":
    console.log("sent:", await sendTestMail(arg));
    break;
>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
  case "republish":
    await publishIssue(Number(arg));
    console.log(`republished issue ${arg}`);
    break;
  default:
<<<<<<< HEAD
    console.log("usage: cli.ts ingest | publish-file <issue.json> | publish-daily [date] | publish-weekly [date] | republish <id>");
=======
    console.log("usage: cli.ts ingest | publish-file <issue.json> | publish-daily [date] | publish-weekly [date] | test-mail [address] | republish <id>");
>>>>>>> c98220f (fix opds/revision titles, add test-mail command)
    process.exit(1);
}
