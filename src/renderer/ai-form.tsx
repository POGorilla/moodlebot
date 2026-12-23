import { useState } from 'preact/hooks';
import type { Problem } from '../shared/api.ts';
import { findService, SERVICES, type ProviderId } from '../shared/services.ts';
import { bridge, currentModel, describeProblem, useApp, useTexts } from './context.ts';

export function AiForm() {
  const { snapshot, openPalette } = useApp();
  const texts = useTexts();
  const { ui } = texts;
  const { settings, savedKeys } = snapshot;
  const [selected, setSelected] = useState<ProviderId>(settings.service);
  const [key, setKey] = useState('');
  const [address, setAddress] = useState(settings.serviceAddress);
  const [testing, setTesting] = useState(false);
  const [outcome, setOutcome] = useState<Problem | 'works' | 'missing' | null>(null);
  const service = findService(selected);
  const hasKey = savedKeys.includes(selected);
  const model = currentModel(snapshot);
  const inUse = selected === settings.service && Boolean(model);

  const select = (id: ProviderId) => {
    setSelected(id);
    setKey('');
    setOutcome(null);
    // A service that was set up before can be used again without another test.
    if (settings.models[id] && (savedKeys.includes(id) || !findService(id).needsKey)) void bridge.changeSettings({ service: id });
  };

  const test = async (event: Event) => {
    event.preventDefault();
    if (service.needsKey && !key.trim() && !hasKey) return setOutcome('missing');
    setTesting(true);
    setOutcome(null);
    const problem = await bridge.saveKey(selected, key, address);
    setTesting(false);
    setOutcome(problem ?? 'works');
    if (!problem) setKey('');
  };

  return (
    <form class="ai-form" onSubmit={(event) => void test(event)}>
      <fieldset class="services">
        <legend class="hidden">{ui.service}</legend>
        {SERVICES.map((option) => (
          <label key={option.id} class="service">
            <input type="radio" name="service" checked={option.id === selected} onChange={() => select(option.id)} />
            <span>{option.label}</span>
            <span class="muted">{{ always: ui.alwaysFree, tier: ui.free, some: ui.someFree, no: ui.paid, unknown: '' }[option.free]}</span>
          </label>
        ))}
      </fieldset>
      <p class="muted note">
        {ui.freeNotes[selected]}
      </p>

      {selected === 'compatible' && (
        <label class="field">
          <span>{ui.serviceAddress}</span>
          <input type="url" class="code" value={address} placeholder="http://localhost:1234/v1" onInput={(event) => setAddress(event.currentTarget.value)} />
        </label>
      )}
      {selected !== 'ollama' && (
        <label class="field">
          <span>{ui.apiKey}</span>
          <input
            type="password"
            class="code"
            autocomplete="off"
            spellcheck={false}
            value={key}
            placeholder={hasKey ? ui.keySaved : ui.keyPlaceholder}
            aria-invalid={outcome !== null && outcome !== 'works'}
            onInput={(event) => {
              setKey(event.currentTarget.value);
              setOutcome(null);
            }}
          />
        </label>
      )}
      <div class="row">
        <button type="submit" class={inUse ? 'secondary' : 'primary'} disabled={testing}>
          {testing ? ui.testing : ui.testKey}
        </button>
        {service.page && (
          <button type="button" class="link" onClick={() => void bridge.openPage('service', selected)}>
            {selected === 'ollama' ? ui.getOllama : ui.getKey}
          </button>
        )}
      </div>
      <p class={outcome === 'works' ? 'result good' : 'result bad'} role="status">
        {outcome === 'works' ? ui.keyWorks : outcome === 'missing' ? ui.keyMissing : outcome ? describeProblem(texts, outcome) : ''}
      </p>

      {inUse && (
        <div class="field">
          <span>{ui.model}</span>
          <div class="row">
            <code class="model-name">{model}</code>
            <button type="button" class="link" onClick={() => openPalette('models')}>
              {ui.change}
            </button>
          </div>
        </div>
      )}
      {!snapshot.safeStorage && <p class="bad">{ui.weakStorage}</p>}
    </form>
  );
}
