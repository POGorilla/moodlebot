import { useRef } from 'preact/hooks';
import type { Problem, Snapshot } from '../shared/api.ts';
import type { Texts } from '../shared/texts.ts';
import { bridge, describeProblem, formatTime, isRunning, useApp, useTexts, type AppState } from './context.ts';
import { Empty, Exchange, Notice } from './parts.tsx';
import { PenLine } from './pen.tsx';

const SHOWN_ON_HOME = 30;

function headline(snapshot: Snapshot, { ui }: Texts): { title: string; text: string } {
  const { status, problem, settings } = snapshot;
  if (problem?.kind === 'offline') return { title: ui.offlineTitle, text: ui.retrying };
  if (problem?.kind.startsWith('host-')) return { title: ui.hostProblemTitle, text: '' };
  if (problem?.kind === 'login-expired') return { title: ui.expiredTitle, text: ui.expiredText };
  switch (status) {
    case 'stopped':
      return { title: ui.stoppedTitle, text: ui.stoppedText };
    case 'connecting':
      return { title: ui.connectingTitle, text: ui.connectingText };
    case 'listening':
      return { title: ui.listeningTitle, text: ui.listeningText(settings.trigger) };
    case 'thinking':
      return { title: ui.thinkingTitle, text: ui.thinkingText };
    case 'error':
      return { title: ui.errorTitle, text: '' };
  }
}

function fixFor(problem: Problem, { ui }: Texts, app: AppState): { label: string; run(): void } | undefined {
  switch (problem.kind) {
    case 'login-expired':
    case 'login-cancelled':
    case 'login-invalid':
      return { label: ui.logIn, run: () => void bridge.logIn(app.snapshot.settings.moodleAddress) };
    case 'no-self-chat':
      return { label: ui.openMoodleChat, run: () => void bridge.openPage('moodle-messages') };
    case 'ai-key':
    case 'ai-forbidden':
      return { label: ui.changeKey, run: () => app.goTo('settings', 'ai') };
    case 'ai-model':
    case 'ai-limit':
    case 'ai-down':
      return { label: ui.chooseModel, run: () => app.openPalette('models') };
    case 'ai-credit':
    case 'ai-address':
    case 'ai-local-offline':
      return { label: ui.openAiSettings, run: () => app.goTo('settings', 'ai') };
    case 'host-code':
    case 'host-account':
    case 'host-missing':
    case 'host-refused':
    case 'host-local-ai':
      return { label: ui.openHosting, run: () => app.goTo('settings', 'hosting') };
    default:
      return undefined;
  }
}

export function Home() {
  const app = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { snapshot, entries } = app;
  const running = isRunning(snapshot);
  const { title, text } = headline(snapshot, texts);
  const recent = entries.slice(-SHOWN_ON_HOME).reverse();
  const opened = useRef(Date.now());

  // A failed answer does not stop the bot, but one that needs the user's help is worth showing at the top.
  const lastProblem = entries.at(-1)?.problem;
  const shown = snapshot.problem ?? (lastProblem?.startsWith('ai-') && snapshot.status === 'listening' ? { kind: lastProblem, detail: '' } : null);
  const fix = shown ? fixFor(shown, texts, app) : undefined;
  const needsLogin = snapshot.problem?.kind === 'login-expired';

  return (
    <div class="sheet">
      <section class="hero">
        <PenLine status={snapshot.status} />
        <div class="hero-text">
          <h1 class={snapshot.status === 'error' ? 'bad' : ''} aria-live="polite">
            {title}
          </h1>
          {text && (
            <p class="muted">
              {text} {snapshot.settings.host === 'cloudflare' && snapshot.status === 'listening' && ui.hostedText}{' '}
              {running && snapshot.status !== 'connecting' && snapshot.problem === null && (
                <button class="link" onClick={() => void bridge.openPage('moodle-messages')}>
                  {ui.openMoodleChat}
                </button>
              )}
            </p>
          )}
        </div>
        {needsLogin && fix ? (
          <button class="control" disabled={snapshot.loginOpen} onClick={fix.run}>
            {snapshot.loginOpen ? ui.waitingLogin : fix.label}
          </button>
        ) : (
          <button class={running ? 'control running' : 'control'} onClick={() => void (running ? bridge.pause() : bridge.start())}>
            {snapshot.status === 'connecting' ? ui.cancel : running ? ui.pause : snapshot.status === 'error' ? ui.tryAgain : ui.start}
          </button>
        )}
      </section>

      {shown && !needsLogin && (snapshot.problem || fix) && <Notice action={fix}>{describeProblem(texts, shown)}</Notice>}

      {snapshot.pending && (
        <article class="exchange pending arriving" key="pending">
          <aside>
            <b>{formatTime(snapshot.pending.at, snapshot.settings.language)}</b>
            {ui.writing}
          </aside>
          <h3>{snapshot.pending.question}</h3>
        </article>
      )}
      {recent.map((entry) => (
        <Exchange key={entry.id} entry={entry} isNew={entry.at > opened.current} />
      ))}
      {recent.length === 0 && !snapshot.pending && (
        <Empty title={ui.emptyHome}>{running ? ui.emptyHomeText(snapshot.settings.trigger) : ui.emptyHomeStopped}</Empty>
      )}
    </div>
  );
}
