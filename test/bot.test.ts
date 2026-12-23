import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Bot, parseFileAnswer, type BotStatus, type Exchange } from '../src/core/bot.ts';
import { connectWithToken, decodeLaunchToken, findSite, SelfChat } from '../src/core/moodle.ts';
import { AiError, type AiProvider, type Turn } from '../src/core/providers.ts';
import { readMessageLog, writeFileSafely } from '../src/core/disk.ts';
import { MessageLog } from '../src/core/state.ts';
import { MockMoodle, TOKEN } from './mock-moodle.ts';

let moodle: MockMoodle;
let folder: string;
let asked: Turn[][];
let reply: (turns: Turn[]) => string;
let exchanges: Exchange[];
let statuses: BotStatus[];

const provider: AiProvider = {
  label: 'Mock AI',
  checkKey: async () => {},
  listModels: async () => ['small-1', 'large-1', 'large-2'],
  async answer(_model, _systemPrompt, turns) {
    asked.push(turns);
    return { text: reply(turns), inputTokens: 3, outputTokens: 5 };
  },
};

function createBot(): Bot {
  const logPath = path.join(folder, 'log.json');
  return new Bot(
    () => SelfChat.open(connectWithToken(moodle.wwwroot, TOKEN)),
    provider,
    new MessageLog(readMessageLog(logPath), (state) => writeFileSafely(logPath, JSON.stringify(state))),
    { trigger: '!', pollSeconds: 3, contextLength: 2, systemPrompt: 'Be brief.', model: 'small-1', filesFolder: path.join(folder, 'files'), language: 'en', usePublicHost: false },
    {
      onStatus: (status) => statuses.push(status),
      onQuestion: () => {},
      onExchange: (exchange) => exchanges.push(exchange),
      onModelChange: () => {},
    },
    5,
  );
}

async function startedBot(): Promise<Bot> {
  const bot = createBot();
  await bot.poll();
  return bot;
}

beforeEach(async () => {
  moodle = await new MockMoodle().start();
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'moodlebot-test-'));
  asked = [];
  exchanges = [];
  statuses = [];
  reply = (turns) => `Answer to ${turns.at(-1)!.text}`;
});

afterEach(() => {
  moodle.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

test('old messages are ignored on the first start and new ones are answered in order', async () => {
  moodle.userWrites('<p>!old question</p>');
  const bot = await startedBot();
  moodle.userWrites('<p>!first</p>');
  moodle.userWrites('<p>just a note</p>');
  moodle.userWrites('<p>!second</p>');
  await bot.poll();
  assert.deepEqual(moodle.replies, ['<p>\u{1F916} Answer to first</p>', '<p>\u{1F916} Answer to second</p>']);
  assert.deepEqual([...moodle.conversationsUsed], ['7']);
});

test('the bot never answers itself, even when the AI answer starts with the trigger', async () => {
  reply = () => '!help';
  const bot = await startedBot();
  moodle.userWrites('!go');
  for (let round = 0; round < 4; round++) await bot.poll();
  assert.equal(moodle.replies.length, 1);
  assert.equal(asked.length, 1);
});

test('a message is not answered twice after a restart, and one sent in between is answered', async () => {
  const bot = await startedBot();
  moodle.userWrites('!one');
  await bot.poll();
  moodle.userWrites('!two');
  const restarted = createBot();
  await restarted.poll();
  await restarted.poll();
  assert.deepEqual(asked.map((turns) => turns.at(-1)!.text), ['one', 'two']);
});

test('messages written during a pause stay unanswered', async () => {
  const bot = await startedBot();
  moodle.userWrites('!stop');
  await bot.poll();
  moodle.userWrites('!during the pause');
  const resumed = createBot();
  await resumed.poll();
  moodle.userWrites('!after');
  await resumed.poll();
  assert.deepEqual(asked.map((turns) => turns.at(-1)!.text), ['after']);
});

test('a backlog longer than one page is read completely', async () => {
  const bot = await startedBot();
  for (let index = 0; index < 45; index++) moodle.userWrites(`!q${index}`);
  await bot.poll();
  assert.deepEqual(asked.map((turns) => turns.at(-1)!.text), Array.from({ length: 45 }, (_, index) => `q${index}`));
});

test('a reply that arrived although Moodle reported an error is not posted again', async () => {
  const bot = await startedBot();
  moodle.userWrites('!hello');
  moodle.loseSendAnswers = 1;
  await bot.poll();
  await bot.poll();
  assert.equal(moodle.replies.length, 1);
});

test('an answer cancelled by quitting is not posted, and the question is answered after the next start', async () => {
  const bot = await startedBot();
  reply = () => {
    bot.shutDown();
    return 'too late';
  };
  moodle.userWrites('!slow');
  await bot.run();
  assert.equal(moodle.replies.length, 0);
  reply = () => 'in time';
  await createBot().poll();
  assert.deepEqual(moodle.replies, ['<p>\u{1F916} in time</p>']);
});

test('context is kept up to the limit and cleared by !new', async () => {
  const bot = await startedBot();
  for (const question of ['a', 'b', 'c', 'd']) moodle.userWrites(`!${question}`);
  await bot.poll();
  assert.deepEqual(asked[3]!.map((turn) => turn.text), ['b', 'Answer to b', 'c', 'Answer to c', 'd']);
  moodle.userWrites('!new');
  moodle.userWrites('!e');
  await bot.poll();
  assert.deepEqual(asked[4]!.map((turn) => turn.text), ['e']);
});

test('an AI failure is reported in the chat and the bot goes on', async () => {
  const bot = await startedBot();
  reply = () => {
    throw new AiError('ai-limit');
  };
  moodle.userWrites('!x');
  await bot.poll();
  assert.match(moodle.replies[0]!, /did not work\. The AI limit was reached\./);
  assert.equal(exchanges[0]!.problem, 'ai-limit');
  reply = () => 'fine';
  moodle.userWrites('!y');
  await bot.poll();
  assert.match(moodle.replies[1]!, /fine/);
});

test('!model lists, switches by unique part and explains unclear names', async () => {
  const bot = await startedBot();
  for (const text of ['!model', '!model large', '!model large-2', '!model nothing', '!status']) moodle.userWrites(text);
  await bot.poll();
  const [list, unclear, switched, unknown, status] = moodle.replies as [string, string, string, string, string];
  assert.match(list, /small-1.*large-1.*large-2/s);
  assert.match(unclear, /More than one/);
  assert.match(switched, /Now using <code>large-2/);
  assert.match(unknown, /No model matches/);
  assert.match(status, /Mock AI, model large-2/);
});

test('!file uploads to Moodle and posts a link without a token', async () => {
  reply = () => 'FILENAME: list.csv\n```csv\na,b\n1,2\n```';
  const bot = await startedBot();
  moodle.userWrites('!file a table');
  await bot.poll();
  assert.match(moodle.replies[0]!, /href="http:\/\/127[^"]+\/pluginfile\.php\/9\/user\/private\/MoodleBot\/list-\d{17}\.csv"/);
  assert.doesNotMatch(moodle.replies.join(''), new RegExp(TOKEN));
  assert.equal([...moodle.files.values()][0]!.toString(), 'a,b\n1,2');
});

test('files are saved on the computer when Moodle refuses them or the quota is full', async () => {
  const bot = await startedBot();
  moodle.uploadsAllowed = false;
  moodle.userWrites('!file one');
  await bot.poll();
  moodle.uploadsAllowed = true;
  moodle.quota = 3;
  moodle.userWrites('!file two');
  await createBot().poll();
  assert.equal(moodle.files.size, 0);
  assert.equal(fs.readdirSync(path.join(folder, 'files')).length, 2);
  for (const text of moodle.replies) assert.match(text, /on your computer, in Documents/);
});

test('an answer longer than four parts becomes a file', async () => {
  reply = () => Array.from({ length: 40 }, () => 'cuvânt '.repeat(70)).join('\n\n');
  const bot = await startedBot();
  moodle.userWrites('!long');
  await bot.poll();
  assert.equal(moodle.replies.length, 1);
  assert.match(moodle.replies[0]!, /too long for the chat.*answer-\d+\.md/s);
});

test('files linked from the same Moodle reach the AI, and other sites get no token', async () => {
  moodle.files.set('/9/course/notes 1.py', Buffer.from('print("ș")'));
  const bot = await startedBot();
  moodle.userWrites(`!explain <a href="${moodle.wwwroot}/pluginfile.php/9/course/notes%201.py?forcedownload=1">notes</a> https://example.com/pluginfile.php/1/x`);
  await bot.poll();
  const attachments = asked[0]!.at(-1)!.attachments!;
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0]!.name, 'notes 1.py');
  assert.equal(Buffer.from(attachments[0]!.bytes).toString(), 'print("ș")');
  const chat = await SelfChat.open(connectWithToken(moodle.wwwroot, TOKEN));
  await assert.rejects(chat.download('https://example.com/pluginfile.php/1/x'), /not on your Moodle/);
  assert.equal(chat.isFileLink(`${moodle.wwwroot}.evil.com/pluginfile.php/1/x`), false);
});

test('a conversation that is not the self-chat is refused', async () => {
  moodle.selfChatType = 1;
  await assert.rejects(createBot().poll(), /someone else/);
  assert.equal(moodle.conversationsUsed.size, 0);
});

test('an expired login stops the bot with an error', async () => {
  moodle.tokenValid = false;
  await createBot().run();
  assert.deepEqual(statuses, ['connecting', 'error']);
});

test('the bot recovers after Moodle was offline, and pause ends it', { timeout: 20_000 }, async () => {
  moodle.failNextRequests = 1;
  const bot = createBot();
  const finished = bot.run();
  while (statuses.at(-1) !== 'listening') await new Promise((resolve) => setTimeout(resolve, 50));
  bot.pause();
  await finished;
  assert.deepEqual(statuses, ['connecting', 'error', 'listening', 'stopped']);
});

test('the site is found behind a yearly redirect', async () => {
  const site = await findSite(new URL(moodle.wwwroot).origin);
  assert.equal(site.wwwroot, moodle.wwwroot);
});

test('the site is found from any of its pages, even when they redirect to a separate login site', async () => {
  const { fetch: realFetch } = globalThis;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const reply = new Response(
      url === 'https://moodle.example.edu/2026/lib/ajax/service-nologin.php'
        ? JSON.stringify([{ error: false, data: { wwwroot: 'https://moodle.example.edu/2026', sitename: 'M', enablemobilewebservice: 1 } }])
        : '<html>',
    );
    Object.defineProperty(reply, 'url', { value: url.includes('/lib/ajax/') ? url : 'https://login.example.com/oauth2/authorize' });
    return reply;
  };
  try {
    for (const pasted of ['https://moodle.example.edu/2026/my/courses.php', 'moodle.example.edu/2026/', ' https://moodle.example.edu/2026/course/view.php?id=5#section-2 ']) {
      assert.equal((await findSite(pasted.trim())).wwwroot, 'https://moodle.example.edu/2026', pasted);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a login answer is accepted only with the right signature', () => {
  const wwwroot = 'https://moodle.example.edu/2026';
  const link = (signature: string) => `moodlemobile://token=${Buffer.from(`${signature}:::abc123:::private`).toString('base64')}`;
  // md5 of "https://moodle.example.edu/2026" followed by "pass"
  const signature = '2d209687746553ad3a408c425319c5c1';
  assert.equal(decodeLaunchToken(link(signature), wwwroot, 'pass'), 'abc123');
  assert.throws(() => decodeLaunchToken(link('0'.repeat(32)), wwwroot, 'pass'), /invalid login answer/);
});

test('file answers work with and without a name or code fence', () => {
  assert.deepEqual(parseFileAnswer('FILENAME: `a.py`\nx = 1\n'), { name: 'a.py', contents: 'x = 1\n' });
  assert.deepEqual(parseFileAnswer('# Title'), { name: 'answer.md', contents: '# Title' });
});

test('one connection serves every check and reply, and losing it is not noticed', async () => {
  const bot = await startedBot();
  moodle.userWrites('!one');
  await bot.poll();
  await bot.poll();
  assert.equal(moodle.connections, 1);
  moodle.userWrites('!two');
  moodle.dropConnections();
  await bot.poll();
  assert.equal(moodle.replies.length, 2);
});

test('a Moodle site without https is refused, because the login could be read on the way', async () => {
  const { fetch: realFetch } = globalThis;
  globalThis.fetch = async (input) => {
    const reply = new Response(JSON.stringify([{ error: false, data: { wwwroot: 'http://moodle.example', sitename: 'M', enablemobilewebservice: 1 } }]));
    Object.defineProperty(reply, 'url', { value: String(input) });
    return reply;
  };
  try {
    await assert.rejects(findSite('http://moodle.example'), { kind: 'not-secure' });
  } finally {
    globalThis.fetch = realFetch;
  }
});
