import { app, clipboard, shell, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readMessageLog, writeFileSafely } from '../core/disk.ts';
import { Bot, MIN_POLL_SECONDS, type BotSettings } from '../core/bot.ts';
import { isValidTrigger } from '../core/commands.ts';
import { connectWithSession, connectWithToken, findSite, MoodleError, SelfChat } from '../core/moodle.ts';
import { AiError, createProvider, type AiProvider } from '../core/providers.ts';
import { MessageLog } from '../core/state.ts';
import type { HostedJob, HostedReport } from '../shared/hosting.ts';
import type { Api, Host, HistoryEntry, ModelList, Page, Problem, Settings, Snapshot } from '../shared/api.ts';
import { findService, SERVICES, type ProviderId } from '../shared/services.ts';
import { TEXTS } from '../shared/texts.ts';
import { setAutostart } from './autostart.ts';
import { closeChatWindow, openChatWindow, refreshChatWindow } from './chat-window.ts';
import { Cloudflare, CODE_PAGE, CODES_PAGE, findCode, HostError, type Hosting } from './cloudflare.ts';
import { moodleSession, openLogin, sessionFetch } from './login.ts';
import { messageLogPath, Storage } from './storage.ts';
import { findUpdate } from './updates.ts';

const UPDATE_CHECK_MS = 24 * 60 * 60 * 1000;
const TEST_CONNECT_TIMEOUT_MS = 30_000;
const REPORT_MS = 3_000;
const REPORT_HIDDEN_MS = 20_000;
const LEFTOVER_RETRY_MS = app.isPackaged ? 60_000 : 1_000;

function toProblem(error: unknown): Problem {
  if (error instanceof MoodleError || error instanceof AiError || error instanceof HostError) return { kind: error.kind, detail: error.detail };
  console.error(error);
  return { kind: 'unexpected', detail: (error as Error).message.slice(0, 200) };
}

const CHOICES = { theme: ['dark', 'light', 'system'], ink: ['blue', 'green', 'turquoise', 'orange'], language: ['en', 'ro'] } as const;

/** The renderer is not trusted, so every changed setting is checked here before it is saved. */
function checkSettings(changes: Partial<Settings>): Partial<Settings> {
  const accepted: Partial<Settings> = {};
  const isWhole = (value: unknown, low: number, high: number) => Number.isInteger(value) && Number(value) >= low && Number(value) <= high;
  for (const name of ['startWithSystem', 'closeToTray', 'thinkLess', 'usePublicHost', 'keepHistory', 'checkUpdates', 'setupDone'] as const) {
    if (typeof changes[name] === 'boolean') accepted[name] = changes[name];
  }
  if (CHOICES.theme.includes(changes.theme!)) accepted.theme = changes.theme;
  if (CHOICES.ink.includes(changes.ink!)) accepted.ink = changes.ink;
  if (CHOICES.language.includes(changes.language!)) accepted.language = changes.language;
  if (typeof changes.trigger === 'string' && isValidTrigger(changes.trigger)) accepted.trigger = changes.trigger;
  if (typeof changes.systemPrompt === 'string') accepted.systemPrompt = changes.systemPrompt.slice(0, 20_000);
  if (isWhole(changes.pollSeconds, MIN_POLL_SECONDS, 3600)) accepted.pollSeconds = changes.pollSeconds;
  if (isWhole(changes.contextLength, 0, 100)) accepted.contextLength = changes.contextLength;
  if (SERVICES.some(({ id }) => id === changes.service)) accepted.service = changes.service;
  if (changes.models && typeof changes.models === 'object') {
    accepted.models = Object.fromEntries(
      Object.entries(changes.models).filter(([id, model]) => SERVICES.some((service) => service.id === id) && typeof model === 'string'),
    );
  }
  return accepted;
}

export class Controller implements Omit<Api, 'windowAction'> {
  private readonly storage = new Storage();
  private bot: Bot | null = null;
  private botSettings: BotSettings | null = null;
  private status: Snapshot['status'] = 'stopped';
  private problem: Problem | null = null;
  private pending: Snapshot['pending'] = null;
  private update: Snapshot['update'] = null;
  private loginOpen = false;
  private conversationId: number | null = null;
  private running: Promise<void> = Promise.resolve();
  /** Counts deletions, so that work started before one cannot write anything back after it. */
  private generation = 0;
  private moved: Promise<unknown> = Promise.resolve();
  private readonly cloudflare = new Cloudflare(app.isPackaged ? undefined : process.env.MOODLEBOT_MOCK_CLOUDFLARE);
  private moving = false;
  private reportTimer: NodeJS.Timeout | undefined;
  private collected: string[] = [];
  /** Changes reach the hosted bot one after another. */
  private hostedQueue: Promise<unknown> = Promise.resolve();
  private readonly onChange: () => void;
  private readonly onHistory: (entries: HistoryEntry[]) => void;
  private readonly getWindow: () => BrowserWindow | null;

  constructor(onChange: () => void, onHistory: (entries: HistoryEntry[]) => void, getWindow: () => BrowserWindow | null) {
    this.onChange = onChange;
    this.onHistory = onHistory;
    this.getWindow = getWindow;
    const lookForUpdate = async () => {
      if (!this.settings.checkUpdates) return;
      this.update = await findUpdate();
      if (this.update) this.onChange();
    };
    void lookForUpdate();
    setInterval(() => void lookForUpdate(), UPDATE_CHECK_MS);
  }

  get settings(): Settings {
    return this.storage.settings;
  }

  current(): Omit<Snapshot, 'maximised'> {
    const { site, keys } = this.storage.secrets;
    return {
      status: this.status,
      problem: this.problem,
      pending: this.pending,
      settings: this.settings,
      site: site && { name: site.name, wwwroot: site.wwwroot, mode: site.mode },
      loginOpen: this.loginOpen,
      savedKeys: Object.keys(keys) as ProviderId[],
      hasHostCode: Boolean(this.storage.secrets.hostCode),
      moving: this.moving,
      safeStorage: this.storage.canEncrypt,
      update: this.update,
      version: app.getVersion(),
      platform: process.platform,
    };
  }

  async snapshot(): Promise<Snapshot> {
    return { ...this.current(), maximised: this.getWindow()?.isMaximized() ?? false };
  }

  async history(): Promise<HistoryEntry[]> {
    return this.storage.history;
  }

  private createAi(): AiProvider {
    const { service, serviceAddress, thinkLess } = this.settings;
    const apiKey = this.storage.secrets.keys[service] ?? '';
    if (findService(service).needsKey && !apiKey) throw new AiError('ai-key');
    return createProvider({ id: service, apiKey, baseUrl: serviceAddress, thinkLess });
  }

  private async openChat(): Promise<SelfChat> {
    const { site } = this.storage.secrets;
    if (!site) throw new MoodleError('login-expired');
    // Universities that open a new site every year redirect to it, and the old login does not work there.
    const current = await findSite(this.settings.moodleAddress);
    if (current.wwwroot !== site.wwwroot) throw new MoodleError('login-expired');
    let chat: SelfChat;
    if (site.mode === 'token') {
      chat = await SelfChat.open(connectWithToken(site.wwwroot, site.token));
    } else {
      const { connection, userId } = await connectWithSession(site.wwwroot, sessionFetch);
      chat = await SelfChat.open(connection, userId);
    }
    this.conversationId = chat.conversationId;
    return chat;
  }

  async start(): Promise<void> {
    if (this.isHosted) return this.tellHosted('all', true);
    if (this.bot || this.moving) return;
    this.problem = null;
    let provider: AiProvider;
    try {
      provider = this.createAi();
      if (!this.settings.models[this.settings.service]) throw new AiError('ai-model');
    } catch (error) {
      this.status = 'error';
      this.problem = toProblem(error);
      this.onChange();
      return;
    }

    const { settings } = this;
    this.botSettings = {
      ...this.pickBotSettings(settings),
      filesFolder: path.join(app.getPath('documents'), 'MoodleBot'),
    };
    // A paused bot may still be finishing its last request, so its events are ignored once it is replaced.
    const ifCurrent =
      <Args extends unknown[]>(handle: (...args: Args) => void) =>
      (...args: Args) => {
        if (this.bot === bot) handle(...args);
      };
    const { generation } = this;
    const log = new MessageLog(readMessageLog(messageLogPath()), (state) => {
      if (generation === this.generation) writeFileSafely(messageLogPath(), JSON.stringify(state));
    });
    const bot = new Bot(() => this.openChat(), provider, log, this.botSettings, {
      onStatus: ifCurrent((status, problem) => {
        this.status = status;
        this.problem = problem ? toProblem(problem) : null;
        if (status !== 'thinking') this.pending = null;
        this.onChange();
      }),
      onQuestion: ifCurrent((question) => {
        this.pending = { question, at: Date.now() };
        this.onChange();
      }),
      onExchange: ifCurrent((exchange) => {
        void refreshChatWindow();
        this.pending = null;
        this.storage.addToHistory({ ...exchange, id: crypto.randomUUID() });
        this.onHistory(this.storage.history);
        this.onChange();
      }),
      onModelChange: ifCurrent((model) => {
        settings.models = { ...settings.models, [settings.service]: model };
        this.storage.saveSettings();
        this.onChange();
      }),
    });
    this.bot = bot;
    this.markRunning(true);
    this.running = bot
      .run()
      .catch((error: unknown) => {
        if (this.bot !== bot) return;
        this.status = 'error';
        this.problem = toProblem(error);
      })
      .finally(() => {
        if (this.bot !== bot) return;
        this.bot = null;
        this.pending = null;
        if (this.status === 'stopped') this.markRunning(false);
        this.onChange();
      });
  }

  private get isHosted(): boolean {
    return this.settings.host === 'cloudflare';
  }

  private describeJob(): HostedJob {
    const { moodleAddress, service, serviceAddress, thinkLess, keepHistory } = this.settings;
    const { site } = this.storage.secrets;
    if (!site) throw new MoodleError('login-expired');
    if (site.mode !== 'token') throw new HostError('host-login');
    const isLocal = service === 'compatible' && /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|[^/.]+(?::|\/|$))/i.test(serviceAddress);
    if (service === 'ollama' || isLocal) throw new HostError('host-local-ai');
    const bot = this.pickBotSettings(this.settings);
    this.createAi();
    if (!bot.model) throw new AiError('ai-model');
    return { moodleAddress, wwwroot: site.wwwroot, service, serviceAddress, thinkLess, keepHistory, bot };
  }

  private uploadHosted(code: string, accountId: string, accessKey: string) {
    const { site, keys } = this.storage.secrets;
    const script = fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf8');
    return this.cloudflare.upload(code, accountId, script, {
      MOODLE_TOKEN: site!.token,
      AI_KEY: keys[this.settings.service] ?? '',
      ACCESS_KEY: accessKey,
    });
  }

  /** "all" also replaces the login and key on Cloudflare. A paused bot stays paused unless it is told to start. */
  private tellHosted(what: 'settings' | 'all', start = false): Promise<void> {
    return this.askHosted(async (hosting) => {
      const job = this.describeJob();
      if (what === 'settings') return this.cloudflare.call(hosting, 'change', { job });
      this.status = 'connecting';
      this.problem = null;
      this.onChange();
      await this.uploadHosted(hosting.code, hosting.accountId, hosting.accessKey);
      const report = await this.cloudflare.callWhenReady(hosting, 'change', { job });
      return start || report.status !== 'stopped' ? this.cloudflare.call(hosting, 'resume', {}) : report;
    });
  }

  private askHosted(ask: (hosting: Hosting) => Promise<HostedReport>): Promise<void> {
    const asked = this.hostedQueue.then(async () => {
      const { hosting } = this.storage.secrets;
      if (!this.isHosted) return;
      clearTimeout(this.reportTimer);
      try {
        if (!hosting) throw new HostError('host-missing');
        this.takeReport(await ask(hosting));
      } catch (error) {
        this.status = 'error';
        this.pending = null;
        this.problem = toProblem(error);
      }
      this.scheduleReport();
      this.onChange();
    });
    this.hostedQueue = asked;
    return asked;
  }

  private collectReport(): Promise<void> {
    return this.askHosted((hosting) => this.cloudflare.call(hosting, 'report', { collected: this.collected }));
  }

  private scheduleReport(): void {
    clearTimeout(this.reportTimer);
    if (!this.isHosted) return;
    this.reportTimer = setTimeout(() => void this.collectReport(), this.getWindow()?.isVisible() ? REPORT_MS : REPORT_HIDDEN_MS);
  }

  private takeReport({ status, problem, pending, model, conversationId, exchanges }: HostedReport): void {
    this.status = status;
    this.problem = problem;
    this.pending = pending;
    this.conversationId = conversationId ?? this.conversationId;
    const { models, service } = this.settings;
    if (model && models[service] !== model) {
      this.settings.models = { ...models, [service]: model };
      this.storage.saveSettings();
    }
    const isNew = exchanges.some(({ id }) => !this.collected.includes(id));
    this.collected = exchanges.map(({ id }) => id);
    if (!isNew) return;
    this.storage.addToHistory(...exchanges);
    this.onHistory(this.storage.history);
    void refreshChatWindow();
  }

  async moveTo(host: Host, code: string): Promise<Problem | null> {
    const moved = this.move(host, code);
    this.moved = moved;
    return moved;
  }

  private async move(host: Host, code: string): Promise<Problem | null> {
    if (this.moving || !['pc', 'cloudflare'].includes(host)) return null;
    this.moving = true;
    this.onChange();
    try {
      if (host === 'pc') await this.moveToPc();
      else await this.moveToCloudflare(findCode(String(code)) || (this.storage.secrets.hostCode ?? ''));
      return null;
    } catch (error) {
      return toProblem(error);
    } finally {
      this.moving = false;
      if (host === 'pc' && !this.isHosted) await this.resume();
      else void this.removeLeftover();
      this.onChange();
    }
  }

  private async moveToCloudflare(code: string): Promise<void> {
    const { secrets } = this.storage;
    const accountId = await this.cloudflare.findAccount(code);
    if (this.isHosted && secrets.hosting) {
      if (secrets.hosting.accountId !== accountId) throw new HostError('host-code');
      secrets.hosting = { ...secrets.hosting, code };
      secrets.hostCode = code;
      this.storage.saveSecrets();
      return;
    }
    const job = this.describeJob();
    const wasRunning = this.bot !== null;
    this.release((bot) => bot.shutDown());
    // Two bots at once would answer twice, so this one finishes first.
    await this.running;
    try {
      // Saved step by step: a lost connection must not leave the login on Cloudflare unnoticed, or start a second bot.
      secrets.hosting = await this.uploadHosted(code, accountId, crypto.randomBytes(32).toString('hex'));
      secrets.hostCode = code;
      this.storage.saveSecrets();
      await this.cloudflare.publish(secrets.hosting);
      this.setHost('cloudflare');
      this.collected = [];
      this.takeReport(await this.cloudflare.callWhenReady(secrets.hosting, 'begin', { job, log: readMessageLog(messageLogPath()) }));
    } catch (error) {
      if (await this.removeHosted()) this.setHost('pc');
      this.moving = false;
      if (this.isHosted) {
        this.scheduleReport();
      } else {
        this.status = 'stopped';
        if (wasRunning) await this.start();
      }
      throw error;
    }
    this.markRunning(false);
    this.scheduleReport();
  }

  private setHost(host: Host): void {
    this.settings.host = host;
    this.storage.saveSettings();
  }

  /** Removes the bot with its login and key, after it has deleted the conversation it keeps. */
  private async eraseHosted(hosting: Hosting): Promise<void> {
    try {
      await this.cloudflare.call(hosting, 'erase', {});
    } catch (error) {
      // A bot that does not answer is still removed.
      if (!(error instanceof HostError)) throw error;
    }
    await this.cloudflare.remove(hosting);
  }

  /** False when Cloudflare cannot be asked now. */
  private async removeHosted(): Promise<boolean> {
    const { secrets } = this.storage;
    try {
      if (secrets.hosting) await this.eraseHosted(secrets.hosting);
    } catch (error) {
      if (error instanceof HostError) return false;
      throw error;
    }
    delete secrets.hosting;
    this.storage.saveSecrets();
    return true;
  }

  /** An upload that was interrupted before the bot started there. */
  private async removeLeftover(): Promise<void> {
    while (!this.isHosted && !this.moving && this.storage.secrets.hosting) {
      if (await this.removeHosted()) return;
      await new Promise((resolve) => setTimeout(resolve, LEFTOVER_RETRY_MS));
    }
  }

  private async moveToPc(): Promise<void> {
    const { hosting } = this.storage.secrets;
    if (!this.isHosted) return;
    clearTimeout(this.reportTimer);
    await this.hostedQueue;
    clearTimeout(this.reportTimer);
    let log = readMessageLog(messageLogPath()) ?? { baselineId: null, handledIds: [], skipMissed: false };
    let continues = this.status !== 'stopped';
    if (hosting) {
      try {
        const finished = await this.cloudflare.call(hosting, 'finish', {});
        this.takeReport(finished);
        log = finished.log ?? log;
        continues = finished.wasRunning;
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        // Nobody can say what was answered there, so this PC starts with the messages written from now on.
        log.skipMissed = true;
      }
      writeFileSafely(messageLogPath(), JSON.stringify(log));
      try {
        await this.eraseHosted(hosting);
      } catch (error) {
        this.scheduleReport();
        throw error;
      }
    }
    delete this.storage.secrets.hosting;
    this.storage.saveSecrets();
    this.setHost('pc');
    this.status = 'stopped';
    this.problem = null;
    this.pending = null;
    this.markRunning(continues);
  }

  private pickBotSettings(settings: Settings): Omit<BotSettings, 'filesFolder'> {
    const { trigger, pollSeconds, contextLength, systemPrompt, language, usePublicHost, models, service } = settings;
    return { trigger, pollSeconds, contextLength, systemPrompt, language, usePublicHost, model: models[service] ?? '' };
  }

  async pause(): Promise<void> {
    if (this.isHosted) return this.askHosted((hosting) => this.cloudflare.call(hosting, 'pause', {}));
    this.release((bot) => bot.pause());
    this.markRunning(false);
    this.onChange();
  }

  private release(stop: (bot: Bot) => void): void {
    const { bot } = this;
    this.bot = null;
    this.status = 'stopped';
    this.problem = null;
    this.pending = null;
    if (bot) stop(bot);
  }

  private async restart(): Promise<void> {
    if (this.isHosted) return this.tellHosted('all');
    if (!this.bot) return;
    this.release((bot) => bot.shutDown());
    await this.start();
  }

  /** Remembered in a file of its own, so the bot continues after the computer restarts. */
  private get runningMark(): string {
    return path.join(app.getPath('userData'), 'running');
  }

  private markRunning(running: boolean): void {
    if (running) fs.writeFileSync(this.runningMark, '');
    else fs.rmSync(this.runningMark, { force: true });
  }

  async resume(): Promise<void> {
    if (this.isHosted) return this.collectReport();
    void this.removeLeftover();
    if (this.settings.setupDone && fs.existsSync(this.runningMark)) await this.start();
  }

  quit(): void {
    clearTimeout(this.reportTimer);
    this.release((bot) => bot.shutDown());
  }

  async logIn(address: string): Promise<Problem | null> {
    if (this.loginOpen) return null;
    this.loginOpen = true;
    this.onChange();
    try {
      const site = await findSite(String(address).trim());
      const token = await openLogin(site, TEXTS[this.settings.language].ui.loginWindow, this.getWindow());
      const previous = this.storage.secrets.site;
      this.conversationId = null;
      this.storage.secrets.site = { name: site.sitename, wwwroot: site.wwwroot, mode: token ? 'token' : 'session', token: token ?? '' };
      this.storage.saveSecrets();
      this.settings.moodleAddress = String(address).trim();
      this.storage.saveSettings();
      // Message numbers from another site mean nothing here.
      if (previous && previous.wwwroot !== site.wwwroot) fs.rmSync(messageLogPath(), { force: true });
      if (this.isHosted) {
        await this.tellHosted('all');
        return null;
      }
      const continues = this.bot !== null || this.problem?.kind === 'login-expired';
      this.release((bot) => bot.shutDown());
      if (continues && this.settings.setupDone) await this.start();
      return null;
    } catch (error) {
      return toProblem(error);
    } finally {
      this.loginOpen = false;
      this.onChange();
    }
  }

  async saveKey(service: ProviderId, key: string, address: string): Promise<Problem | null> {
    try {
      if (!SERVICES.some(({ id }) => id === service)) throw new Error(`Unknown service ${service}`);
      const baseUrl = String(address).trim();
      // A saved key belongs to the address it was saved with.
      const isSameAddress = service !== 'compatible' || baseUrl === this.settings.serviceAddress;
      const apiKey = String(key).trim() || (isSameAddress && this.storage.secrets.keys[service]) || '';
      const provider = createProvider({ id: service, apiKey, baseUrl });
      await provider.checkKey();
      const models = await provider.listModels();

      if (apiKey) this.storage.secrets.keys[service] = apiKey;
      this.storage.saveSecrets();
      this.settings.service = service;
      if (service === 'compatible') this.settings.serviceAddress = baseUrl;
      const chosen = this.settings.models[service];
      if (!chosen || !models.includes(chosen)) {
        const { suggestedModel } = findService(service);
        const suggested = (suggestedModel && models.find((model) => suggestedModel.test(model))) ?? models[0];
        this.settings.models = { ...this.settings.models, [service]: suggested };
      }
      this.storage.saveSettings();
      if (this.problem?.kind.startsWith('ai-')) this.release((bot) => bot.shutDown());
      await this.restart();
      this.onChange();
      return null;
    } catch (error) {
      return toProblem(error);
    }
  }

  async models(): Promise<ModelList> {
    try {
      return { models: await this.createAi().listModels(), problem: null };
    } catch (error) {
      return { models: [], problem: toProblem(error) };
    }
  }

  async changeSettings(changes: Partial<Settings>): Promise<void> {
    const accepted = checkSettings(changes);
    const needsRestart = (['service', 'thinkLess'] as const).some((name) => accepted[name] !== undefined && accepted[name] !== this.settings[name]);
    Object.assign(this.settings, accepted);
    this.storage.saveSettings();
    if (accepted.startWithSystem !== undefined) setAutostart(accepted.startWithSystem);
    if (accepted.keepHistory !== undefined) this.storage.saveHistory();
    if (this.botSettings) Object.assign(this.botSettings, this.pickBotSettings(this.settings));
    if (this.problem?.kind === 'ai-model' && accepted.models) this.release((bot) => bot.shutDown());
    if (needsRestart) await this.restart();
    else if (this.isHosted) await this.tellHosted('settings');
    this.onChange();
  }

  async sendTest(): Promise<Problem | null> {
    await this.start();
    const deadline = Date.now() + TEST_CONNECT_TIMEOUT_MS;
    while (this.status === 'connecting' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    if (this.problem) return this.problem;
    if (!this.bot || this.status === 'connecting') return { kind: 'offline', detail: '' };
    try {
      await this.bot.sendTestQuestion();
      return null;
    } catch (error) {
      return toProblem(error);
    }
  }

  async newConversation(): Promise<void> {
    if (this.isHosted) return this.askHosted((hosting) => this.cloudflare.call(hosting, 'clear', {}));
    this.bot?.clearContext();
  }

  async openFile(entryId: string): Promise<void> {
    const file = this.storage.history.find((entry) => entry.id === entryId)?.file;
    if (!file) return;
    if (/^https?:\/\//.test(file.location)) await shell.openExternal(file.location);
    // Never opened directly: a file written by the AI could be a script that would run.
    else shell.showItemInFolder(file.location);
  }

  async openPage(page: Page, service?: ProviderId): Promise<void> {
    if (page === 'moodle-messages') {
      const { site } = this.storage.secrets;
      const chat = this.conversationId ? `?convid=${this.conversationId}` : '';
      if (site) openChatWindow(`${site.wwwroot}/message/index.php${chat}`, TEXTS[this.settings.language].ui.chatWindow);
      return;
    }
    const pages: Record<Exclude<Page, 'moodle-messages'>, string | null | undefined> = {
      service: SERVICES.find(({ id }) => id === service)?.page,
      'host-code': CODE_PAGE,
      'host-codes': CODES_PAGE,
      'moodle-keys': this.storage.secrets.site && `${this.storage.secrets.site.wwwroot}/user/managetoken.php`,
      update: this.update?.url,
    };
    if (pages[page]) await shell.openExternal(pages[page]);
  }

  async copy(text: string): Promise<void> {
    clipboard.writeText(String(text));
  }

  async clearHistory(): Promise<void> {
    this.storage.clearHistory();
    this.onHistory([]);
  }

  async deleteEverything(force: boolean): Promise<Problem | null> {
    // An upload that is under way would bring the login back to Cloudflare after the deletion.
    await this.moved;
    await this.hostedQueue;
    clearTimeout(this.reportTimer);
    const { hosting } = this.storage.secrets;
    const { host } = this.settings;
    // From here on, nothing is sent to the hosted bot any more.
    this.settings.host = 'pc';
    try {
      if (hosting) await this.eraseHosted(hosting);
    } catch (error) {
      if (force !== true) {
        this.settings.host = host;
        this.scheduleReport();
        return toProblem(error);
      }
    }
    await this.pause();
    this.generation += 1;
    closeChatWindow();
    this.conversationId = null;
    this.storage.deleteEverything();
    setAutostart(false);
    await moodleSession().clearData();
    await moodleSession().clearCache();
    this.onHistory([]);
    this.onChange();
    return null;
  }

  async dismissUpdate(): Promise<void> {
    this.update = null;
    this.onChange();
  }
}
