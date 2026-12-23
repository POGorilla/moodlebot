import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Cloudflare, CODE_PAGE, findCode } from '../src/main/cloudflare.ts';
import { MockCloudflare } from './mock-cloudflare.ts';

const SECRETS = { MOODLE_TOKEN: 'moodle-secret', AI_KEY: 'ai-secret', ACCESS_KEY: 'access-secret' };

function answer(status: number, body: object): void {
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(body), { status }));
}

const refuse = (status: number, code: number, message: string) => answer(status, { success: false, errors: [{ code, message }] });

afterEach(() => mock.restoreAll());

test('the Cloudflare page asks for one permission only', () => {
  assert.equal(new URL(CODE_PAGE).searchParams.get('permissionGroupKeys'), '[{"key":"workers_scripts","type":"edit"}]');
});

test('the code is found when the whole example command is pasted', () => {
  const code = 'cfut_AbC-123_xyz';
  assert.equal(findCode(`curl "https://api.cloudflare.com/client/v4/user/tokens/verify" \\\n--header "Authorization: Bearer ${code}"`), code);
  assert.equal(findCode(` ${code}\r\n`), code);
  assert.equal(findCode(' older-format-code '), 'older-format-code');
});

test('an unknown code, a code without an account and a missing permission are told apart', async () => {
  const cloudflare = new Cloudflare();
  refuse(403, 9109, 'Invalid access token');
  await assert.rejects(cloudflare.findAccount('code'), { kind: 'host-code', detail: 'accounts: Invalid access token, 9109' });
  answer(200, { success: true, result: [] });
  await assert.rejects(cloudflare.findAccount('code'), { kind: 'host-account' });
  refuse(403, 10000, 'Authentication error');
  await assert.rejects(cloudflare.upload('code', 'account-number', 'script', SECRETS), { kind: 'host-refused', detail: 'subdomain: Authentication error, 10000' });
});

test('a new account gets its address before the bot is uploaded', async () => {
  const mockCloudflare = await new MockCloudflare().start();
  try {
    const hosting = await new Cloudflare(mockCloudflare.address).upload('good-code', 'acc', 'script', SECRETS);
    assert.equal(mockCloudflare.hasBot, true);
    assert.equal(hosting.accountId, 'acc');
  } finally {
    mockCloudflare.stop();
  }
});
