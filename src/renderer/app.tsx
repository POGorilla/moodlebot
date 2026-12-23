import { render } from 'preact';
import { flushSync } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import type { HistoryEntry, Snapshot, WindowAction } from '../shared/api.ts';
import { findService } from '../shared/services.ts';
import { TEXTS } from '../shared/texts.ts';
import { AppContext, bridge, currentModel, formatNumber, type AppState, type Screen, type SettingsGroup } from './context.ts';
import { History } from './history.tsx';
import { Home } from './home.tsx';
import { Palette } from './palette.tsx';
import { Settings } from './settings.tsx';
import { Wizard } from './wizard.tsx';

const WINDOW_ICONS: Record<WindowAction | 'restore', string> = {
  minimise: 'M0 5h10',
  maximise: 'M.5.5h9v9h-9z',
  restore: 'M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z',
  close: 'M0 0l10 10M10 0L0 10',
};

function TitleBar({ snapshot, screen, goTo }: { snapshot: Snapshot; screen: Screen; goTo(screen: Screen): void }) {
  const { ui } = TEXTS[snapshot.settings.language];
  const buttons: [WindowAction, string, string][] = [
    ['minimise', ui.minimise, WINDOW_ICONS.minimise],
    ['maximise', snapshot.maximised ? ui.restore : ui.maximise, snapshot.maximised ? WINDOW_ICONS.restore : WINDOW_ICONS.maximise],
    ['close', ui.close, WINDOW_ICONS.close],
  ];
  return (
    <header class={`title-bar on-${snapshot.platform}`}>
      <div class="brand">MoodleBot</div>
      {snapshot.settings.setupDone && (
        <nav class="tabs">
          {(['home', 'history', 'settings'] as const).map((name) => (
            <button key={name} aria-current={name === screen ? 'page' : undefined} onClick={() => goTo(name)}>
              {ui[name]}
            </button>
          ))}
        </nav>
      )}
      {snapshot.platform !== 'darwin' && (
        <div class="window-buttons">
          {buttons.map(([action, label, path]) => (
            <button key={action} class={`window-${action}`} aria-label={label} title={label} onClick={() => void bridge.windowAction(action)}>
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path d={path} />
              </svg>
            </button>
          ))}
        </div>
      )}
    </header>
  );
}

function StatusBar({ snapshot, entries, openPalette }: { snapshot: Snapshot; entries: HistoryEntry[]; openPalette: AppState['openPalette'] }) {
  const { ui } = TEXTS[snapshot.settings.language];
  const { language, service } = snapshot.settings;
  const today = entries.filter((entry) => new Date(entry.at).toDateString() === new Date().toDateString());
  const tokens = today.reduce((sum, entry) => sum + entry.inputTokens + entry.outputTokens, 0);
  let moodle = ui.moodleLoggedIn;
  if (!snapshot.site || snapshot.problem?.kind === 'login-expired') moodle = ui.moodleLoggedOut;
  else if (snapshot.problem?.kind === 'offline') moodle = ui.moodleOffline;
  else if (snapshot.status === 'connecting') moodle = ui.moodleConnecting;
  else if (snapshot.status === 'listening' || snapshot.status === 'thinking') moodle = ui.moodleConnected;
  return (
    <footer class="status-bar">
      <span>
        Moodle <b>{moodle}</b>
      </span>
      {snapshot.settings.host === 'cloudflare' && <b>{ui.hosts.cloudflare}</b>}
      <button class="status-model" onClick={() => openPalette('models')} title={ui.chooseModel}>
        {findService(service).label} <b>{currentModel(snapshot) ?? ui.noModelChosen}</b>
      </button>
      <span>
        <b>{formatNumber(today.length, language)}</b> {ui.answersToday(today.length)}
      </span>
      <span class="status-tokens">
        <b>{formatNumber(tokens, language)}</b> {ui.tokensToday}
      </span>
      <button class="status-actions" onClick={() => openPalette('actions')}>
        {ui.allActions} <kbd>Ctrl K</kbd>
      </button>
    </footer>
  );
}

function App({ first, firstEntries }: { first: Snapshot; firstEntries: HistoryEntry[] }) {
  const [snapshot, setSnapshot] = useState(first);
  const [entries, setEntries] = useState(firstEntries);
  const [screen, setScreen] = useState<Screen>('home');
  const [group, setGroup] = useState<SettingsGroup | null>(null);
  const [palette, setPalette] = useState<'actions' | 'models' | null>(null);
  const { settings } = snapshot;
  const { ui } = TEXTS[settings.language];

  useEffect(() => {
    bridge.onSnapshot(setSnapshot);
    // A new array each time, so the list redraws after every answer.
    bridge.onHistory((changed) => setEntries([...changed]));
    // The bot may have answered between the first reading and the moment these listeners were added.
    void bridge.snapshot().then(setSnapshot);
    void bridge.history().then(setEntries);
  }, []);

  useEffect(() => {
    const preference = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = settings.theme === 'system' ? (preference.matches ? 'dark' : 'light') : settings.theme;
    };
    apply();
    document.documentElement.dataset.ink = settings.ink;
    document.documentElement.lang = settings.language;
    preference.addEventListener('change', apply);
    return () => preference.removeEventListener('change', apply);
  }, [settings.theme, settings.ink, settings.language]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!settings.setupDone || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        // Drawn at once, so that letters typed right after the shortcut reach the search field.
        flushSync(() => setPalette((open) => (open ? null : 'actions')));
      }
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [settings.setupDone]);

  const state: AppState = {
    snapshot,
    entries,
    goTo(next, nextGroup) {
      setScreen(next);
      setGroup(nextGroup ?? null);
    },
    openPalette: setPalette,
  };

  return (
    <AppContext.Provider value={state}>
      <TitleBar snapshot={snapshot} screen={screen} goTo={state.goTo} />
      <main key={settings.setupDone ? screen : 'wizard'} class="page">
        {!settings.setupDone ? <Wizard /> : screen === 'home' ? <Home /> : screen === 'history' ? <History /> : <Settings group={group} />}
      </main>
      {settings.setupDone && <StatusBar snapshot={snapshot} entries={entries} openPalette={setPalette} />}
      {snapshot.update && settings.setupDone && (
        <div class="update" role="status">
          <span>{ui.updateReady(snapshot.update.version)}</span>
          <button class="link" onClick={() => void bridge.openPage('update')}>
            {ui.download}
          </button>
          <button class="quiet" onClick={() => void bridge.dismissUpdate()}>
            {ui.later}
          </button>
        </div>
      )}
      {palette && <Palette key={palette} mode={palette} onClose={() => setPalette(null)} />}
    </AppContext.Provider>
  );
}

void Promise.all([bridge.snapshot(), bridge.history()]).then(([snapshot, entries]) => {
  render(<App first={snapshot} firstEntries={entries} />, document.getElementById('app')!);
});
