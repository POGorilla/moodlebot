import { build } from 'esbuild';
import fs from 'node:fs';

const shared = { bundle: true, metafile: true, minify: true, legalComments: 'none', logLevel: 'warning' };
const forElectron = { ...shared, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] };

fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('assets', 'dist/assets', { recursive: true, filter: (file) => !file.endsWith('.bmp') });
fs.cpSync('src/renderer/fonts', 'dist/fonts', { recursive: true });
fs.copyFileSync('src/renderer/index.html', 'dist/index.html');

const builds = await Promise.all([
  build({
    ...forElectron,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main.cjs',
    // GitHub sets this in the release workflow, which is how the app knows where to look for updates.
    define: { __REPOSITORY__: JSON.stringify(process.env.GITHUB_REPOSITORY ?? '') },
  }),
  build({
    ...shared,
    entryPoints: ['src/cloud/worker.ts'],
    outfile: 'dist/worker.js',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    external: ['cloudflare:workers', 'node:*'],
  }),
  build({ ...forElectron, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...shared, entryPoints: ['src/renderer/app.tsx'], outfile: 'dist/renderer.js', target: 'chrome140', jsx: 'automatic', jsxImportSource: 'preact' }),
  build({ ...shared, entryPoints: ['src/renderer/styles.css'], outfile: 'dist/styles.css', external: ['fonts/*'], target: 'chrome140' }),
]);

// The licences of the bundled libraries ask for their text to be shipped with the app.
const libraries = new Set(
  builds.flatMap((result) => Object.keys(result.metafile.inputs)).flatMap((file) => file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] ?? []),
);
const licences = [...libraries].sort().map((folder) => {
  const { name, license, author } = JSON.parse(fs.readFileSync(`${folder}/package.json`, 'utf8'));
  const file = fs.readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
  // Some packages only name their licence.
  const text = file ? fs.readFileSync(`${folder}/${file}`, 'utf8').trim() : `Copyright ${author?.name ?? author ?? `the ${name} authors`}`;
  return `${name} (${license})\n\n${text}\n`;
});
fs.writeFileSync('dist/licences.txt', licences.join('\n----\n\n'));
