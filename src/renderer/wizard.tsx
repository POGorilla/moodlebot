import { useEffect, useState } from 'preact/hooks';
import type { Problem } from '../shared/api.ts';
import { AiForm } from './ai-form.tsx';
import { bridge, currentModel, describeProblem, useApp, useTexts } from './context.ts';
import { Exchange, Notice } from './parts.tsx';
import { PenLine } from './pen.tsx';

function MoodleStep() {
  const { snapshot } = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const [address, setAddress] = useState(snapshot.settings.moodleAddress);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [searching, setSearching] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setProblem(null);
        setSearching(true);
        void bridge.logIn(address).then((outcome) => {
          setSearching(false);
          setProblem(outcome);
        });
      }}
    >
      <p>{ui.wizardMoodleText}</p>
      <label class="field">
        <span>{ui.moodleAddress}</span>
        <input type="text" inputMode="url" value={address} placeholder={ui.moodleAddressExample} autofocus={!address} onInput={(event) => setAddress(event.currentTarget.value)} />
        <span class="muted">{ui.moodleAddressHint}</span>
      </label>
      <button type="submit" class="primary" disabled={searching || !address.trim()} autofocus={Boolean(snapshot.settings.moodleAddress)}>
        {searching ? ui.waitingLogin : ui.logIn}
      </button>
      <p class="result bad" role="alert">
        {problem && describeProblem(texts, problem)}
      </p>
    </form>
  );
}

function TestStep({ onWorks }: { onWorks(): void }) {
  const { snapshot, entries, goTo } = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { trigger } = snapshot.settings;
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const answer = sentAt === null ? undefined : entries.find((entry) => entry.at >= sentAt);
  const works = answer !== undefined && answer.problem === null;
  const shown = problem ?? (sentAt !== null ? snapshot.problem : null);
  const waiting = sentAt !== null && !answer && !shown;

  useEffect(() => {
    if (works) onWorks();
  }, [works]);

  const send = async () => {
    setProblem(null);
    setSentAt(Date.now());
    setProblem(await bridge.sendTest());
  };

  if (works) {
    return (
      <div class="success">
        <svg class="tick" viewBox="0 0 96 72" aria-hidden="true">
          <path pathLength={1} d="M6 40c8 4 16 14 22 26C40 38 60 16 90 5" />
        </svg>
        <h1>{ui.testDone}</h1>
        <p>{ui.testDoneText(trigger)}</p>
        <Exchange entry={answer} isNew />
        <div class="row">
          <button class="primary" autofocus onClick={() => void bridge.changeSettings({ setupDone: true })}>
            {ui.finish}
          </button>
          <button
            class="secondary"
            onClick={() => {
              goTo('settings', 'hosting');
              void bridge.changeSettings({ setupDone: true });
            }}
          >
            {ui.keepRunning}
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <p>{ui.wizardTestText(trigger)}</p>
      <button class="primary" disabled={waiting} onClick={() => void send()}>
        {waiting ? ui.testWaiting : ui.sendTest}
      </button>
      {shown && (
        <Notice action={shown.kind === 'no-self-chat' ? { label: ui.openMoodleChat, run: () => void bridge.openPage('moodle-messages') } : undefined}>
          {describeProblem(texts, shown)}
        </Notice>
      )}
      {answer && <Exchange entry={answer} isNew />}
    </>
  );
}

export function Wizard() {
  const { snapshot } = useApp();
  const { ui } = useTexts();
  const loggedIn = snapshot.site !== null;
  const hasAi = Boolean(currentModel(snapshot));
  const [step, setStep] = useState(loggedIn ? (hasAi ? 3 : 2) : 1);
  const [works, setWorks] = useState(false);
  useEffect(() => {
    if (loggedIn && step === 1) setStep(2);
    if (!loggedIn) setStep(1);
  }, [loggedIn]);

  const title = [ui.wizardMoodle, ui.wizardAi, ui.wizardTest][step - 1];
  return (
    <div class="sheet wizard">
      <div class="wizard-progress" data-step={step}>
        <PenLine status={step === 3 ? snapshot.status : snapshot.loginOpen ? 'connecting' : 'stopped'} />
      </div>
      <aside class="wizard-step">{ui.step(step)}</aside>
      <section key={step} class="wizard-body">
        {!works && <h1>{title}</h1>}
        {step === 1 && <MoodleStep />}
        {step === 2 && (
          <>
            <p>{ui.wizardAiText}</p>
            <AiForm />
          </>
        )}
        {step === 3 && <TestStep onWorks={() => setWorks(true)} />}
        {step > 1 && !works && (
          <div class="row wizard-nav">
            <button class="secondary" onClick={() => setStep(step - 1)}>
              {ui.back}
            </button>
            {step === 2 && (
              <button class="primary" disabled={!hasAi} onClick={() => setStep(3)}>
                {ui.next}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
