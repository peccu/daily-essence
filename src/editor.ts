import { config, type Candidate, type IssueInput } from "./types.ts";
import { db, recentCandidates } from "./db.ts";

const todayJst = () => new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone }).format(new Date());

function dedupe(candidates: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return candidates.filter((c) => {
    const key = c.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 80);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function llmEdit(candidates: Candidate[], date: string): Promise<IssueInput | null> {
  if (!config.llmProvider || !config.llmApiKey) return null;
  const prompt = `You are the editor of a personal e-ink newspaper for a software engineer in Osaka.
Interests: ${config.interests.join(", ")}.
From the candidates, pick 4 deep items and 3 short notes. Write in Japanese.
Return ONLY JSON matching: {"theme":string,"day_in_brief":string[5],
"items":[{"section":"deep"|"short","category":string,"title":string,"source":string,"url":string,
"summary":string,"why_selected":string,"question":string,"essence":string[],"watch_points":string[],"action":string,"note":string}],
"non_picks":[{"title":string,"source":string,"url":string,"reason_code":string,"reason":string}]}
Summary is 2-3 sentences of what the article says. Essence is 2-3 short paragraphs for deep items. Do not invent URLs; copy them exactly.
Candidates:\n${JSON.stringify(candidates.slice(0, 60).map((c) => ({ title: c.title, url: c.url, source: c.source, excerpt: c.excerpt, score: c.score })))}`;
  let text = "";
  if (config.llmProvider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: AbortSignal.timeout(120000),
      headers: { "x-api-key": config.llmApiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: config.llmModel || "claude-sonnet-4-5", max_tokens: 8000,
        messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    const data = await res.json() as { content: { text?: string }[] };
    text = data.content.map((c) => c.text ?? "").join("");
  } else {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(120000),
      headers: { authorization: `Bearer ${config.llmApiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: config.llmModel || "gpt-4.1-mini",
        response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    const data = await res.json() as { choices: { message: { content: string } }[] };
    text = data.choices[0].message.content;
  }
  const parsed = JSON.parse(text.replace(/^```json\s*|\s*```$/g, ""));
  return { issue_date: date, edition: "daily", input_count: candidates.length,
    origin: `llm:${config.llmProvider}`, weather: null, ...parsed };
}

export async function buildDailyIssue(date = todayJst()): Promise<IssueInput> {
  const candidates = dedupe(recentCandidates(2, 200)).filter((c) => (c.score ?? 0) > 0);
  if (candidates.length === 0) throw new Error("no candidates; run ingest first");
  try {
    const edited = await llmEdit(candidates, date);
    if (edited?.items?.length) return edited;
  } catch (e) { console.error("llm edit failed, falling back", e); }
  const deep = candidates.slice(0, 4);
  const short = candidates.slice(4, 7);
  return {
    issue_date: date, edition: "daily", origin: "fallback-editor",
    theme: "今日の候補から、仕組みと所有の視点で読む",
    input_count: candidates.length, weather: null,
    day_in_brief: deep.map((c) => `${c.title}（${c.source}）`),
    items: [
      ...deep.map((c) => ({ section: "deep" as const, title: c.title, source: c.source, url: c.url,
        summary: c.excerpt || "", why_selected: `関心キーワードと社会的評価から選定（score ${c.score ?? 0}）。`,
        question: "自分の仕事や道具に引きつけると、何が変わるか？",
        essence: [c.excerpt || "エッセンスは未生成です。付録の全文、または原典リンクから読んでください。"],
        watch_points: ["主張の根拠は一次情報か", "自分の環境でも成り立つか"],
        action: "使える場面を一行メモする。" })),
      ...short.map((c) => ({ section: "short" as const, title: c.title, source: c.source, url: c.url,
        note: c.excerpt || "見出しのみ。気になれば原典へ。" })),
    ],
    non_picks: candidates.slice(7, 27).map((c) => ({ title: c.title, source: c.source, url: c.url,
      reason_code: "over_cap", reason: "上限7件で次点" })),
  };
}

export function buildWeeklyIssue(date = todayJst()): IssueInput {
  const rows = db.query(`SELECT i.* FROM issue_items i JOIN issues s ON s.id=i.issue_id
    WHERE s.edition='daily' AND s.issue_date >= date(?, '-7 days') AND i.section='deep'
    ORDER BY s.issue_date, i.position`).all(date) as Record<string, unknown>[];
  if (rows.length === 0) throw new Error("no daily deep items in the last 7 days");
  const marks = db.query(`SELECT short_id, mark, COUNT(*) AS n FROM feedback
    WHERE created_at >= datetime('now','-7 days') GROUP BY short_id, mark`).all() as { short_id: string; mark: string; n: number }[];
  const markScore = new Map<string, number>();
  const weight: Record<string, number> = { essence: 3, try: 2, question: 1, not_for_me: -3 };
  for (const m of marks) markScore.set(m.short_id, (markScore.get(m.short_id) ?? 0) + (weight[m.mark] ?? 0) * m.n);
  const ranked = [...rows].sort((a, b) =>
    (markScore.get(String(b.short_id)) ?? 0) - (markScore.get(String(a.short_id)) ?? 0)).slice(0, 8);
  return {
    issue_date: date, edition: "weekly", origin: "weekly-compile", weather: null,
    theme: "今週の深掘りを、評価の順に読み直す",
    input_count: rows.length,
    day_in_brief: ranked.slice(0, 5).map((r) => String(r.title)),
    items: ranked.map((r, i) => ({
      section: i < 5 ? "deep" as const : "short" as const,
      category: String(r.category ?? ""), title: String(r.title), source: String(r.source),
      url: String(r.url), minutes: (r.minutes as number) ?? undefined,
      summary: String(r.summary ?? ""), why_selected: String(r.why_selected ?? ""), question: String(r.question ?? ""),
      essence: JSON.parse(String(r.essence ?? "[]")), watch_points: JSON.parse(String(r.watch_points ?? "[]")),
      action: String(r.action ?? ""), note: String(r.note ?? ""),
      full_text: String(r.full_text ?? "") || undefined,
    })),
    non_picks: [],
  };
}
