import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { createProvider } from '../src/core/providers.ts';

type Route = (url: string, init: RequestInit) => { status?: number; body: unknown };

function serve(route: Route): void {
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { status = 200, body } = route(url, init);
    return new Response(JSON.stringify(body), { status });
  });
}

afterEach(() => mock.restoreAll());

test('a wrong OpenRouter key is refused although its model list is public', async () => {
  serve((url) =>
    url.endsWith('/key') ? { status: 401, body: { error: { message: 'No auth' } } } : { body: { data: [{ id: 'a/paid' }, { id: 'z/open:free' }] } },
  );
  const provider = createProvider({ id: 'openrouter', apiKey: 'wrong' });
  await assert.rejects(provider.checkKey(), /key was refused/);
  assert.deepEqual(await provider.listModels(), ['z/open:free', 'a/paid']);
});

test('Gemini gets the question, the history and the file, and its thoughts stay out of the answer', async () => {
  let sent: { contents: { role: string; parts: object[] }[] } | undefined;
  serve((_url, init) => {
    sent = JSON.parse(init.body as string);
    return {
      body: {
        candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'Da.' }] } }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 },
      },
    };
  });
  const answer = await createProvider({ id: 'gemini', apiKey: 'k' }).answer('gemini-x', 'Be brief.', [
    { role: 'user', text: 'a' },
    { role: 'assistant', text: 'b' },
    { role: 'user', text: 'c', attachments: [{ name: 'x.pdf', mimeType: 'application/pdf', bytes: Buffer.from('pdf') }] },
  ]);
  assert.deepEqual(answer, { text: 'Da.', inputTokens: 7, outputTokens: 2 });
  assert.deepEqual(sent!.contents.map((turn) => turn.role), ['user', 'model', 'user']);
  assert.deepEqual(sent!.contents[2]!.parts, [{ inlineData: { mimeType: 'application/pdf', data: 'cGRm' } }, { text: 'c' }]);
});

test('a reached limit is explained in plain words', async () => {
  serve(() => ({ status: 429, body: { error: { message: 'Rate limit' } } }));
  await assert.rejects(createProvider({ id: 'groq', apiKey: 'k' }).answer('m', 's', [{ role: 'user', text: 'x' }]), /limit was reached/);
});

test('an error that repeats part of the key does not pass it on', async () => {
  serve(() => ({ status: 401, body: { error: { message: 'Incorrect API key provided: sk-ab**yz' } } }));
  await assert.rejects(createProvider({ id: 'openai', apiKey: 'k' }).checkKey(), (error: Error) => !error.message.includes('sk-ab'));
});

const QUESTION = [{ role: 'user' as const, text: 'x' }];
const overloaded = { status: 503, body: { error: { message: 'The model is overloaded.' } } };
const geminiSays = (text: string) => ({ body: { candidates: [{ content: { parts: [{ text }] } }] } });

test('a short overload is not noticed', async () => {
  let calls = 0;
  serve(() => (++calls < 3 ? overloaded : geminiSays('Da.')));
  const answer = await createProvider({ id: 'gemini', apiKey: 'k', retryWaitsMs: [1, 1] }).answer('gemini-flash-latest', 's', QUESTION);
  assert.equal(answer.text, 'Da.');
  assert.equal(answer.standIn, undefined);
});

test('another Gemini model answers during a long overload, and is named', async () => {
  const listed = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3-flash'].map((name) => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] }));
  serve((url) => (url.includes('pageSize') ? { body: { models: listed } } : url.includes('flash-lite') ? geminiSays('Da.') : overloaded));
  const answer = await createProvider({ id: 'gemini', apiKey: 'k', retryWaitsMs: [1] }).answer('gemini-flash-latest', 's', QUESTION);
  assert.equal(answer.standIn, 'gemini-flash-lite-latest');
});

test('when every model is overloaded, the message says so with the error number', async () => {
  serve((url) => (url.includes('pageSize') ? { body: { models: [] } } : overloaded));
  await assert.rejects(createProvider({ id: 'gemini', apiKey: 'k', retryWaitsMs: [1] }).answer('gemini-flash-latest', 's', QUESTION), /error 503/);
});

test('an older Gemini model that cannot think less still answers', async () => {
  const configs: unknown[] = [];
  serve((_url, init) => {
    const { generationConfig } = JSON.parse(init.body as string);
    configs.push(generationConfig);
    return generationConfig ? { status: 400, body: { error: { message: 'Thinking level is not supported for this model.' } } } : geminiSays('Da.');
  });
  const answer = await createProvider({ id: 'gemini', apiKey: 'k', thinkLess: true }).answer('gemini-2', 's', QUESTION);
  assert.equal(answer.text, 'Da.');
  assert.deepEqual(configs, [{ thinkingConfig: { thinkingLevel: 'low' } }, undefined]);
});

test('a key that a service repeats in its error never reaches the chat', async () => {
  const apiKey = 'secret-key-1234567890';
  serve(() => ({ status: 400, body: { error: { message: `Key ${apiKey} may not use this model.` } } }));
  for (const id of ['gemini', 'openai', 'groq', 'openrouter', 'anthropic'] as const) {
    const problem = await createProvider({ id, apiKey, retryWaitsMs: [] })
      .answer('m', 's', [{ role: 'user', text: 'q' }])
      .catch((error: unknown) => error);
    assert.match(String(problem), /may not use this model/, id);
    assert.doesNotMatch(JSON.stringify(problem) + String(problem), /secret-key/, id);
  }
});

test('a key is not sent without https, except on the local network', () => {
  const open = (baseUrl: string) => () => createProvider({ id: 'compatible', apiKey: 'k', baseUrl });
  for (const address of ['http://ai.example/v1', 'http://8.8.8.8/v1', 'http://[2001:db8::1]/v1']) assert.throws(open(address), { kind: 'ai-not-secure' }, address);
  for (const address of ['https://ai.example/v1', 'http://localhost:1234/v1', 'http://192.168.1.5:8080/v1', 'http://server:8080/v1']) assert.doesNotThrow(open(address), address);
});
