import type { SavedState } from '../core/state.ts';
import type { BotStatus, HistoryEntry, Problem } from './api.ts';
import type { ProviderId } from './services.ts';
import type { Language } from './texts.ts';

/** Everything the hosted bot needs except the Moodle login and the AI key, which are stored as Cloudflare secrets. */
export interface HostedJob {
  moodleAddress: string;
  wwwroot: string;
  service: ProviderId;
  serviceAddress: string;
  thinkLess: boolean;
  keepHistory: boolean;
  bot: {
    trigger: string;
    pollSeconds: number;
    contextLength: number;
    systemPrompt: string;
    language: Language;
    usePublicHost: boolean;
    model: string;
  };
}

export interface HostedSecrets {
  MOODLE_TOKEN: string;
  AI_KEY: string;
  /** Known only to this app and the hosted bot, whose address is public. */
  ACCESS_KEY: string;
}

export interface HostedReport {
  status: BotStatus;
  problem: Problem | null;
  pending: { question: string; at: number } | null;
  model: string;
  conversationId: number | null;
  /** Kept on Cloudflare until the app has collected them. */
  exchanges: HistoryEntry[];
}

/** The bot answers POST requests with these names as the path. */
export interface HostedCalls {
  begin: { send: { job: HostedJob; log: SavedState | null }; answer: HostedReport };
  change: { send: { job: HostedJob }; answer: HostedReport };
  resume: { send: object; answer: HostedReport };
  pause: { send: object; answer: HostedReport };
  clear: { send: object; answer: HostedReport };
  report: { send: { collected: string[] }; answer: HostedReport };
  /** Stops the bot and deletes all it has stored. */
  erase: { send: object; answer: object };
  /** Stops the bot after its current answer and tells what it has handled. */
  finish: { send: object; answer: HostedReport & { log: SavedState | null; wasRunning: boolean } };
}
