export type ResearchMode = "off" | "auto" | "required";
export type Caller = "people" | "agents" | "both";
export interface ResearchRequest {
  botId: string;
  question: string;
  urls: string[];
  mode: ResearchMode;
  profileId?: string;
  retryOf?: string;
  tokenLimit: number;
  timeoutSeconds: number;
}
export interface ResearchSource {
  url: string;
  text: string;
}
export interface ResearchFinding {
  quote: string;
  url: string;
}
export interface ResearchRun extends ResearchRequest {
  id: string;
  route: "direct" | "ephemeral" | "profile";
  reason: string;
  status: "running" | "completed" | "partial" | "cancelled";
  summary: string;
  findings: ResearchFinding[];
  pending: string[];
  sources: ResearchSource[];
  /** Millisecond balance for this attempt, also when below one second on retry. */
  timeBudgetMs?: number;
  /** A retry cannot answer for pages omitted or revoked from the original question. */
  reducedPageScope?: boolean;
  elapsedMs?: number;
  started: number;
  finished?: number;
  reservedTokens: number;
  usage: { inputTokens: number | null; outputTokens: number | null }[];
}

export function researchResultSections(
  run: Pick<ResearchRun, "urls" | "findings" | "summary" | "pending">,
): { title: string; body: string }[] {
  const sections = [];
  if (run.urls.length) {
    const sources = [...new Set(run.urls)].map((url) => {
      const quotes = new Set(
        run.findings.filter((finding) => finding.url === url).map((f) => f.quote),
      );
      const passages = Array.from(quotes, (quote) => `“${quote}”`);
      return [url, ...(passages.length ? passages : ["No verified passage."])].join("\n");
    });
    sections.push({ title: "Source evidence", body: sources.join("\n\n") });
  }
  if (run.summary) sections.push({ title: "Model summary", body: run.summary });
  if (run.pending.length)
    sections.push({ title: "Pending", body: [...new Set(run.pending)].join("\n") });
  return sections;
}
export interface ResearchApi {
  list(botId: string): Promise<ResearchRun[]>;
  start(request: ResearchRequest): Promise<string>;
  cancel(botId: string, id: string): Promise<void>;
  revokePage(botId: string, id: string, url: string): Promise<void>;
  revoke(botId: string, id: string): Promise<void>;
  getCaller(botId: string): Promise<Caller>;
  setCaller(botId: string, caller: Caller): Promise<void>;
}
