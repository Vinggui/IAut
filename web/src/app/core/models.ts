export type Role = 'admin' | 'user' | 'guest';
export type Level = 'read' | 'control';

export interface User {
  id: string;
  name: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  primary?: boolean;
}

export type Grant =
  | { scope: 'zone'; scopeId: string; level: Level }
  | { scope: 'device'; scopeId: string; level: Level }
  | { scope: 'service'; scopeId: string; level: Level }
  | { scope: 'device_override'; scopeId: string; level: Level | 'deny' };

export interface Zone {
  id: string;
  name: string;
}

export interface DriverInfo {
  id: string;
  state: string;
  restarts: number;
  lastError?: string;
  name?: string;
  version?: string;
  publisher?: string;
  configurationMode?: 'form' | 'webpage';
}

export interface LoginResponse {
  token: string;
  user: User;
  key?: string;
  device?: PairedDevice;
}

export interface DeviceIO {
  id: string;
  name?: string;
  type: 'text' | 'int' | 'double' | 'button' | 'toggle' | 'slider' | 'color' | 'image' | 'stream' | string;
  value?: string;
  /** For sliders: [min, max] (and optionally step). */
  ranges?: string[];
  writable: boolean;
  aiSecurityLevel?: 1 | 2 | 3;
  aiSuggestedLevel?: 1 | 2 | 3;
  aiOverrideLevel?: 1 | 2 | 3;
}

export interface Device {
  key: string;
  driverId: string;
  id: string;
  name: string;
  domain?: string;
  icon?: string;
  online: boolean;
  zoneId?: string;
  canControl: boolean;
  aiEnabled?: boolean;
  /** The device has its own settings page; only sent to administrators. */
  settingsPage?: boolean;
  /** The driver's name for the device; only set when people gave it another one. */
  driverName?: string;
  /** Inputs and outputs the signed-in user keeps off the main card. */
  hiddenIos?: string[];
  ios: DeviceIO[];
}

export interface Service {
  key: string;
  name: string;
  icon: string;
  kind: string;
  driverId: string;
  online: boolean;
  canControl: boolean;
}

export type BlockType = 'trigger.state' | 'trigger.time' | 'condition.state' | 'condition.ifelse' | 'action.command' | 'action.delay' | 'action.ai';

export interface RuleNode {
  id: string;
  type: BlockType;
  x: number;
  y: number;
  data: Record<string, string>;
}

export interface RuleEdge {
  from: string;
  to: string;
  /** Only for links leaving an if/else block. */
  branch?: 'true' | 'false';
}

export interface RuleGraph {
  nodes: RuleNode[];
  edges: RuleEdge[];
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  graph: RuleGraph;
  updatedAt: number;
  folderId?: string;
}

export interface RuleFolder {
  id: string;
  name: string;
}

export interface RuleStep {
  node: string;
  type: string;
  status: 'ok' | 'skipped' | 'error';
  detail?: string;
  branch?: 'true' | 'false';
}

export interface RuleDraft {
  name?: string;
  graph?: RuleGraph;
  preview?: RuleStep[];
  clarification?: string;
}

export interface RuleRun {
  ruleId: string;
  rule: string;
  at: number;
  trigger: string;
  steps: RuleStep[];
}

export type AiMode = 'disabled' | 'local' | 'external';
export type AiLocalKind = 'litellm' | 'ollama';
export type AiAutonomy = 'query' | 'actuate' | 'full';

export interface AiConfig {
  /** Present when requests go through LiteLLM; managed means the deployment set the address. */
  reasoning?: { endpoint: string; heavyExternal: boolean; managed?: boolean };
  routeModel?: string;
  mode: AiMode;
  autonomy: AiAutonomy;
  local: { endpoint: string; model: string; kind?: AiLocalKind; hasKey?: boolean };
  provider: { name: string; endpoint: string; model: string; hasKey: boolean };
  /** A local model is selected and has an address: enables the "AI prompt" rule block. */
  localConfigured: boolean;
  connected: boolean;
  messaging?: {
    telegramEnabled: boolean;
    hasTelegramToken: boolean;
    telegramHistoryExchanges?: number;
    telegramHistoryHours?: number;
    transcriptionUrl: string;
    transcriptionModel: string;
  };
}

export type RemoteProvider = 'none' | 'cloudflare';
export type RemoteMode = 'named' | 'quick';
export type RemoteState = 'off' | 'starting' | 'online' | 'error';

export interface RemoteStatus {
  provider: RemoteProvider;
  state: RemoteState;
  url?: string;
  error?: string;
  since?: string;
}

export interface RemoteConfig {
  provider: RemoteProvider;
  mode: RemoteMode;
  hostname: string;
  hasToken: boolean;
  status: RemoteStatus;
  viaTunnel: boolean;
}

export interface SystemInfo {
  id: string;
  name: string;
  /** Current detected LAN address, empty when unavailable. */
  localUrl?: string;
  /** Current tunnel address, '' when remote access is off. */
  publicUrl?: string;
}

export interface PairedDevice {
  id: string;
  userId: string;
  userName: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  lastIp?: string;
  /** The device making this request. */
  current?: boolean;
}

export interface PairResponse {
  key: string;
  device: PairedDevice;
  system: SystemInfo;
  publicUrl: string;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
  system: SystemInfo;
  publicUrl: string;
}
