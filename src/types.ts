export type Edition = "daily" | "weekly";
export type Section = "deep" | "short";
export type Mark = "essence" | "question" | "try" | "not_for_me";

export interface Weather {
  place: string;
  summary: string;
  high_c: number;
  low_c: number;
  pop_percent?: number;
}

export interface IssueItemInput {
  short_id?: string;
  section: Section;
  category?: string;
  title: string;
  source: string;
  url: string;
  minutes?: number;
  summary?: string;
  why_selected?: string;
  question?: string;
  essence?: string | string[];
  watch_points?: string[];
  action?: string;
  note?: string;
  full_text?: string;
}

export interface NonPickInput {
  title: string;
  source?: string;
  url?: string;
  reason_code: string;
  reason: string;
}

export interface IssueInput {
  issue_date: string;
  edition: Edition;
  theme: string;
  day_in_brief?: string[];
  weather?: Weather | null;
  input_count?: number;
  items: IssueItemInput[];
  non_picks?: NonPickInput[];
  origin?: string;
}

export interface Candidate {
  id?: number;
  title: string;
  url: string;
  source: string;
  excerpt?: string;
  published_at?: string;
  score?: number;
  social_score?: number;
  origin: string;
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  dataDir: process.env.DATA_DIR ?? "./data",
  baseUrl: (process.env.BASE_URL ?? "http://localhost:8787").replace(/\/$/, ""),
  apiToken: process.env.API_TOKEN ?? "",
  timezone: process.env.TZ ?? "Asia/Tokyo",
  rmapiBin: process.env.RMAPI_BIN ?? "rmapi",
  rmapiFolder: process.env.RMAPI_FOLDER ?? "/DailyEssence",
  rmapiEnabled: process.env.RMAPI_ENABLED !== "0",
  kindleEmail: process.env.KINDLE_EMAIL ?? "",
  smtpHost: process.env.SMTP_HOST ?? "",
  smtpPort: Number(process.env.SMTP_PORT ?? 587),
  smtpUser: process.env.SMTP_USER ?? "",
  smtpPass: process.env.SMTP_PASS ?? "",
  smtpFrom: process.env.SMTP_FROM ?? process.env.SMTP_USER ?? "",
  pocketAlertToken: process.env.POCKETALERT_TOKEN ?? "",
  llmProvider: process.env.LLM_PROVIDER ?? "",
  llmApiKey: process.env.LLM_API_KEY ?? "",
  llmModel: process.env.LLM_MODEL ?? "",
  githubIssuesRepo: process.env.GITHUB_ISSUES_REPO ?? "peccu/daily-essence",
  githubToken: process.env.GITHUB_TOKEN ?? "",
  githubApiBase: (process.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/$/, ""),
  feedsFile: process.env.FEEDS_FILE ?? "./config/feeds.json",
  interests: (process.env.INTERESTS ?? "agent,agents,llm,typescript,hono,postgres,sqlite,e-ink,remarkable,xteink,self-host,homelab,emacs,3d printing,scrum,review,ci,e2e,mcp,open source,software architecture,systems thinking")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
};
