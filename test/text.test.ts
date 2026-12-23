import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidTrigger, parseCommand } from '../src/core/commands.ts';
import { renderReply } from '../src/core/render.ts';
import { findLinks, htmlToText } from '../src/core/text.ts';

test('HTML stripping finds the trigger behind tags, entities and invisible characters', () => {
  assert.equal(htmlToText('<p>!help</p>'), '!help');
  assert.equal(htmlToText('<div dir="ltr">&nbsp;&#33;help</div>'), '!help');
  assert.equal(htmlToText('\u200b!what is 2 &lt; 3 &amp;&amp; 4 &gt; 1?'), '!what is 2 < 3 && 4 > 1?');
});

test('HTML stripping keeps line breaks and text that only looks like a tag', () => {
  assert.equal(htmlToText('!fix this<br>a = 1<br />b = 2'), '!fix this\na = 1\nb = 2');
  assert.equal(htmlToText('!is &lt;b&gt; bold? and 1 < 2'), '!is <b> bold? and 1 < 2');
  assert.equal(htmlToText('<style>p{}</style><script>alert(1)</script><p>!ăîșț</p>'), '!ăîșț');
});

test('links are found in anchors and plain text, once each', () => {
  const html = '<a href="https://m.ro/pluginfile.php/1/a.pdf?x=1&amp;y=2">https://m.ro/pluginfile.php/1/a.pdf?x=1&amp;y=2</a> and https://b.ro/c.';
  assert.deepEqual(findLinks(html), ['https://m.ro/pluginfile.php/1/a.pdf?x=1&y=2', 'https://b.ro/c']);
});

test('commands are parsed with their arguments', () => {
  assert.deepEqual(parseCommand('!help', '!'), { kind: 'help' });
  assert.deepEqual(parseCommand('  !NEW ', '!'), { kind: 'new' });
  assert.deepEqual(parseCommand('!model gpt-x', '!'), { kind: 'model', name: 'gpt-x' });
  assert.deepEqual(parseCommand('!file a list\nof things', '!'), { kind: 'file', request: 'a list\nof things' });
  assert.deepEqual(parseCommand('!img', '!'), { kind: 'image', prompt: '' });
  assert.deepEqual(parseCommand('! new ideas for a gift', '!'), { kind: 'question', text: 'new ideas for a gift' });
  assert.deepEqual(parseCommand('!stop words in NLP?', '!'), { kind: 'question', text: 'stop words in NLP?' });
});

test('messages for other people, bot replies and bare triggers are ignored', () => {
  for (const text of ['hello', 'wow!', '!', '!   ', '\u{1F916} !help', '']) assert.equal(parseCommand(text, '!'), null);
  assert.deepEqual(parseCommand('ai: hello', 'ai:'), { kind: 'question', text: 'hello' });
});

test('a trigger that would make the bot answer itself is rejected', () => {
  for (const trigger of ['\u{1F916}', '\u{1F916}!', '', 'a b']) assert.equal(isValidTrigger(trigger), false);
  assert.equal(isValidTrigger('ai:'), true);
});

test('Markdown becomes HTML that starts with the robot', () => {
  assert.deepEqual(renderReply('Hi **you**, use `a<b`.'), ['<p>\u{1F916} Hi <strong>you</strong>, use <code>a&lt;b</code>.</p>']);
  const [code] = renderReply('```python\nif a < b:\n    print("x")\n```');
  assert.equal(code, '<p>\u{1F916}</p><pre><code>if a &lt; b:\n    print(&quot;x&quot;)</code></pre>');
});

test('raw HTML and script links from the AI do not reach Moodle', () => {
  const html = renderReply('<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) <b onclick="x()">hi</b>').join('');
  assert.doesNotMatch(html, /<img|<b |href="javascript/);
});

const LIMIT = 4096;
const allFit = (parts: string[]) => parts.every((part) => Buffer.byteLength(part) <= LIMIT);

test('long answers are split between paragraphs and labelled', () => {
  const paragraphs = Array.from({ length: 12 }, (_, index) => `Paragraful ${index} ${'știință și învățare '.repeat(40)}`.trim());
  const parts = renderReply(paragraphs.join('\n\n'));
  assert.ok(parts.length > 1 && allFit(parts));
  parts.forEach((part, index) => assert.ok(part.startsWith(`<p>\u{1F916} (${index + 1}/${parts.length}) `)));
  const text = parts.map((part) => htmlToText(part)).join('\n');
  for (const paragraph of paragraphs) assert.ok(text.includes(paragraph.slice(0, 13)) && text.includes(paragraph.slice(-30)));
  for (const part of parts) assert.equal(part.match(/<p>/g)?.length, part.match(/<\/p>/g)?.length);
});

test('long code is split between lines and every line survives with its indentation', () => {
  const lines = Array.from({ length: 300 }, (_, index) => `${'    '.repeat(index % 4)}value_${index} = "<ș>"`);
  const parts = renderReply(`Here:\n\n\`\`\`py\n${lines.join('\n')}\n\`\`\``);
  assert.ok(parts.length > 1 && allFit(parts));
  const codes = parts.flatMap((part) => [...part.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map((match) => match[1]!));
  assert.deepEqual(codes.join('\n').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').split('\n'), lines);
});

test('one endless word and long lists still fit, without broken characters', () => {
  const word = '\u{1F600}'.repeat(3000);
  const parts = renderReply(word);
  assert.ok(allFit(parts));
  assert.equal(parts.map((part) => htmlToText(part).replace(/^\u{1F916} \(\d+\/\d+\) /u, '')).join(''), word);
  const list = renderReply(Array.from({ length: 200 }, (_, index) => `${index + 1}. item number ${index + 1} ${'x'.repeat(40)}`).join('\n'));
  assert.ok(allFit(list));
  assert.equal(list.join('').match(/<li>/g)?.length, 200);
  assert.match(list[1]!, /<ol start="\d{2,}">/);
});
