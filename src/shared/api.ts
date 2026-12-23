import type { ProviderId } from './services.ts';
import type { ErrorKind, Language } from './texts.ts';

export type BotStatus = 'stopped' | 'connecting' | 'listening' | 'thinking' | 'error';
export type Theme = 'dark' | 'light' | 'system';
export type Ink = 'blue' | 'green' | 'turquoise' | 'orange';

export interface Problem {
  kind: ErrorKind;
  detail: string;
}

/** Where the bot runs. */
export type Host = 'pc' | 'cloudflare';

export interface Settings {
  moodleAddress: string;
  service: ProviderId;
  serviceAddress: string;
  models: Partial<Record<ProviderId, string>>;
  systemPrompt: string;
  trigger: string;
  pollSeconds: number;
  contextLength: number;
  startWithSystem: boolean;
  closeToTray: boolean;
  thinkLess: boolean;
  usePublicHost: boolean;
  theme: Theme;
  ink: Ink;
  language: Language;
  keepHistory: boolean;
  checkUpdates: boolean;
  setupDone: boolean;
  /** Changed only by moveTo. */
  host: Host;
}

export interface HistoryEntry {
  id: string;
  question: string;
  answer: string;
  file?: { name: string; location: string };
  problem: ErrorKind | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  at: number;
}

export interface Snapshot {
  status: BotStatus;
  problem: Problem | null;
  pending: { question: string; at: number } | null;
  settings: Settings;
  site: { name: string; wwwroot: string; mode: 'token' | 'session' } | null;
  loginOpen: boolean;
  savedKeys: ProviderId[];
  hasHostCode: boolean;
  /** The bot is being moved between this PC and Cloudflare. */
  moving: boolean;
  safeStorage: boolean;
  update: { version: string; url: string } | null;
  maximised: boolean;
  version: string;
  platform: string;
}

export interface ModelList {
  models: string[];
  problem: Problem | null;
}

export type Page = 'service' | 'host-code' | 'host-codes' | 'moodle-keys' | 'moodle-messages' | 'update';
export type WindowAction = 'minimise' | 'maximise' | 'close';

export interface Api {
  snapshot(): Promise<Snapshot>;
  history(): Promise<HistoryEntry[]>;
  start(): Promise<void>;
  pause(): Promise<void>;
  logIn(address: string): Promise<Problem | null>;
  /** Saves the key and address only when the service accepts them. */
  saveKey(service: ProviderId, key: string, address: string): Promise<Problem | null>;
  models(): Promise<ModelList>;
  changeSettings(changes: Partial<Settings>): Promise<void>;
  sendTest(): Promise<Problem | null>;
  newConversation(): Promise<void>;
  openFile(entryId: string): Promise<void>;
  openPage(page: Page, service?: ProviderId): Promise<void>;
  copy(text: string): Promise<void>;
  clearHistory(): Promise<void>;
  /** With force, data on this PC is deleted even when the hosted bot cannot be removed. */
  deleteEverything(force: boolean): Promise<Problem | null>;
  /** An empty code means the saved one. */
  moveTo(host: Host, code: string): Promise<Problem | null>;
  dismissUpdate(): Promise<void>;
  windowAction(action: WindowAction): Promise<void>;
}

export const API_METHODS = [
  'snapshot', 'history', 'start', 'pause', 'logIn', 'saveKey', 'models', 'changeSettings', 'sendTest', 'newConversation',
  'openFile', 'openPage', 'copy', 'clearHistory', 'deleteEverything', 'moveTo', 'dismissUpdate', 'windowAction',
] as const satisfies (keyof Api)[];

export interface Bridge extends Api {
  onSnapshot(listener: (snapshot: Snapshot) => void): void;
  /** Sent after every new answer and when the history is deleted. */
  onHistory(listener: (entries: HistoryEntry[]) => void): void;
}
