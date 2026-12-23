import path from 'node:path';
import type { BotStatus } from '../shared/api.ts';
import { TEXTS, type ErrorKind, type Language } from '../shared/texts.ts';
import { writeFileSafely } from './disk.ts';
import { BOT_PREFIX, isValidTrigger, parseCommand, type Command } from './commands.ts';
import { MoodleError, uniqueFilename, type ChatMessage, type SelfChat } from './moodle.ts';
import { PUBLIC_HOST, uploadToPublicHost } from './public-host.ts';
import { AiError, type AiProvider, type Attachment, type Turn } from './providers.ts';
import { renderReply } from './render.ts';
import type { MessageLog } from './state.ts';
import { escapeHtml, findLinks, htmlToText } from './text.ts';

export const MIN_POLL_SECONDS = 3;
const MAX_BACKOFF_MS = 120_000;
const IDLE_AFTER_MS = 10 * 60_000;
const IDLE_POLL_MS = 6_000;
const PAGE_SIZE = 20;
const MAX_PARTS = 4;
const SEND_ATTEMPTS = 3;
const MAX_LISTED_MODELS = 40;

const FILE_INSTRUCTIONS =
  'The user wants a file. Write its name with a fitting text-based extension on the first line as "FILENAME: name.ext". After that line write only the complete contents of the file, with no comments about it and no code fence around it.';

export type { BotStatus };

export interface Exchange {
  question: string;
  answer: string;
  file?: { name: string; location: string };
  /** Null when the answer was given. */
  problem: ErrorKind | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  at: number;
}

export interface BotSettings {
  trigger: string;
  pollSeconds: number;
  contextLength: number;
  systemPrompt: string;
  model: string;
  /** Where files go when Moodle does not take them. Null when the bot is hosted and there is no such place. */
  filesFolder: string | null;
  language: Language;
  usePublicHost: boolean;
}

export interface BotEvents {
  onStatus(status: BotStatus, problem?: Error): void;
  onQuestion(question: string): void;
  onExchange(exchange: Exchange): void;
  onModelChange(model: string): void;
}

interface Outcome {
  answer: string;
  file?: { name: string; location: string };
  standIn?: string;
  inputTokens?: number;
  outputTokens?: number;
}

const IMAGE_EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

function describeUptime(milliseconds: number, language: Language): string {
  const minutes = Math.floor(milliseconds / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return [days && `${days} ${language === 'ro' ? 'z' : 'd'}`, hours && `${hours} h`, `${minutes % 60} min`].filter(Boolean).join(' ');
}

export function parseFileAnswer(answer: string): { name: string; contents: string } {
  const header = answer.match(/^\s*FILENAME:[ \t]*(.+?)[ \t]*\r?\n/i);
  const body = header ? answer.slice(header[0].length) : answer;
  const fenced = body.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  return { name: header?.[1]?.replace(/[`*]/g, '') ?? 'answer.md', contents: fenced?.[1] ?? body.replace(/^\n+/, '') };
}

export class Bot {
  private readonly openChat: () => Promise<SelfChat>;
  private readonly provider: AiProvider;
  private readonly log: MessageLog;
  private readonly settings: BotSettings;
  private readonly events: BotEvents;
  /** Moodle orders messages by whole seconds, so parts sent faster could appear shuffled. */
  private readonly partGapMs: number;
  /** Cloudflare's free plan allows 50 requests at a time, so a long backlog is answered in portions. */
  private readonly questionsPerPoll: number;

  private chat: SelfChat | null = null;
  private context: Turn[] = [];
  private running: AbortController | null = null;
  private startedAt = Date.now();
  private lastActivity = Date.now();
  private paused = false;
  private failures = 0;
  private status: BotStatus = 'stopped';

  constructor(
    openChat: () => Promise<SelfChat>,
    provider: AiProvider,
    log: MessageLog,
    settings: BotSettings,
    events: BotEvents,
    partGapMs = 1100,
    questionsPerPoll = Infinity,
  ) {
    if (!isValidTrigger(settings.trigger)) throw new Error('This trigger would make the bot answer itself.');
    this.openChat = openChat;
    this.provider = provider;
    this.log = log;
    this.settings = settings;
    this.events = events;
    this.partGapMs = partGapMs;
    this.questionsPerPoll = questionsPerPoll;
  }

  /** Resolves when the bot stops, whether from pause(), !stop or an expired login. */
  async run(): Promise<void> {
    if (this.running) return;
    const running = new AbortController();
    this.running = running;
    this.startedAt = this.lastActivity = Date.now();
    this.paused = false;
    this.failures = 0;
    this.setStatus('connecting');
    try {
      while (!running.signal.aborted) {
        const delay = await this.step();
        if (delay === null) return;
        await this.sleep(delay, running.signal);
      }
    } finally {
      this.running = null;
      if (running.signal.aborted) this.setStatus('stopped');
    }
  }

  /** Checks the chat once. Returns the wait until the next check, or null when the bot has to stop. */
  async step(): Promise<number | null> {
    try {
      await this.poll();
      this.failures = 0;
      if (this.paused) this.setStatus('stopped');
      else if (!this.running?.signal.aborted) this.setStatus('listening');
      return this.paused ? null : this.nextDelay();
    } catch (error) {
      this.setStatus('error', error as Error);
      if (!(error instanceof MoodleError)) throw error;
      if (error.kind !== 'offline') return null;
      this.failures += 1;
      return this.nextDelay();
    }
  }

  /** Without files, which are too large to keep. */
  get conversation(): Turn[] {
    return this.context.map(({ role, text }) => ({ role, text }));
  }

  set conversation(turns: Turn[]) {
    this.context = turns;
  }

  clearContext(): void {
    this.context = [];
  }

  /** Writes a question as the user would, so the normal loop finds and answers it. */
  async sendTestQuestion(): Promise<void> {
    if (!this.chat) throw new MoodleError('offline');
    await this.chat.send(escapeHtml(`${this.settings.trigger}${TEXTS[this.settings.language].chat.testQuestion}`));
  }

  /** Messages written while paused stay unanswered after the next start. */
  pause(): void {
    this.paused = true;
    this.log.skipMissedOnNextStart();
    this.running?.abort();
  }

  /** For quitting the app: messages written until the next start are still answered then. */
  shutDown(): void {
    this.running?.abort();
  }

  async poll(): Promise<void> {
    this.chat ??= await this.openChat();
    if (this.log.needsBaseline) {
      const newest = await this.chat.readNewest(0, PAGE_SIZE);
      this.log.setBaseline(Math.max(0, ...newest.map((message) => message.id)));
      return;
    }
    let answered = 0;
    for (const message of await this.readUnhandled(this.chat)) {
      if (this.paused || this.running?.signal.aborted || answered === this.questionsPerPoll) return;
      // Saved before answering: after a crash a question may stay unanswered, but it is never answered twice.
      this.log.markHandled(message.id);
      const text = htmlToText(message.text);
      const command = parseCommand(text, this.settings.trigger);
      if (!command) continue;
      answered += 1;
      await this.respond(this.chat, message, text, command);
    }
  }

  private async readUnhandled(chat: SelfChat): Promise<ChatMessage[]> {
    const unhandled = new Map<number, ChatMessage>();
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await chat.readNewest(offset, PAGE_SIZE);
      for (const message of page) if (!this.log.isHandled(message.id)) unhandled.set(message.id, message);
      if (page.length < PAGE_SIZE || page.some((message) => this.log.isHandled(message.id))) break;
    }
    return [...unhandled.values()].sort((a, b) => a.id - b.id);
  }

  private async respond(chat: SelfChat, message: ChatMessage, question: string, command: Command): Promise<void> {
    const began = Date.now();
    this.lastActivity = began;
    this.setStatus('thinking');
    this.events.onQuestion(question);
    const texts = TEXTS[this.settings.language];
    let outcome: Outcome;
    let problem: ErrorKind | null = null;
    try {
      outcome = await this.execute(chat, message, command);
    } catch (error) {
      if (!(error instanceof AiError) && !(error instanceof MoodleError)) throw error;
      if (error instanceof MoodleError && error.kind === 'login-expired') throw error;
      problem = error.kind;
      outcome = { answer: `${texts.chat.failed} ${texts.errors[error.kind](error.detail)}` };
    }
    if (this.running?.signal.aborted) {
      this.log.forget(message.id);
      return;
    }

    let parts = outcome.file ? [this.renderFileReply(outcome)] : renderReply(outcome.answer);
    if (parts.length > MAX_PARTS) {
      outcome.file = await this.deliver(chat, 'answer.md', Buffer.from(outcome.answer, 'utf8'));
      parts = [this.renderFileReply({ ...outcome, answer: texts.chat.tooLong })];
    }
    for (const [index, part] of parts.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, this.partGapMs));
      await this.sendOnce(chat, part);
    }

    this.lastActivity = Date.now();
    this.events.onExchange({
      question,
      answer: outcome.answer,
      file: outcome.file,
      problem,
      model: outcome.standIn ?? this.settings.model,
      inputTokens: outcome.inputTokens ?? 0,
      outputTokens: outcome.outputTokens ?? 0,
      durationMs: this.lastActivity - began,
      at: began,
    });
    if (command.kind === 'stop') this.pause();
  }

  private async execute(chat: SelfChat, message: ChatMessage, command: Command): Promise<Outcome> {
    const { trigger, model, systemPrompt, language } = this.settings;
    const texts = TEXTS[language].chat;
    switch (command.kind) {
      case 'help':
        return { answer: texts.help(trigger).map((line) => `- ${line}`).join('\n') };
      case 'new':
        this.clearContext();
        return { answer: texts.cleared };
      case 'status':
        return { answer: texts.status(this.provider.label, model, describeUptime(Date.now() - this.startedAt, language)) };
      case 'stop':
        return { answer: texts.paused };
      case 'model':
        return this.switchModel(command.name);
      case 'image': {
        if (!command.prompt) return { answer: texts.imageUsage(trigger) };
        if (!this.provider.createImage) throw new AiError('ai-no-images');
        const image = await this.provider.createImage(command.prompt);
        const name = `image.${IMAGE_EXTENSIONS[image.mimeType] ?? 'png'}`;
        return { answer: texts.imageReady, file: await this.deliver(chat, name, image.bytes) };
      }
      case 'file': {
        if (!command.request) return { answer: texts.fileUsage(trigger) };
        const reply = await this.ask(chat, message, command.request, `${systemPrompt}\n\n${FILE_INSTRUCTIONS}`);
        const { name, contents } = parseFileAnswer(reply.text);
        return { ...reply, answer: texts.fileReady + this.nameStandIn(reply.standIn), file: await this.deliver(chat, name, Buffer.from(contents, 'utf8')) };
      }
      case 'question': {
        const reply = await this.ask(chat, message, command.text, systemPrompt);
        return { ...reply, answer: reply.text + this.nameStandIn(reply.standIn) };
      }
    }
  }

  private nameStandIn(standIn: string | undefined): string {
    return standIn ? `\n\n${TEXTS[this.settings.language].chat.standIn(this.settings.model, standIn)}` : '';
  }

  private async ask(chat: SelfChat, message: ChatMessage, text: string, systemPrompt: string) {
    const attachments: Attachment[] = [];
    for (const link of findLinks(message.text)) {
      if (chat.isFileLink(link)) attachments.push(await chat.download(link));
    }
    const reply = await this.provider.answer(this.settings.model, systemPrompt, [...this.context, { role: 'user', text, attachments }]);
    const { contextLength } = this.settings;
    // Files are resent with every question, so only the latest ones stay in the conversation.
    const earlier = attachments.length ? this.context.map(({ role, text: said }) => ({ role, text: said })) : this.context;
    this.context = [...earlier, { role: 'user', text, attachments }, { role: 'assistant', text: reply.text }];
    this.context = contextLength > 0 ? this.context.slice(-2 * contextLength) : [];
    return reply;
  }

  private async switchModel(name: string): Promise<Outcome> {
    const models = await this.provider.listModels();
    const texts = TEXTS[this.settings.language].chat;
    if (!name) {
      const listed = models.slice(0, MAX_LISTED_MODELS).map((model) => `- \`${model}\``);
      const more = models.length > MAX_LISTED_MODELS ? `\n\n${texts.moreModels(models.length - MAX_LISTED_MODELS)}` : '';
      return { answer: `${texts.currentModel(this.settings.model)}\n\n${listed.join('\n')}${more}` };
    }
    const wanted = name.toLowerCase();
    const exact = models.find((model) => model.toLowerCase() === wanted);
    const partial = models.filter((model) => model.toLowerCase().includes(wanted));
    const chosen = exact ?? (partial.length === 1 ? partial[0] : undefined);
    if (!chosen) {
      if (partial.length === 0) return { answer: texts.noModel(name, this.settings.trigger) };
      return { answer: `${texts.manyModels}\n\n${partial.slice(0, MAX_LISTED_MODELS).map((model) => `- \`${model}\``).join('\n')}` };
    }
    this.settings.model = chosen;
    this.events.onModelChange(chosen);
    return { answer: texts.modelChanged(chosen) };
  }

  private async deliver(chat: SelfChat, name: string, bytes: Uint8Array): Promise<{ name: string; location: string }> {
    const filename = uniqueFilename(name);
    try {
      return { name: filename, location: await chat.uploadFile(filename, bytes) };
    } catch (error) {
      if (!(error instanceof MoodleError)) throw error;
      const publicLink = this.settings.usePublicHost ? await uploadToPublicHost(filename, bytes) : null;
      if (publicLink) return { name: filename, location: publicLink };
      if (this.settings.filesFolder === null) throw error;
      const location = path.join(this.settings.filesFolder, filename);
      writeFileSafely(location, bytes);
      return { name: filename, location };
    }
  }

  private renderFileReply({ answer, file }: Outcome): string {
    const name = escapeHtml(file!.name);
    const texts = TEXTS[this.settings.language].chat;
    const { location } = file!;
    const link = `<a href="${escapeHtml(location)}">${name}</a>`;
    let where = `${escapeHtml(texts.savedLocally)} <strong>${name}</strong>`;
    if (location.startsWith(PUBLIC_HOST)) where = `${link}<br>${escapeHtml(texts.publicLink)}`;
    else if (/^https?:/.test(location)) where = link;
    return `<p>${BOT_PREFIX} ${escapeHtml(answer)}</p><p>${where}</p>`;
  }

  /** A send that timed out may still have arrived, so the chat is checked before trying again. */
  private async sendOnce(chat: SelfChat, html: string): Promise<void> {
    const text = htmlToText(html);
    for (let attempt = 1; ; attempt++) {
      try {
        this.log.markHandled(await chat.send(html));
        return;
      } catch (error) {
        if (!(error instanceof MoodleError) || error.kind !== 'offline' || attempt === SEND_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, this.partGapMs * attempt));
        const recent = await chat.readNewest(0, PAGE_SIZE);
        const arrived = recent.find((message) => !this.log.isHandled(message.id) && htmlToText(message.text) === text);
        if (arrived) {
          this.log.markHandled(arrived.id);
          return;
        }
      }
    }
  }

  private nextDelay(): number {
    const normal = Math.max(MIN_POLL_SECONDS, this.settings.pollSeconds) * 1000;
    if (this.failures > 0) return Math.min(normal * 2 ** this.failures, MAX_BACKOFF_MS);
    return Date.now() - this.lastActivity > IDLE_AFTER_MS ? Math.max(normal, IDLE_POLL_MS) : normal;
  }

  private sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', wake);
        resolve();
      }, milliseconds);
      signal.addEventListener('abort', wake, { once: true });
    });
  }

  private setStatus(status: BotStatus, problem?: Error): void {
    if (status === this.status && !problem) return;
    this.status = status;
    this.events.onStatus(status, problem);
  }
}
