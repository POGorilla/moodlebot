import Anthropic from '@anthropic-ai/sdk';
import type { ProviderId } from '../shared/services.ts';
import { TEXTS, type AiErrorKind } from '../shared/texts.ts';

const ANSWER_TIMEOUT_MS = 180_000;
const LIST_TIMEOUT_MS = 20_000;
const MAX_ANSWER_TOKENS = 16_000;
const RETRY_WAITS_MS = [1500, 4000];

export interface ProviderSettings {
  id: ProviderId;
  apiKey: string;
  /** Only for 'compatible', the address of any OpenAI-style service. */
  baseUrl?: string;
  retryWaitsMs?: number[];
  /** Only Gemini has one setting for this that works across its models. */
  thinkLess?: boolean;
}

export interface Attachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  attachments?: Attachment[];
}

export interface Answer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** Set when the chosen model was overloaded and this one answered. */
  standIn?: string;
}

export interface ImageAnswer {
  bytes: Uint8Array;
  mimeType: string;
}

export interface AiProvider {
  readonly label: string;
  /** Throws when the key is wrong. Costs nothing. */
  checkKey(): Promise<void>;
  /** Free models come first where a service mixes them with paid ones. */
  listModels(): Promise<string[]>;
  answer(model: string, systemPrompt: string, turns: Turn[]): Promise<Answer>;
  createImage?(prompt: string): Promise<ImageAnswer>;
}

export class AiError extends Error {
  readonly kind: AiErrorKind;
  readonly detail: string;
  constructor(kind: AiErrorKind, detail = '') {
    super(TEXTS.en.errors[kind](detail));
    this.name = 'AiError';
    this.kind = kind;
    this.detail = detail;
  }
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];
const isImage = (mimeType: string): mimeType is ImageType => IMAGE_TYPES.includes(mimeType as ImageType);

/** Moodle labels many source files as octet-stream, so the bytes decide whether a file is text. */
function readAsText(file: Attachment): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
    if (!text.includes('\0')) return `File "${file.name}":\n\n${text}`;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw new AiError('ai-unreadable-file', file.name);
}

function explainStatus(status: number, message: string): AiError {
  const detail = message.slice(0, 200).replace(/\.$/, '');
  // OpenAI repeats part of the key in this message, so its text is left out.
  if (status === 401) return new AiError('ai-key');
  if (status === 402) return new AiError('ai-credit');
  if (status === 403) return new AiError('ai-forbidden', detail);
  if (status === 404) return new AiError('ai-model');
  if (status === 429) return new AiError('ai-limit');
  if (status >= 500) return new AiError('ai-down', String(status));
  return new AiError('ai-refused', detail);
}

/** Some services repeat the key in their error text, which ends up in the chat. */
function hideKey(detail: string, apiKey: string): string {
  // Anything shorter is no real key and could be part of a word.
  return apiKey.length >= 8 ? detail.replaceAll(apiKey, '[key]') : detail;
}

/** Home and school networks often have no https. */
const isLocalNetwork = (host: string) => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[(::1|f[cde])|[^.:[]+$)|\.local$/i.test(host);

async function callJson<T>(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    const timedOut = (error as Error).name === 'TimeoutError';
    if (timedOut) throw new AiError('ai-timeout');
    if (new URL(url).hostname === 'localhost') throw new AiError('ai-local-offline');
    throw new AiError('ai-offline');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (!response.ok) throw explainStatus(response.status, '');
    throw new AiError('ai-address');
  }
  if (!response.ok) {
    const problem = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { message?: string } | string } | null;
    const apiKey = headers['x-goog-api-key'] ?? headers.Authorization?.replace('Bearer ', '') ?? '';
    const detail = hideKey(typeof problem?.error === 'string' ? problem.error : (problem?.error?.message ?? ''), apiKey);
    // Gemini reports a wrong key as 400 instead of 401.
    if (response.status === 400 && /api key not valid/i.test(detail)) throw explainStatus(401, '');
    throw explainStatus(response.status, detail);
  }
  return parsed as T;
}

/** Services are often overloaded for only a few seconds. */
async function retryWhenDown<T>(waitsMs: number[], request: () => Promise<T>): Promise<T> {
  for (const waitMs of waitsMs) {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof AiError) || error.kind !== 'ai-down') throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return request();
}

function requireText(text: string, reason: string | undefined): string {
  if (text.trim()) return text;
  throw new AiError('ai-empty', reason);
}

function createGemini(apiKey: string, retryWaitsMs: number[], thinkLess: boolean): AiProvider {
  const root = 'https://generativelanguage.googleapis.com/v1beta';
  const headers = { 'x-goog-api-key': apiKey };

  const listAll = async () => {
    const names: string[] = [];
    let pageToken = '';
    do {
      const page = await callJson<{
        models?: { name: string; supportedGenerationMethods?: string[] }[];
        nextPageToken?: string;
      }>(`${root}/models?pageSize=1000${pageToken && `&pageToken=${encodeURIComponent(pageToken)}`}`, headers, undefined, LIST_TIMEOUT_MS);
      for (const model of page.models ?? []) {
        if (model.supportedGenerationMethods?.includes('generateContent')) names.push(model.name.replace(/^models\//, ''));
      }
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return names;
  };
  const makesImages = (name: string) => /image|banana/i.test(name);

  const findStandIns = async (busyModel: string) => {
    const names = await listAll();
    const newestFlash = names.filter((name) => /^gemini-[\d.]+-flash$/.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    return ['gemini-flash-lite-latest', ...newestFlash].filter((name) => names.includes(name) && name !== busyModel).slice(0, 2);
  };

  return {
    label: 'Google Gemini',
    checkKey: async () => void (await listAll()),
    listModels: async () => (await listAll()).filter((name) => !makesImages(name) && !/tts|embedding/i.test(name)),
    async answer(model, systemPrompt, turns) {
      const askModel = async (name: string, quick = thinkLess): Promise<Answer> => {
        const reply = await callJson<{
          candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
          promptFeedback?: { blockReason?: string };
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
        }>(
          `${root}/models/${encodeURIComponent(name)}:generateContent`,
          headers,
          {
            systemInstruction: { parts: [{ text: systemPrompt }] },
            ...(quick && { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } }),
            contents: turns.map((turn) => ({
              role: turn.role === 'user' ? 'user' : 'model',
              parts: [
                ...(turn.attachments ?? []).map((file) =>
                  isImage(file.mimeType) || file.mimeType === 'application/pdf'
                    ? { inlineData: { mimeType: file.mimeType, data: base64(file.bytes) } }
                    : { text: readAsText(file) },
                ),
                { text: turn.text },
              ],
            })),
          },
          ANSWER_TIMEOUT_MS,
        ).catch((error: unknown) => {
          // Models before Gemini 3 and some small ones do not know this option.
          if (quick && error instanceof AiError && error.kind === 'ai-refused' && /thinking/i.test(error.detail)) return null;
          throw error;
        });
        if (!reply) return askModel(name, false);
        const [candidate] = reply.candidates ?? [];
        const text = (candidate?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('');
        return {
          text: requireText(text, reply.promptFeedback?.blockReason ?? candidate?.finishReason),
          inputTokens: reply.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: (reply.usageMetadata?.candidatesTokenCount ?? 0) + (reply.usageMetadata?.thoughtsTokenCount ?? 0),
        };
      };

      try {
        return await retryWhenDown(retryWaitsMs, () => askModel(model));
      } catch (error) {
        if (!(error instanceof AiError) || error.kind !== 'ai-down') throw error;
        for (const standIn of await findStandIns(model)) {
          try {
            return { ...(await askModel(standIn)), standIn };
          } catch (standInError) {
            if (!(standInError instanceof AiError)) throw standInError;
          }
        }
        throw error;
      }
    },
    async createImage(prompt) {
      const model = (await listAll()).find(makesImages);
      if (!model) throw new AiError('ai-no-images');
      const reply = await callJson<{
        steps?: { type: string; content?: { type: string; data?: string; mime_type?: string }[] }[];
      }>(
        `${root}/interactions`,
        { ...headers, 'Api-Revision': '2026-05-20' },
        { model, input: [{ type: 'text', text: prompt }], store: false },
        ANSWER_TIMEOUT_MS,
      );
      const image = (reply.steps ?? [])
        .filter((step) => step.type === 'model_output')
        .flatMap((step) => step.content ?? [])
        .find((part) => part.type === 'image' && part.data);
      if (!image?.data) throw new AiError('ai-empty');
      return { bytes: Buffer.from(image.data, 'base64'), mimeType: image.mime_type ?? 'image/png' };
    },
  };
}

function createOpenAiStyle(id: ProviderId, label: string, baseUrl: string, apiKey: string, retryWaitsMs: number[]): AiProvider {
  const root = baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const listAll = async () => {
    const list = await callJson<{ data?: { id: string }[] }>(`${root}/models`, headers, undefined, LIST_TIMEOUT_MS);
    return (list.data ?? []).map((model) => model.id);
  };

  const provider: AiProvider = {
    label,
    async checkKey() {
      // OpenRouter shows its model list to anyone, so only this address proves that the key works.
      if (id === 'openrouter') await callJson(`${root}/key`, headers, undefined, LIST_TIMEOUT_MS);
      else await listAll();
    },
    async listModels() {
      const names = await listAll();
      // These lists mix every kind of model and do not say which ones can chat.
      const chatModels = names.filter((name) => !/embed|tts|whisper|gpt-image|audio|realtime|transcribe|moderation|dall-e|sora|instruct$/.test(name));
      const isFree = (name: string) => Number(name.endsWith(':free'));
      return chatModels.sort((a, b) => isFree(b) - isFree(a) || a.localeCompare(b));
    },
    async answer(model, systemPrompt, turns) {
      const reply = await retryWhenDown(retryWaitsMs, () => callJson<{
        choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      }>(
        `${root}/chat/completions`,
        headers,
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            ...turns.map((turn) => ({
              role: turn.role,
              content: turn.attachments?.length
                ? [
                    ...turn.attachments.map((file) => {
                      const dataUrl = `data:${file.mimeType};base64,${base64(file.bytes)}`;
                      if (isImage(file.mimeType)) return { type: 'image_url', image_url: { url: dataUrl } };
                      if (file.mimeType === 'application/pdf') return { type: 'file', file: { filename: file.name, file_data: dataUrl } };
                      return { type: 'text', text: readAsText(file) };
                    }),
                    { type: 'text', text: turn.text },
                  ]
                : turn.text,
            })),
          ],
        },
        ANSWER_TIMEOUT_MS,
      ));
      const [choice] = reply.choices ?? [];
      return {
        text: requireText(choice?.message?.content || choice?.message?.refusal || '', choice?.finish_reason),
        inputTokens: reply.usage?.prompt_tokens ?? 0,
        outputTokens: reply.usage?.completion_tokens ?? 0,
      };
    },
  };

  if (id === 'openai') {
    provider.createImage = async (prompt) => {
      const model = (await listAll()).filter((name) => /^gpt-image/.test(name)).sort().at(-1);
      if (!model) throw new AiError('ai-no-images');
      const reply = await callJson<{ data?: { b64_json?: string }[] }>(`${root}/images/generations`, headers, { model, prompt }, ANSWER_TIMEOUT_MS);
      const encoded = reply.data?.[0]?.b64_json;
      if (!encoded) throw new AiError('ai-empty');
      return { bytes: Buffer.from(encoded, 'base64'), mimeType: 'image/png' };
    };
  }
  return provider;
}

function explainAnthropicError(error: unknown, apiKey: string): unknown {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('ai-timeout');
  if (error instanceof Anthropic.APIConnectionError) {
    return new AiError('ai-offline');
  }
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    const body = error.error as { error?: { message?: string } } | undefined;
    return explainStatus(error.status, hideKey(body?.error?.message ?? '', apiKey));
  }
  return error;
}

function createAnthropic(apiKey: string): AiProvider {
  // authToken is cleared so that an Anthropic login on this PC is never used instead of the pasted key.
  const client = new Anthropic({ apiKey, authToken: null, timeout: ANSWER_TIMEOUT_MS, maxRetries: 1 });

  const toBlock = (file: Attachment): Anthropic.ContentBlockParam => {
    if (isImage(file.mimeType)) {
      return { type: 'image', source: { type: 'base64', media_type: file.mimeType, data: base64(file.bytes) } };
    }
    if (file.mimeType === 'application/pdf') {
      return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64(file.bytes) } };
    }
    return { type: 'text', text: readAsText(file) };
  };

  const listAll = async () => {
    try {
      const names: string[] = [];
      for await (const model of client.models.list()) names.push(model.id);
      return names;
    } catch (error) {
      throw explainAnthropicError(error, apiKey);
    }
  };

  return {
    label: 'Anthropic Claude',
    checkKey: async () => void (await listAll()),
    listModels: listAll,
    async answer(model, systemPrompt, turns) {
      try {
        const reply = await client.messages.create({
          model,
          max_tokens: MAX_ANSWER_TOKENS,
          system: systemPrompt,
          messages: turns.map((turn) => ({
            role: turn.role,
            content: [...(turn.attachments ?? []).map(toBlock), { type: 'text', text: turn.text }],
          })),
        });
        if (reply.stop_reason === 'refusal') throw new AiError('ai-declined');
        const text = reply.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
        return {
          text: requireText(text, reply.stop_reason ?? undefined),
          inputTokens: reply.usage.input_tokens,
          outputTokens: reply.usage.output_tokens,
        };
      } catch (error) {
        throw explainAnthropicError(error, apiKey);
      }
    },
  };
}

export function createProvider(settings: ProviderSettings): AiProvider {
  const { retryWaitsMs = RETRY_WAITS_MS } = settings;
  switch (settings.id) {
    case 'gemini':
      return createGemini(settings.apiKey, retryWaitsMs, settings.thinkLess ?? false);
    case 'openai':
      return createOpenAiStyle('openai', 'OpenAI', 'https://api.openai.com/v1', settings.apiKey, retryWaitsMs);
    case 'groq':
      return createOpenAiStyle('groq', 'Groq', 'https://api.groq.com/openai/v1', settings.apiKey, retryWaitsMs);
    case 'openrouter':
      return createOpenAiStyle('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', settings.apiKey, retryWaitsMs);
    case 'ollama':
      return createOpenAiStyle('ollama', 'Ollama', 'http://localhost:11434/v1', '', retryWaitsMs);
    case 'anthropic':
      return createAnthropic(settings.apiKey);
    case 'compatible':
      if (!settings.baseUrl || !URL.canParse(settings.baseUrl)) throw new AiError('ai-address');
      if (settings.apiKey && new URL(settings.baseUrl).protocol !== 'https:' && !isLocalNetwork(new URL(settings.baseUrl).hostname)) throw new AiError('ai-not-secure');
      return createOpenAiStyle('compatible', new URL(settings.baseUrl).host, settings.baseUrl, settings.apiKey, retryWaitsMs);
  }
}
