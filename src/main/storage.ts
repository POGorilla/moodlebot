import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileSafely } from '../core/disk.ts';
import type { HistoryEntry, Settings } from '../shared/api.ts';
import { DEFAULT_SYSTEM_PROMPT } from '../shared/defaults.ts';
import type { ProviderId } from '../shared/services.ts';
import type { Hosting } from './cloudflare.ts';

const MAX_HISTORY = 2000;

export interface Secrets {
  site: { name: string; wwwroot: string; mode: 'token' | 'session'; token: string } | null;
  keys: Partial<Record<ProviderId, string>>;
  hostCode?: string;
  hosting?: Hosting;
}

const filePath = (name: string) => path.join(app.getPath('userData'), name);
export const messageLogPath = () => filePath('messages.json');

const defaultSettings = (): Settings => ({
  moodleAddress: '',
  service: 'gemini',
  serviceAddress: '',
  models: {},
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  trigger: '!',
  pollSeconds: 3,
  contextLength: 10,
  startWithSystem: false,
  closeToTray: true,
  thinkLess: true,
  usePublicHost: false,
  theme: 'dark',
  ink: 'blue',
  language: app.getLocale().startsWith('ro') ? 'ro' : 'en',
  keepHistory: true,
  checkUpdates: true,
  setupDone: false,
  host: 'pc',
});

export class Storage {
  settings: Settings;
  secrets: Secrets;
  history: HistoryEntry[];
  readonly canEncrypt: boolean;

  constructor() {
    // Without a keyring, Linux falls back to a password that is the same on every computer.
    this.canEncrypt =
      safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
    const saved = filePath('settings.json');
    this.settings = {
      ...defaultSettings(),
      ...(fs.existsSync(saved) ? (JSON.parse(fs.readFileSync(saved, 'utf8')) as Partial<Settings>) : {}),
    };
    this.secrets = this.readSecrets();
    const history = filePath('history.jsonl');
    this.history = fs.existsSync(history)
      ? fs
          .readFileSync(history, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as HistoryEntry)
      : [];
  }

  private readSecrets(): Secrets {
    const empty: Secrets = { site: null, keys: {} };
    const saved = filePath('secrets.bin');
    if (!this.canEncrypt || !fs.existsSync(saved)) return empty;
    try {
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(saved))) as Secrets;
    } catch {
      // Copied from another computer or damaged. The error is not passed on, because its text can contain a part of the file.
      return empty;
    }
  }

  saveSettings(): void {
    writeFileSafely(filePath('settings.json'), JSON.stringify(this.settings, null, 2));
  }

  saveSecrets(): void {
    if (this.canEncrypt) writeFileSafely(filePath('secrets.bin'), safeStorage.encryptString(JSON.stringify(this.secrets)));
  }

  addToHistory(...entries: HistoryEntry[]): void {
    const known = new Set(this.history.map(({ id }) => id));
    this.history.push(...entries.filter(({ id }) => !known.has(id)));
    if (this.history.length > MAX_HISTORY) this.history = this.history.slice(-MAX_HISTORY);
    this.saveHistory();
  }

  saveHistory(): void {
    if (this.settings.keepHistory) writeFileSafely(filePath('history.jsonl'), this.history.map((entry) => JSON.stringify(entry) + '\n').join(''));
    else fs.rmSync(filePath('history.jsonl'), { force: true });
  }

  clearHistory(): void {
    this.history = [];
    fs.rmSync(filePath('history.jsonl'), { force: true });
  }

  deleteEverything(): void {
    for (const name of ['settings.json', 'secrets.bin', 'history.jsonl', 'messages.json']) fs.rmSync(filePath(name), { force: true });
    this.settings = { ...defaultSettings(), language: this.settings.language };
    this.secrets = { site: null, keys: {} };
    this.history = [];
  }
}
