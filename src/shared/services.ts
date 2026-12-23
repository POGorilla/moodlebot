export type ProviderId = 'gemini' | 'groq' | 'openrouter' | 'ollama' | 'openai' | 'anthropic' | 'compatible';

export interface Service {
  id: ProviderId;
  label: string;
  /** 'tier' has limits, 'some' means that only part of its models are free. */
  free: 'always' | 'tier' | 'some' | 'no' | 'unknown';
  needsKey: boolean;
  /** Where to get a key, or the program itself for Ollama. */
  page: string | null;
  /** Chosen after the first successful key test, when the service offers a matching model. */
  suggestedModel: RegExp | null;
}

/** Free tiers checked in the services' own documentation in December 2026. Their limits change often, so none are stated. */
export const SERVICES: Service[] = [
  { id: 'gemini', label: 'Google Gemini', free: 'tier', needsKey: true, page: 'https://aistudio.google.com/apikey', suggestedModel: /^gemini-flash-latest$|^gemini-[\d.]+-flash$/ },
  { id: 'groq', label: 'Groq', free: 'tier', needsKey: true, page: 'https://console.groq.com/keys', suggestedModel: /gpt-oss|llama/ },
  { id: 'openrouter', label: 'OpenRouter', free: 'some', needsKey: true, page: 'https://openrouter.ai/settings/keys', suggestedModel: /:free$/ },
  { id: 'ollama', label: 'Ollama', free: 'always', needsKey: false, page: 'https://ollama.com/download', suggestedModel: null },
  { id: 'openai', label: 'OpenAI', free: 'no', needsKey: true, page: 'https://platform.openai.com/api-keys', suggestedModel: /^gpt-[\d.]+$/ },
  { id: 'anthropic', label: 'Anthropic Claude', free: 'no', needsKey: true, page: 'https://platform.claude.com/settings/keys', suggestedModel: /^claude-opus-5-6$/ },
  { id: 'compatible', label: 'OpenAI-compatible', free: 'unknown', needsKey: false, page: null, suggestedModel: null },
];

export const findService = (id: ProviderId): Service => SERVICES.find((service) => service.id === id)!;
