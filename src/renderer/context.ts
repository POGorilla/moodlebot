import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Bridge, HistoryEntry, Problem, Snapshot } from '../shared/api.ts';
import { TEXTS, type Texts } from '../shared/texts.ts';

declare global {
  interface Window {
    moodleBot: Bridge;
  }
}

export const bridge = window.moodleBot;

export type Screen = 'home' | 'history' | 'settings';
export type SettingsGroup = 'moodle' | 'ai' | 'hosting' | 'behaviour' | 'appearance' | 'privacy';

export interface AppState {
  snapshot: Snapshot;
  entries: HistoryEntry[];
  goTo(screen: Screen, group?: SettingsGroup): void;
  openPalette(mode: 'actions' | 'models'): void;
}

export const AppContext = createContext<AppState | null>(null);
export const useApp = (): AppState => useContext(AppContext)!;

export function useTexts(): Texts {
  return TEXTS[useApp().snapshot.settings.language];
}

export const describeProblem = (texts: Texts, problem: Problem) => texts.errors[problem.kind](problem.detail);
export const isRunning = (snapshot: Snapshot) => ['connecting', 'listening', 'thinking'].includes(snapshot.status) || ['offline', 'host-offline'].includes(snapshot.problem?.kind ?? '');
export const currentModel = (snapshot: Snapshot) => snapshot.settings.models[snapshot.settings.service];

export function formatTime(at: number, language: string): string {
  return new Intl.DateTimeFormat(language === 'ro' ? 'ro' : 'en-GB', { hour: '2-digit', minute: '2-digit' }).format(at);
}

export function formatNumber(value: number, language: string, digits = 0): string {
  return new Intl.NumberFormat(language, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
