import { readFileSync, existsSync } from "node:fs";
import { config, type Candidate } from "./types.ts";
import { upsertCandidate, recordRun } from "./db.ts";

const strip = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
const tag = (block: string, name: string) => {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? strip(m[1]) : "";
};

export function scoreCandidate(title: string, excerpt: string, social = 0): number {
  const text = `${title} ${excerpt}`.toLowerCase();
  let score = Math.min(social / 50, 3);
  for (const kw of config.interests) if (text.includes(kw)) score += kw.length > 6 ? 2 : 1.2;
  if (/advertis|sponsored|sale|discount|% off/i.test(text)) score -= 5;
  return Math.round(score * 100) / 100;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": "DailyEssence/1.0 (personal)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

export async function ingestRss(): Promise<number> {
  if (!existsSync(config.feedsFile)) return 0;
  const feeds = JSON.parse(readFileSync(config.feedsFile, "utf8")) as { name: string; url: string }[];
  let count = 0;
  for (const feed of feeds) {
    try {
      const xml = await fetchText(feed.url);
      const blocks = xml.match(/<item[\s\S]*?<\/item>|<entry[\s\S]*?<\/entry>/gi) ?? [];
      for (const block of blocks.slice(0, 40)) {
        const linkTag = block.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? tag(block, "link");
        const title = tag(block, "title");
        if (!title || !linkTag) continue;
        const excerpt = (tag(block, "description") || tag(block, "summary") || tag(block, "content")).slice(0, 600);
        upsertCandidate({ title, url: linkTag, source: feed.name, excerpt, origin: "rss",
          published_at: tag(block, "pubDate") || tag(block, "published") || tag(block, "updated"),
          score: scoreCandidate(title, excerpt) });
        count++;
      }
    } catch (e) { console.error("rss", feed.name, e); }
  }
  return count;
}

export async function ingestHn(): Promise<number> {
  const res = await fetch("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50",
    { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HN HTTP ${res.status}`);
  const data = await res.json() as { hits: { title: string; url?: string; objectID: string; points?: number; created_at?: string }[] };
  let count = 0;
  for (const hit of data.hits) {
    const url = hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`;
    upsertCandidate({ title: hit.title, url, source: "Hacker News", origin: "hn",
      published_at: hit.created_at, social_score: hit.points ?? 0,
      score: scoreCandidate(hit.title, "", hit.points ?? 0) });
    count++;
  }
  return count;
}

export async function ingestLobsters(): Promise<number> {
  const res = await fetch("https://lobste.rs/hottest.json", { signal: AbortSignal.timeout(20000),
    headers: { "user-agent": "DailyEssence/1.0 (personal)" } });
  if (!res.ok) throw new Error(`Lobsters HTTP ${res.status}`);
  const data = await res.json() as { title: string; url: string; score?: number; created_at?: string; description_plain?: string }[];
  let count = 0;
  for (const item of data) {
    if (!item.url) continue;
    const excerpt = (item.description_plain ?? "").slice(0, 600);
    upsertCandidate({ title: item.title, url: item.url, source: "Lobsters", excerpt, origin: "lobsters",
      published_at: item.created_at, social_score: item.score ?? 0,
      score: scoreCandidate(item.title, excerpt, item.score ?? 0) });
    count++;
  }
  return count;
}

export async function ingestAll(): Promise<Record<string, number>> {
  const results: Record<string, number> = {};
  for (const [name, fn] of [["rss", ingestRss], ["hn", ingestHn], ["lobsters", ingestLobsters]] as const) {
    try { results[name] = await fn(); }
    catch (e) { results[name] = 0; console.error("ingest", name, e); }
  }
  recordRun("ingest", "ok", JSON.stringify(results));
  return results;
}
