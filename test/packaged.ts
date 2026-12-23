// Opens the packaged app with an empty profile and checks that the first step appears. Usage: node test/packaged.ts <exe>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';

const PORT = 9377;
const executable = path.resolve(process.argv[2]!);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moodlebot-packaged-'));
const began = Date.now();
const running = spawn(executable, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });

let browser: Browser | undefined;
while (!browser) {
  assert.ok(Date.now() - began < 60_000, 'the app did not open within a minute');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => undefined);
  if (!browser) await new Promise((resolve) => setTimeout(resolve, 300));
}
const page = browser.contexts()[0]!.pages()[0]!;
await page.waitForSelector('.wizard h1');
await page.waitForFunction(() => document.fonts.check('16px Bricolage'));
console.log(`opened in ${((Date.now() - began) / 1000).toFixed(1)} s: ${await page.textContent('.wizard h1')}`);
assert.equal(await page.evaluate(async () => (await window.moodleBot.snapshot()).safeStorage), true, 'encryption is available');

await page.evaluate(() => window.moodleBot.changeSettings({ closeToTray: false }));
// Clicked a moment later, because the window is gone before a normal click could report back.
await page.evaluate(() => void setTimeout(() => document.querySelector<HTMLElement>('.window-close')!.click()));
await new Promise<void>((resolve, reject) => {
  if (running.exitCode !== null) return resolve();
  running.once('exit', () => resolve());
  setTimeout(() => reject(new Error('the app did not close')), 15_000).unref();
});
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('closed cleanly');
