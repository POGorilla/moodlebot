import { Bot } from '../core/bot.ts';
import { connectWithToken, findSite, MoodleError, postFormWithFetch, SelfChat } from '../core/moodle.ts';
import { AiError, createProvider, type Turn } from '../core/providers.ts';
import { MessageLog, type SavedState } from '../core/state.ts';
import type { BotStatus, HistoryEntry, Problem } from '../shared/api.ts';
import type { HostedCalls, HostedJob, HostedReport, HostedSecrets } from '../shared/hosting.ts';

const QUESTIONS_PER_POLL = 3;
/** If Cloudflare ends a check halfway, the next one still comes. */
const WATCHDOG_MS = 5 * 60_000;
const AFTER_UNEXPECTED_MS = 60_000;
const MAX_UNCOLLECTED = 500;
const ERASE_WAIT_MS = 10_000;
const PART_GAP_MS = 1100;

/** The part of Cloudflare's Durable Object storage that is used here. */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(keys: string[]): Promise<number>;
  deleteAll(): Promise<void>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

interface SavedStatus {
  status: BotStatus;
  problem: Problem | null;
}

function toProblem(error: unknown): Problem {
  if (error instanceof MoodleError || error instanceof AiError) return { kind: error.kind, detail: error.detail };
  return { kind: 'unexpected', detail: (error as Error).message.slice(0, 200) };
}

export class HostedBot {
  private readonly store: Store;
  private readonly secrets: HostedSecrets;
  private bot: Bot | null = null;
  private outdated = false;
  private working: Promise<number | null> | null = null;
  private pending: HostedReport['pending'] = null;
  private conversationId: number | null = null;

  constructor(store: Store, secrets: HostedSecrets) {
    this.store = store;
    this.secrets = secrets;
  }

  async handle(name: string, sent: unknown): Promise<unknown> {
    switch (name as keyof HostedCalls) {
      case 'begin': {
        const { job, log } = sent as HostedCalls['begin']['send'];
        await this.store.put('job', job);
        if (log) await this.store.put('log', log);
        this.bot = null;
        await this.resume();
        return this.report();
      }
      case 'change': {
        const { job } = sent as HostedCalls['change']['send'];
        const previous = await this.store.get<HostedJob>('job');
        await this.store.put('job', job);
        // Message numbers from another site mean nothing here.
        if (previous && previous.wwwroot !== job.wwwroot) await this.store.delete(['log', 'conversation']);
        // The next check starts with the new settings. An answer being written still ends with the old ones.
        this.outdated = true;
        return this.report();
      }
      case 'resume':
        await this.resume();
        return this.report();
      case 'pause':
        await this.stop();
        if (this.bot) this.bot.pause();
        else (await this.openLog()).skipMissedOnNextStart();
        this.bot = null;
        return this.report();
      case 'clear':
        this.bot?.clearContext();
        await this.store.delete(['conversation']);
        return this.report();
      case 'report': {
        const { collected } = sent as HostedCalls['report']['send'];
        if (collected.length) await this.store.delete(collected.map((id) => `exchange:${id}`));
        if ((await this.store.get('running')) && !this.working && (await this.store.getAlarm()) === null) await this.store.setAlarm(Date.now());
        return this.report();
      }
      case 'finish': {
        const wasRunning = (await this.store.get<boolean>('running')) ?? false;
        await this.stop();
        await this.working?.catch(() => null);
        return { ...(await this.report()), log: (await this.store.get<SavedState>('log')) ?? null, wasRunning };
      }
      case 'erase':
        await this.stop();
        this.bot?.pause();
        // An answer that is almost done would otherwise be stored again.
        await Promise.race([this.working?.catch(() => null), new Promise((resolve) => setTimeout(resolve, ERASE_WAIT_MS))]);
        await this.store.deleteAll();
        return {};
      default:
        return undefined;
    }
  }

  async alarm(): Promise<void> {
    const job = await this.store.get<HostedJob>('job');
    if (!job || !(await this.store.get('running'))) return;
    await this.store.setAlarm(Date.now() + WATCHDOG_MS);
    let delay: number | null;
    try {
      const isOutdated = this.outdated;
      this.outdated = false;
      if (!this.bot || isOutdated) this.bot = await this.createBot(job);
      const { bot } = this;
      this.working = bot.step();
      delay = await this.working;
    } catch (error) {
      this.bot = null;
      await this.saveStatus('error', toProblem(error));
      delay = error instanceof AiError ? null : AFTER_UNEXPECTED_MS;
    } finally {
      this.working = null;
      this.pending = null;
    }
    if (!(await this.store.get('running'))) return;
    if (delay === null) {
      await this.store.put('running', false);
      await this.store.deleteAlarm();
    } else {
      await this.store.setAlarm(Date.now() + delay);
    }
  }

  private async resume(): Promise<void> {
    if (await this.store.get('running')) return;
    this.bot = null;
    await this.store.put('running', true);
    await this.saveStatus('connecting', null);
    await this.store.setAlarm(Date.now());
  }

  private async stop(): Promise<void> {
    await this.store.put('running', false);
    await this.store.deleteAlarm();
    await this.saveStatus('stopped', null);
  }

  private saveStatus(status: BotStatus, problem: Problem | null): Promise<void> {
    return this.store.put('status', { status, problem } satisfies SavedStatus);
  }

  private async openLog(): Promise<MessageLog> {
    // Cloudflare holds back every outgoing request until earlier writes are safe, so there is no need to wait here.
    return new MessageLog((await this.store.get<SavedState>('log')) ?? null, (state) => void this.store.put('log', state));
  }

  private async createBot(job: HostedJob): Promise<Bot> {
    const provider = createProvider({ id: job.service, apiKey: this.secrets.AI_KEY, baseUrl: job.serviceAddress, thinkLess: job.thinkLess });
    let last = '';
    const bot: Bot = new Bot(
      async () => {
        const site = await findSite(job.moodleAddress);
        if (site.wwwroot !== job.wwwroot) throw new MoodleError('login-expired');
        const chat = await SelfChat.open(connectWithToken(job.wwwroot, this.secrets.MOODLE_TOKEN, postFormWithFetch));
        this.conversationId = chat.conversationId;
        return chat;
      },
      provider,
      await this.openLog(),
      { ...job.bot, filesFolder: null },
      {
        onStatus: (status, error) => {
          const problem = error ? toProblem(error) : null;
          // The free plan limits writes per day, so an unchanged status is not saved again after every check.
          const current = JSON.stringify({ status, problem });
          if (current !== last) void this.saveStatus(status, problem);
          last = current;
        },
        onQuestion: (question) => {
          this.pending = { question, at: Date.now() };
        },
        onExchange: (exchange) => {
          this.pending = null;
          void this.store.put('conversation', bot.conversation);
          if (job.keepHistory) void this.keep({ ...exchange, id: crypto.randomUUID() });
        },
        onModelChange: (model) => {
          job.bot.model = model;
          void this.store.put('job', job);
        },
      },
      PART_GAP_MS,
      QUESTIONS_PER_POLL,
    );
    bot.conversation = (await this.store.get<Turn[]>('conversation')) ?? [];
    return bot;
  }

  private async keep(entry: HistoryEntry): Promise<void> {
    await this.store.put(`exchange:${entry.id}`, entry);
    const kept = await this.uncollected();
    if (kept.length > MAX_UNCOLLECTED) await this.store.delete(kept.slice(0, kept.length - MAX_UNCOLLECTED).map(({ id }) => `exchange:${id}`));
  }

  private async uncollected(): Promise<HistoryEntry[]> {
    return [...(await this.store.list<HistoryEntry>({ prefix: 'exchange:' })).values()].sort((a, b) => a.at - b.at);
  }

  private async report(): Promise<HostedReport> {
    const saved = await this.store.get<SavedStatus>('status');
    return {
      status: saved?.status ?? 'stopped',
      problem: saved?.problem ?? null,
      pending: this.pending,
      model: (await this.store.get<HostedJob>('job'))?.bot.model ?? '',
      conversationId: this.conversationId,
      exchanges: await this.uncollected(),
    };
  }
}
