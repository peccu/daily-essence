import { test, expect } from "bun:test";
import { scoreCandidate } from "../src/ingest.ts";
import { shortIdFor } from "../src/db.ts";

test("interest keywords raise score", () => {
  expect(scoreCandidate("Hono and Postgres for agents", "")).toBeGreaterThan(0);
  expect(scoreCandidate("Celebrity gossip", "")).toBeLessThanOrEqual(0);
});
test("short ids", () => {
  expect(shortIdFor("2027-01-01", "daily", 0)).toBe("DE-0101-01");
  expect(shortIdFor("2027-01-02", "weekly", 0)).toBe("DE-0102W-01");
});
