import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Problem } from '../shared/api.ts';
import { bridge, currentModel, describeProblem, isRunning, useApp, useTexts } from './context.ts';

interface Action {
  label: string;
  run(): void;
  isModel?: boolean;
  isCurrent?: boolean;
}

export function Palette({ mode, onClose }: { mode: 'actions' | 'models'; onClose(): void }) {
  const app = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { snapshot } = app;
  const { settings } = snapshot;
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [models, setModels] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useLayoutEffect(() => dialog.current!.showModal(), []);
  useEffect(() => {
    if (mode !== 'models') return;
    void bridge.models().then((loaded) => {
      setModels(loaded.models);
      setProblem(loaded.problem);
    });
  }, [mode]);

  const actions = useMemo((): Action[] => {
    if (mode === 'models') {
      return (models ?? []).map((model) => ({
        label: model,
        isModel: true,
        isCurrent: model === currentModel(snapshot),
        run: () => void bridge.changeSettings({ models: { ...settings.models, [settings.service]: model } }),
      }));
    }
    const running = isRunning(snapshot);
    const dark = document.documentElement.dataset.theme === 'dark';
    return [
      { label: running ? ui.pause : ui.start, run: () => void (running ? bridge.pause() : bridge.start()) },
      ...(running ? [{ label: ui.actionNew, run: () => void bridge.newConversation() }] : []),
      { label: ui.chooseModel, run: () => app.openPalette('models') },
      { label: ui.home, run: () => app.goTo('home') },
      { label: ui.history, run: () => app.goTo('history') },
      { label: ui.settings, run: () => app.goTo('settings') },
      { label: ui.openAiSettings, run: () => app.goTo('settings', 'ai') },
      { label: ui.openHosting, run: () => app.goTo('settings', 'hosting') },
      { label: ui.openMoodleChat, run: () => void bridge.openPage('moodle-messages') },
      { label: ui.logInAgain, run: () => void bridge.logIn(settings.moodleAddress) },
      { label: ui.actionTheme, run: () => void bridge.changeSettings({ theme: dark ? 'light' : 'dark' }) },
    ];
  }, [mode, models, snapshot]);

  const simplify = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const matching = actions.filter((action) => simplify(action.label).includes(simplify(query.trim())));
  const choose = (action: Action | undefined) => {
    if (!action) return;
    onClose();
    action.run();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(matching[active]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + matching.length) % (matching.length || 1);
      setActive(next);
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    }
  };
  const label = mode === 'models' ? ui.typeModel : ui.typeAction;

  return (
    <dialog ref={dialog} class="palette" aria-label={label} onClose={onClose} onClick={(event) => event.target === dialog.current && dialog.current?.close()}>
      <input
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={matching.length ? `action-${active}` : undefined}
        placeholder={label}
        aria-label={label}
        value={query}
        autofocus
        onInput={(event) => {
          setQuery(event.currentTarget.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul id="palette-list" role="listbox" ref={list} aria-label={label}>
        {matching.map((action, index) => (
          <li
            key={action.label}
            id={`action-${index}`}
            role="option"
            aria-selected={index === active}
            class={action.isModel ? 'code' : ''}
            onMouseMove={() => setActive(index)}
            onClick={() => choose(action)}
          >
            {action.label}
            {action.isCurrent && <span class="current-mark" aria-hidden="true" />}
          </li>
        ))}
      </ul>
      {mode === 'models' && models === null && <p class="palette-message muted">{ui.loadingModels}</p>}
      {problem && <p class="palette-message bad">{describeProblem(texts, problem)}</p>}
      {matching.length === 0 && !problem && !(mode === 'models' && models === null) && <p class="palette-message muted">{ui.nothingFound}</p>}
    </dialog>
  );
}
