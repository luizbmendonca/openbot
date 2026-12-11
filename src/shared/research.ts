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
  started: number;
  finished?: number;
  reservedTokens: number;
  usage: { inputTokens: number | null; outputTokens: number | null }[];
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
