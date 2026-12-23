import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_SYSTEM_PROMPT } from '../shared/defaults.ts';
import { isValidTrigger } from '../core/commands.ts';
import type { Ink, Problem, Settings as SettingsShape, Theme } from '../shared/api.ts';
import type { Language } from '../shared/texts.ts';
import { AiForm } from './ai-form.tsx';
import { bridge, describeProblem, useApp, useTexts, type SettingsGroup } from './context.ts';
import { HostingForm } from './hosting.tsx';
import { Confirm, Notice } from './parts.tsx';

const save = (changes: Partial<SettingsShape>) => void bridge.changeSettings(changes);

function Group({ id, title, children }: { id: SettingsGroup; title: string; children: ComponentChildren }) {
  return (
    <section class="group" id={`group-${id}`} aria-labelledby={`title-${id}`}>
      <h2 id={`title-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

function Switch({ name, label, hint }: { name: 'startWithSystem' | 'closeToTray' | 'thinkLess' | 'usePublicHost' | 'keepHistory' | 'checkUpdates'; label: string; hint?: string }) {
  const { settings } = useApp().snapshot;
  return (
    <label class="switch">
      <input type="checkbox" role="switch" checked={settings[name]} onChange={(event) => save({ [name]: event.currentTarget.checked })} />
      <span class="switch-text">
        {label}
        {hint && <span class="muted">{hint}</span>}
      </span>
    </label>
  );
}

function Choice<Value extends string>({ label, value, options, onChoose }: { label: string; value: Value; options: [Value, string][]; onChoose(value: Value): void }) {
  return (
    <fieldset class="field choice">
      <legend>{label}</legend>
      <div class="segments">
        {options.map(([id, text]) => (
          <label key={id}>
            <input type="radio" name={label} checked={id === value} onChange={() => onChoose(id)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function NumberField({ label, unit, hint, value, low, high, onSave }: { label: string; unit: string; hint: string; value: number; low: number; high: number; onSave(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const wanted = Math.min(high, Math.max(low, Math.round(Number(draft) || low)));
    setDraft(String(wanted));
    if (wanted !== value) onSave(wanted);
  };
  return (
    <label class="field">
      <span>{label}</span>
      <span class="row">
        <input type="number" class="short" min={low} max={high} value={draft} onInput={(event) => setDraft(event.currentTarget.value)} onBlur={commit} onKeyDown={(event) => event.key === 'Enter' && commit()} />
        {unit}
      </span>
      <span class="muted">{hint}</span>
    </label>
  );
}

function MoodleGroup() {
  const { snapshot } = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { site, loginOpen, settings } = snapshot;
  const [address, setAddress] = useState(settings.moodleAddress);
  const [problem, setProblem] = useState<Problem | null>(null);
  return (
    <Group id="moodle" title={ui.groupMoodle}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void bridge.logIn(address).then(setProblem);
        }}
      >
        <label class="field">
          <span>{ui.moodleAddress}</span>
          <input type="text" inputMode="url" value={address} placeholder={ui.moodleAddressExample} onInput={(event) => setAddress(event.currentTarget.value)} />
          <span class="muted">{site ? ui.loggedInAt(site.wwwroot) : ui.moodleAddressHint}</span>
        </label>
        <button type="submit" class={site ? 'secondary' : 'primary'} disabled={loginOpen || !address.trim()}>
          {loginOpen ? ui.waitingLogin : site ? ui.logInAgain : ui.logIn}
        </button>
        {problem && (
          <p class="result bad" role="alert">
            {describeProblem(texts, problem)}
          </p>
        )}
        {site?.mode === 'session' && <p class="muted">{ui.cookieMode}</p>}
      </form>
    </Group>
  );
}

function BehaviourGroup() {
  const { settings } = useApp().snapshot;
  const { ui } = useTexts();
  const [trigger, setTrigger] = useState(settings.trigger);
  const valid = isValidTrigger(trigger);
  return (
    <Group id="behaviour" title={ui.groupBehaviour}>
      <label class="field">
        <span>{ui.trigger}</span>
        <input
          type="text"
          class="short code"
          maxLength={20}
          value={trigger}
          aria-invalid={!valid}
          onInput={(event) => setTrigger(event.currentTarget.value)}
          onBlur={() => valid && trigger !== settings.trigger && save({ trigger })}
        />
        <span class={valid ? 'muted' : 'bad'}>{valid ? ui.triggerHint : ui.triggerInvalid}</span>
      </label>
      <NumberField label={ui.pollSeconds} unit={ui.pollUnit} hint={ui.pollHint} value={settings.pollSeconds} low={3} high={3600} onSave={(pollSeconds) => save({ pollSeconds })} />
      <NumberField label={ui.contextLength} unit={ui.contextUnit} hint={ui.contextHint} value={settings.contextLength} low={0} high={100} onSave={(contextLength) => save({ contextLength })} />
      <Switch name="startWithSystem" label={ui.startWithSystem} />
      <Switch name="closeToTray" label={ui.closeToTray} hint={ui.closeToTrayHint} />
      <Switch name="usePublicHost" label={ui.publicFiles} hint={ui.publicFilesHint} />
    </Group>
  );
}

function PromptField() {
  const { settings } = useApp().snapshot;
  const { ui } = useTexts();
  const [prompt, setPrompt] = useState(settings.systemPrompt);
  return (
    <label class="field">
      <span>{ui.systemPrompt}</span>
      <textarea rows={5} value={prompt} onInput={(event) => setPrompt(event.currentTarget.value)} onBlur={() => prompt !== settings.systemPrompt && save({ systemPrompt: prompt })} />
      <span class="row">
        <span class="muted">{ui.systemPromptHint}</span>
        {prompt !== DEFAULT_SYSTEM_PROMPT && (
          <button
            type="button"
            class="link"
            onClick={() => {
              setPrompt(DEFAULT_SYSTEM_PROMPT);
              save({ systemPrompt: DEFAULT_SYSTEM_PROMPT });
            }}
          >
            {ui.resetPrompt}
          </button>
        )}
      </span>
    </label>
  );
}

export function Settings({ group }: { group: SettingsGroup | null }) {
  const { snapshot } = useApp();
  const { ui } = useTexts();
  const { settings } = snapshot;
  const [asking, setAsking] = useState<'clear' | 'delete' | null>(null);
  const [undeleted, setUndeleted] = useState(false);
  const deleteAll = async (force: boolean) => setUndeleted((await bridge.deleteEverything(force)) !== null);
  const groups: [SettingsGroup, string][] = [
    ['moodle', ui.groupMoodle],
    ['ai', ui.groupAi],
    ['hosting', ui.groupHosting],
    ['behaviour', ui.groupBehaviour],
    ['appearance', ui.groupAppearance],
    ['privacy', ui.groupPrivacy],
  ];
  const [visible, setVisible] = useState<SettingsGroup>(group ?? 'moodle');
  const show = (id: SettingsGroup) => document.getElementById(`group-${id}`)?.scrollIntoView({ block: 'start' });
  useEffect(() => {
    if (group) show(group);
  }, [group]);

  const markVisible = (page: HTMLElement) => {
    const atEnd = page.scrollTop + page.clientHeight >= page.scrollHeight - 2;
    const passed = groups.filter(([id]) => document.getElementById(`group-${id}`)!.offsetTop <= page.scrollTop + page.clientHeight / 3);
    setVisible(atEnd && page.scrollTop > 0 ? 'privacy' : (passed.at(-1)?.[0] ?? 'moodle'));
  };

  return (
    <div
      class="sheet scrolled"
      ref={(sheet) => {
        const page = sheet?.parentElement;
        if (page) page.onscroll = () => markVisible(page);
      }}
    >
      <nav class="margin-nav" aria-label={ui.settings}>
        {groups.map(([id, title]) => (
          <button key={id} aria-current={id === visible ? 'true' : undefined} onClick={() => show(id)}>
            {title}
          </button>
        ))}
      </nav>
      <MoodleGroup />
      <Group id="ai" title={ui.groupAi}>
        <AiForm />
        {settings.service === 'gemini' && <Switch name="thinkLess" label={ui.thinkLess} hint={ui.thinkLessHint} />}
        <PromptField />
      </Group>
      <Group id="hosting" title={ui.groupHosting}>
        <HostingForm />
      </Group>
      <BehaviourGroup />
      <Group id="appearance" title={ui.groupAppearance}>
        <Choice<Theme>
          label={ui.theme}
          value={settings.theme}
          options={[
            ['dark', ui.dark],
            ['light', ui.light],
            ['system', ui.system],
          ]}
          onChoose={(theme) => save({ theme })}
        />
        <Choice<Ink>
          label={ui.ink}
          value={settings.ink}
          options={(['blue', 'green', 'turquoise', 'orange'] as const).map((ink) => [ink, ui.inks[ink]])}
          onChoose={(ink) => save({ ink })}
        />
        <Choice<Language>
          label={ui.language}
          value={settings.language}
          options={[
            ['en', 'English'],
            ['ro', 'Română'],
          ]}
          onChoose={(language) => save({ language })}
        />
      </Group>
      <Group id="privacy" title={ui.groupPrivacy}>
        <p>{ui.privacyText}</p>
        <Switch name="keepHistory" label={ui.keepHistory} hint={ui.keepHistoryHint} />
        <Switch name="checkUpdates" label={ui.checkUpdates} hint={ui.checkUpdatesHint} />
        <div class="row">
          <button class="secondary" onClick={() => setAsking('clear')}>
            {ui.clearHistory}
          </button>
          <button class="secondary bad" onClick={() => setAsking('delete')}>
            {ui.deleteAll}
          </button>
        </div>
        {undeleted && <Notice action={{ label: ui.deleteAnyway, run: () => void deleteAll(true) }}>{ui.deleteHostWarning}</Notice>}
        <p class="muted">{ui.version(snapshot.version)}</p>
      </Group>
      {asking === 'clear' && <Confirm title={ui.clearQuestion} text={ui.clearText} label={ui.clearConfirm} onConfirm={() => void bridge.clearHistory()} onClose={() => setAsking(null)} />}
      {asking === 'delete' && <Confirm title={ui.deleteAllQuestion} text={ui.deleteAllText} label={ui.deleteConfirm} onConfirm={() => void deleteAll(false)} onClose={() => setAsking(null)}>
          <p>{ui.revokeText}</p>
          <ul class="steps">
            {snapshot.site?.mode === 'token' && (
              <li>
                <button class="link" onClick={() => void bridge.openPage('moodle-keys')}>
                  {ui.revokeMoodle}
                </button>{' '}
                {ui.revokeMoodleRest}
              </li>
            )}
            {snapshot.hasHostCode && (
              <li>
                <button class="link" onClick={() => void bridge.openPage('host-codes')}>
                  {ui.revokeCloudflare}
                </button>{' '}
                {ui.revokeCloudflareRest}
              </li>
            )}
            {snapshot.savedKeys.includes(snapshot.settings.service) && snapshot.settings.service !== 'compatible' && (
              <li>
                <button class="link" onClick={() => void bridge.openPage('service', snapshot.settings.service)}>
                  {ui.revokeAi}
                </button>
              </li>
            )}
          </ul>
        </Confirm>}
    </div>
  );
}
