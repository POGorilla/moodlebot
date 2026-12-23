// Drives the built app like a new user and saves a picture of every screen. Usage: node test/app.ts <folder for pictures> [screens|trouble|hosting]
// The parts do not depend on each other, so they can run at the same time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import electronPath from 'electron';
import { MockAi } from './mock-ai.ts';
import { MockCloudflare } from './mock-cloudflare.ts';
import { MockMoodle } from './mock-moodle.ts';

const pictures = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'moodlebot-pictures'));
fs.mkdirSync(pictures, { recursive: true });
const part = process.argv[3];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moodlebot-app-'));
const moodle = await new MockMoodle().start();
const ai = await new MockAi().start();
const cloudflare = await new MockCloudflare().start();
const consoleErrors: string[] = [];

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ executablePath: electronPath as unknown as string, args: ['.', `--user-data-dir=${profile}`, '--lang=en-GB'], env: { ...process.env, MOODLEBOT_MOCK_CLOUDFLARE: cloudflare.address } as Record<string, string> });
  const page = await app.firstWindow();
  page.on('console', (message) => message.type() === 'error' && consoleErrors.push(message.text()));
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  page.setDefaultTimeout(15_000);
  await page.waitForSelector('.page');
  return { app, page };
}

let { app, page } = await launch();

const resize = (width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => window.isVisible())!.setSize(size.width, size.height), { width, height });

async function picture(name: string): Promise<void> {
  await page.waitForTimeout(350);
  const clipped = await page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) problems.push('page is wider than the window');
    const scroller = document.querySelector('.page')!;
    if (scroller.scrollWidth > scroller.clientWidth) problems.push('content scrolls sideways');
    for (const element of document.querySelectorAll<HTMLElement>('button, .status-bar span, .segments span, .margin-nav button, h1, h2, legend')) {
      if (element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0 && getComputedStyle(element).display !== 'inline') problems.push(`cut off: ${element.textContent}`);
    }
    return problems;
  });
  if (clipped.length) console.log(`LAYOUT ${name}: ${clipped.join('; ')}`);
  await page.screenshot({ path: path.join(pictures, `${name}.png`) });
}

const change = (changes: object) => page.evaluate((given) => window.moodleBot.changeSettings(given), changes);
const tab = (index: number) => page.locator('.tabs button').nth(index).click();
async function waitForAnswers(count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while ((await page.evaluate(async () => (await window.moodleBot.history()).length)) < count) {
    assert.ok(Date.now() < deadline, `waited too long for ${count} answers`);
    await page.waitForTimeout(100);
  }
}

/** Requests that were under way get time to finish, because they are what could bring data back. */
async function assertNothingLeft(): Promise<void> {
  await page.waitForTimeout(4000);
  const left: string[] = [];
  for (const name of fs.readdirSync(profile, { recursive: true, encoding: 'utf8' })) {
    if (/^(secrets\.bin|history\.jsonl|messages\.json|running)$/.test(name)) left.push(name);
    const file = path.join(profile, name);
    let contents: string;
    try {
      contents = fs.readFileSync(file, 'latin1');
    } catch {
      // Folders, and files that Chromium keeps locked.
      continue;
    }
    for (const trace of ['mocktoken123', 'good-key', 'good-code', '0.1 + 0.2', 'being answered', 'open-large-2', new URL(moodle.wwwroot).host]) if (contents.includes(trace)) left.push(`${name} mentions ${trace}`);
  }
  assert.deepEqual(left, []);
  assert.equal(cloudflare.hasBot, false);
}

async function step(name: string, action: () => Promise<void>, onlyIn?: 'screens' | 'trouble' | 'hosting'): Promise<void> {
  if (part && onlyIn && part !== onlyIn) return;
  const began = Date.now();
  await action();
  console.log(`ok   ${name} (${((Date.now() - began) / 1000).toFixed(1)} s)`);
}

try {
  await step('setup: wrong address is explained', async () => {
    await page.fill('.wizard-body input', 'http://127.0.0.1:1');
    await page.click('.wizard-body .primary');
    await page.waitForSelector('.result.bad:not(:empty)');
    await picture('setup-1-error');
  });

  await step('setup: login window hands over the token', async () => {
    await page.fill('.wizard-body input', new URL(moodle.wwwroot).origin);
    const opened = app.waitForEvent('window');
    await page.click('.wizard-body .primary');
    await (await opened).click('text=Mock login');
    await page.waitForSelector('.services');
    await picture('setup-2');
  });

  await step('setup: a wrong key is refused, a good one is saved', async () => {
    await page.check('.service:last-child input');
    await page.fill('input[type=url]', ai.address);
    await page.fill('input[type=password]', 'bad-key');
    await page.click('.ai-form button[type=submit]');
    await page.waitForSelector('.result.bad:not(:empty)');
    await picture('setup-2-error');
    await page.fill('input[type=password]', 'good-key');
    await page.click('.ai-form button[type=submit]');
    await page.waitForSelector('.model-name');
    await page.click('.wizard-nav .primary');
  });

  await step('setup: the test question is answered in the chat', async () => {
    await picture('setup-3');
    await page.click('.wizard-body > .primary');
    await page.waitForSelector('.success');
    await page.waitForTimeout(500);
    await picture('setup-3-success');
    assert.equal(moodle.replies.length, 1);
    await page.click('.success .primary');
    await page.waitForSelector('.hero');
  });

  await step('answers, files and failures appear on Home', async () => {
    moodle.userWrites('!cum inversez un șir în C fără strrev?');
    moodle.userWrites("!file a one-page summary of Thévenin's theorem");
    moodle.userWrites('!what does 0.1 + 0.2 print in Python and why');
    moodle.userWrites('!compară stiva cu heap-ul într-un tabel');
    await waitForAnswers(5);
    ai.delayMs = 5000;
    moodle.userWrites('!explică-mi diferența dintre un proces și un fir de execuție');
    await page.waitForSelector('.pending');
    await picture('home-thinking-dark');
    await change({ theme: 'light' });
    await picture('home-thinking-light');
    await waitForAnswers(6);
    ai.delayMs = 0;
    await picture('home-listening-light');
    await change({ theme: 'dark' });
    await picture('home-listening-dark');
  }, 'screens');

  await step('every screen in both themes, languages and sizes', async () => {
    for (const theme of ['dark', 'light'] as const) {
      await change({ theme });
      await tab(1);
      await picture(`history-${theme}`);
      await tab(2);
      await picture(`settings-moodle-ai-${theme}`);
      for (const [index, name] of [[3, 'behaviour'], [5, 'privacy']] as const) {
        await page.locator('.margin-nav button').nth(index).click();
        await picture(`settings-${name}-${theme}`);
      }
      await page.keyboard.press('Control+k');
      await picture(`actions-${theme}`);
      await page.keyboard.press('Escape');
      await tab(0);
    }
    await change({ language: 'ro', theme: 'dark' });
    await resize(800, 560);
    await picture('ro-small-home');
    await tab(1);
    await page.fill('input[type=search]', 'sir');
    assert.equal(await page.locator('.exchange').count(), 1, 'search ignores Romanian accents');
    await picture('ro-small-history');
    await page.fill('input[type=search]', 'xyz');
    await picture('ro-small-no-matches');
    await tab(2);
    for (let index = 0; index < 6; index++) {
      await page.locator('.margin-nav button').nth(index).click();
      await picture(`ro-small-settings-${index}`);
    }
    await page.click('.group .secondary.bad');
    await picture('ro-small-delete-question');
    await page.keyboard.press('Escape');
    await resize(1120, 740);
    await change({ language: 'en' });
  }, 'screens');

  await step('models are chosen with the keyboard alone', async () => {
    await tab(0);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('model');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.palette li.code');
    await picture('models-dark');
    await page.keyboard.type('reason');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.status-model')!.textContent!.includes('reasoner-70b'));
  }, 'screens');

  await step('offline, refused key and expired login each offer a way out', async () => {
    ai.failWith = 429;
    moodle.userWrites('!încă o întrebare');
    await page.waitForSelector('.notice');
    await picture('home-ai-limit');
    ai.failWith = 0;
    moodle.failNextRequests = 1;
    await page.waitForSelector('.pen-error');
    await picture('home-offline');
    await page.waitForSelector('.pen-listening');
    moodle.tokenValid = false;
    await page.waitForSelector('.pen-error');
    await page.waitForSelector('.control:not(.running)');
    await picture('home-expired');
    await change({ theme: 'light' });
    await picture('home-expired-light');
    moodle.tokenValid = true;
    // The login window still has its cookie, so it closes by itself.
    await page.click('.control');
    await page.waitForSelector('.pen-listening');
  }, 'trouble');

  await step('the chat window shows an answer at once and keeps a draft', async () => {
    const opened = app.waitForEvent('window');
    await page.click('.hero .link');
    const chat = await opened;
    moodle.userWrites('!what does 0.1 + 0.2 print');
    await chat.waitForSelector('text=0.30000000000000004');
    await chat.fill('textarea', 'half a sentence');
    const answered = moodle.replies.length;
    moodle.userWrites('!salut');
    while (moodle.replies.length === answered) await page.waitForTimeout(100);
    await page.waitForTimeout(500);
    assert.equal(await chat.inputValue('textarea'), 'half a sentence');
    await chat.close();
  }, 'trouble');

  await step('pause and start again', async () => {
    await page.click('.control');
    await page.waitForSelector('.pen-stopped');
    await picture('home-stopped-light');
    await page.click('.control');
    await page.waitForSelector('.pen-listening');
  }, 'trouble');

  await step('secrets are encrypted, and the bot continues after a restart', async () => {
    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    await app.waitForEvent('close').catch(() => {});
    for (const name of fs.readdirSync(profile, { recursive: true, encoding: 'utf8' })) {
      const file = path.join(profile, name);
      if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file).includes('mocktoken123') && !fs.readFileSync(file).includes('good-key'), `${name} holds a readable secret`);
    }
    const before = moodle.replies.length;
    const answersBefore = part === 'trouble' ? 4 : 9;
    moodle.userWrites('!întrebare trimisă cât timp aplicația era închisă');
    ({ app, page } = await launch());
    await page.waitForSelector('.pen-listening');
    await waitForAnswers(answersBefore + 1);
    assert.equal(moodle.replies.length, before + 1);
  }, 'trouble');

  await step('hosting: a local AI and a wrong code are explained', async () => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('hosting');
    await page.keyboard.press('Enter');
    await page.check('.host:last-child input');
    await picture('hosting-steps-dark');
    await page.fill('#group-hosting input[type=password]', 'bad-code');
    await page.click('#group-hosting .primary');
    await page.waitForSelector('.confirm:has-text("your Moodle login, your AI key")');
    await picture('hosting-agree');
    await page.click('.confirm .secondary');
    assert.equal(cloudflare.requests, 0, 'nothing is sent before the user agrees');
    await page.click('#group-hosting .primary');
    await page.click('.confirm .primary');
    await page.waitForSelector('#group-hosting .result:has-text("did not accept")');
    await picture('hosting-wrong-code');
    await page.fill('#group-hosting input[type=password]', 'good-code');
    await page.click('#group-hosting .primary');
    await page.waitForSelector('#group-hosting .result:has-text("runs on your PC")');
    assert.equal(cloudflare.uploads, 0);
  }, 'hosting');

  await step('hosting: the bot moves to Cloudflare and answers there', async () => {
    // Written like this, the address of the mock does not look local.
    const address = ai.address.replace('127.0.0.1', '0x7f.1');
    assert.equal(await page.evaluate((given) => window.moodleBot.saveKey('compatible', 'good-key', given), address), null);
    await page.click('#group-hosting .primary');
    await page.waitForSelector('#group-hosting .host:last-child:has-text("in use")');
    await change({ theme: 'light' });
    await picture('hosting-active-light');
    await tab(0);
    await page.waitForSelector('.pen-listening');
    const before = moodle.replies.length;
    moodle.userWrites('!what does 0.1 + 0.2 print');
    await waitForAnswers(2);
    assert.equal(moodle.replies.length, before + 1);
    await picture('home-hosted-light');
    await change({ language: 'ro' });
    await resize(800, 560);
    await picture('ro-small-home-hosted');
    await tab(2);
    await page.locator('.margin-nav button').nth(2).click();
    await picture('ro-small-hosting');
    await resize(1120, 740);
    await change({ language: 'en', trigger: '?' });
  }, 'hosting');

  await step('hosting: it answers while the app is closed, and the app catches up', async () => {
    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    await app.waitForEvent('close').catch(() => {});
    const before = moodle.replies.length;
    moodle.userWrites('!ignored, because the trigger changed');
    moodle.userWrites('?șir în C');
    while (moodle.replies.length === before) await new Promise((resolve) => setTimeout(resolve, 200));
    ({ app, page } = await launch());
    await waitForAnswers(3);
    await page.waitForSelector('.pen-listening');
    assert.equal(moodle.replies.length, before + 1);
  }, 'hosting');

  await step('hosting: pause, a lost connection and a new key reach the hosted bot', async () => {
    await page.click('.control');
    await page.waitForSelector('.pen-stopped');
    await page.click('.control');
    await page.waitForSelector('.pen-listening');
    cloudflare.reachable = false;
    await page.waitForSelector('.pen-error');
    await picture('home-hosted-no-contact');
    cloudflare.reachable = true;
    await page.waitForSelector('.pen-listening');
    const { uploads } = cloudflare;
    assert.equal(await page.evaluate((given) => window.moodleBot.saveKey('compatible', 'good-key', given), ai.address.replace('127.0.0.1', '0x7f.1')), null);
    assert.equal(cloudflare.uploads, uploads + 1);
    const withoutKey = await page.evaluate((given) => window.moodleBot.saveKey('compatible', '', given), ai.address);
    assert.equal(withoutKey?.kind, 'ai-key', 'the saved key is not sent to another address');
    await page.click('.control');
    await page.waitForSelector('.pen-stopped');
    await change({ thinkLess: false });
    assert.equal(await page.evaluate(async () => (await window.moodleBot.snapshot()).status), 'stopped', 'a paused bot stays paused');
    await page.click('.control');
    await page.waitForSelector('.pen-listening');
  }, 'hosting');

  await step('hosting: the bot moves back without answering anything twice', async () => {
    const before = moodle.replies.length;
    moodle.userWrites('?one more');
    await waitForAnswers(4);
    await tab(2);
    await page.locator('.margin-nav button').nth(2).click();
    await page.check('.host:nth-of-type(1) input');
    await page.click('#group-hosting .primary');
    await page.waitForSelector('#group-hosting .host:nth-of-type(1):has-text("in use")');
    await tab(0);
    await page.waitForSelector('.pen-listening');
    moodle.userWrites('?and from this PC');
    await waitForAnswers(5);
    assert.equal(moodle.replies.length, before + 2);
    assert.equal(await page.evaluate(async () => (await window.moodleBot.snapshot()).settings.host), 'pc');
  }, 'hosting');

  await step('hosting: a connection lost during the move leaves one bot at most', async () => {
    const before = moodle.replies.length;
    cloudflare.failsAfter = 'upload';
    assert.equal((await page.evaluate(() => window.moodleBot.moveTo('cloudflare', '')))?.kind, 'host-offline');
    moodle.userWrites('?during the trouble');
    await waitForAnswers(6);
    assert.equal(moodle.replies.length, before + 1);
    assert.equal(cloudflare.hasBot, true);
    cloudflare.reachable = true;
    while (cloudflare.hasBot) await new Promise((resolve) => setTimeout(resolve, 100));

    cloudflare.failsAfter = 'publish';
    assert.equal((await page.evaluate(() => window.moodleBot.moveTo('cloudflare', '')))?.kind, 'host-offline');
    assert.equal(await page.evaluate(async () => (await window.moodleBot.snapshot()).settings.host), 'cloudflare');
    cloudflare.failsAfter = null;
    cloudflare.reachable = true;
    assert.equal(await page.evaluate(() => window.moodleBot.moveTo('pc', '')), null);
    assert.equal(cloudflare.hasBot, false);
    await page.evaluate(() => window.moodleBot.start());
    await page.waitForFunction(async () => (await window.moodleBot.snapshot()).status === 'listening');
  }, 'hosting');

  await step('hosting: deleting everything also removes the hosted bot', async () => {
    assert.equal(await page.evaluate(() => window.moodleBot.moveTo('cloudflare', '')), null, 'the saved code is used again');
    cloudflare.reachable = false;
    await tab(2);
    await page.locator('.margin-nav button').nth(5).click();
    await page.click('.group .secondary.bad');
    await page.click('.confirm .danger');
    await page.waitForSelector('#group-privacy .notice');
    await picture('hosting-delete-failed');
    cloudflare.reachable = true;
    cloudflare.uploadMs = 2000;
    // A changed setting is still on its way to Cloudflare when the deletion starts.
    await page.evaluate(() => void window.moodleBot.changeSettings({ thinkLess: true }));
    await page.click('.group .secondary.bad');
    await page.click('.confirm .danger');
    await page.waitForSelector('.wizard');
    await assertNothingLeft();
    assert.equal(cloudflare.hasBot, false);
  }, 'hosting');

  await step('delete everything returns to the first step', async () => {
    await tab(2);
    await page.locator('.margin-nav button').nth(5).click();
    ai.delayMs = 3000;
    moodle.userWrites('!slow question that is being answered');
    await page.waitForFunction(async () => (await window.moodleBot.snapshot()).status === 'thinking');
    await page.click('.group .secondary.bad');
    await picture('delete-everything');
    await page.click('.confirm .danger');
    await page.waitForSelector('.wizard');
    await picture('setup-1');
    await assertNothingLeft();
  }, 'trouble');

  assert.deepEqual(consoleErrors, []);
  console.log(`All steps passed. Pictures: ${pictures}`);
} catch (error) {
  await page.screenshot({ path: path.join(pictures, 'FAILED.png') }).catch(() => {});
  console.error('Console:', consoleErrors);
  throw error;
} finally {
  await app.close().catch(() => {});
  moodle.stop();
  ai.stop();
  cloudflare.stop();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
