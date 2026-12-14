export const connectorServices = ["slack", "discord", "telegram", "whatsapp", "gmail"] as const;
export type ConnectorService = (typeof connectorServices)[number];
export interface OperatorConnection {
  id: string;
  service: ConnectorService;
  account: string;
  target: string;
  connected: boolean;
}
export interface ConnectInput {
  service: ConnectorService;
  target: string;
  token: string;
  phoneId?: string;
}
export interface SkillVersion {
  id: string;
  version: number;
  name: string;
  instructions: string;
}
export interface OperatorToolsApi {
  connections(): Promise<OperatorConnection[]>;
  connect(input: ConnectInput): Promise<OperatorConnection>;
  disconnect(id: string): Promise<void>;
  skills(botId: string): Promise<{ versions: SkillVersion[]; activeId: string | null }>;
  install(botId: string, name: string, instructions: string): Promise<void>;
  activate(botId: string, id: string | null): Promise<void>;
}
