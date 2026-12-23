import { useState } from 'preact/hooks';
import type { Host, Problem } from '../shared/api.ts';
import { bridge, describeProblem, useApp, useTexts } from './context.ts';
import { Confirm } from './parts.tsx';

export function HostingForm() {
  const { snapshot } = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { settings, moving, hasHostCode } = snapshot;
  const [wanted, setWanted] = useState<Host>(settings.host);
  const [code, setCode] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [agreement, setAgreement] = useState<'needed' | 'asking' | 'given'>('needed');
  const asksCode = wanted === 'cloudflare' && (!hasHostCode || replacing);

  const move = async (host: Host) => {
    setProblem(null);
    const outcome = await bridge.moveTo(host, code);
    setProblem(outcome);
    if (outcome?.kind === 'host-code' || outcome?.kind === 'host-account') setReplacing(true);
    if (outcome) return;
    setCode('');
    setReplacing(false);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (wanted === 'cloudflare' && settings.host === 'pc' && agreement !== 'given') setAgreement('asking');
        else void move(wanted);
      }}
    >
      <fieldset class="services" disabled={moving}>
        <legend class="hidden">{ui.hostQuestion}</legend>
        {(['pc', 'cloudflare'] as const).map((host) => (
          <label key={host} class="service host">
            <input
              type="radio"
              name="host"
              checked={host === wanted}
              onChange={() => {
                setWanted(host);
                setProblem(null);
              }}
            />
            <span>
              {ui.hosts[host]} {host === 'cloudflare' && `(${ui.hostBeta})`}
              <span class="muted">{ui.hostHints[host]}</span>
            </span>
            <span class="muted">{host === settings.host && ui.hostCurrent}</span>
          </label>
        ))}
      </fieldset>

      {asksCode && (
        <>
          <ol class="steps">
            <li>
              <button type="button" class="link" onClick={() => void bridge.openPage('host-code')}>
                {ui.hostOpen}
              </button>{' '}
              {ui.hostOpenRest}
            </li>
            <li>{ui.hostCreate}</li>
            <li>{ui.hostPaste}</li>
          </ol>
          <label class="field">
            <span>{ui.hostCode}</span>
            <input
              type="password"
              class="code"
              autocomplete="off"
              spellcheck={false}
              value={code}
              placeholder={ui.hostCodePlaceholder}
              aria-invalid={problem?.kind === 'host-code'}
              onInput={(event) => setCode(event.currentTarget.value)}
            />
          </label>
        </>
      )}
      {(wanted !== settings.host || asksCode) && (
        <div class="row">
          <button type="submit" class="primary" disabled={moving || (asksCode && !code.trim())}>
            {moving ? ui.hostMoving : wanted === settings.host ? ui.hostSaveCode : ui.hostMove[wanted]}
          </button>
          {moving && <span class="muted">{ui.hostMovingHint}</span>}
        </div>
      )}
      {settings.host === 'cloudflare' && wanted === 'cloudflare' && !replacing && (
        <p class="muted">
          {ui.hostSynced}{' '}
          <button type="button" class="link" onClick={() => setReplacing(true)}>
            {ui.hostReplaceCode}
          </button>
        </p>
      )}
      {settings.host === 'pc' && wanted === 'pc' && hasHostCode && !moving && (
        <p class="muted">
          {ui.hostCodeKept}{' '}
          <button type="button" class="link" onClick={() => void bridge.openPage('host-codes')}>
            {ui.hostCancelCode}
          </button>
        </p>
      )}
      {agreement === 'asking' && (
        <Confirm
          title={ui.hostAgreeTitle}
          text={ui.hostAgreeText}
          label={ui.hostAgree}
          harmless
          onConfirm={() => {
            setAgreement('given');
            void move('cloudflare');
          }}
          onClose={() => setAgreement((current) => (current === 'asking' ? 'needed' : current))}
        />
      )}
      <p class="result bad" role="alert">
        {problem && describeProblem(texts, problem)}
      </p>
    </form>
  );
}
