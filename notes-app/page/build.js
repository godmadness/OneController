// `npm run page`: puts the single page together in page-built/ from the app's own files.

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(HOME, 'page-built');

const ABOUT = `Prototype of a handwriting notes app for iPad and Apple Pencil, in Russian. It opens on an empty sheet; a finished page becomes a white dot on a dark grey graph of linked notes grouped by topic, much like Obsidian, and a chat-like field answers questions with links to the pages. Claude reads the handwriting and answers if the viewer allows it. Sample school notes are included. Notes are kept in the browser and in the page's private storage, so a page thrown in from the phone shows up on the iPad.`;

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT);
const copies = {
  'public/js': 'js',
  'public/app.css': 'app.css',
  'server/app.js': 'server/app.js',
  'server/demo.js': 'server/demo.js',
  'server/library.js': 'server/library.js',
  'server/text.js': 'server/text.js',
  'server/ai/stub.js': 'server/ai/stub.js',
  'page/here.js': 'here.js',
  'page/box.js': 'box.js',
  'page/cloud.js': 'cloud.js',
  'page/draft.js': 'draft.js',
  'page/closer.js': 'closer.js',
  'page/sample.js': 'sample.js',
};
for (const [from, to] of Object.entries(copies)) await cp(path.join(HOME, from), path.join(OUT, to), { recursive: true });

await change('server/ai/claude.js', 'server/ai/claude.js', [["from '@anthropic-ai/sdk'", "from '../../sample.js'"]]);
await change('public/index.html', 'index.html', [
  [/\n *<link rel="(icon|apple-touch-icon)".*>/g, ''],
  ['<title>Заметки</title>', `<title>Заметки</title>\n    <meta name="claude:search" content="${ABOUT}">`],
  ['href="/app.css"', 'href="app.css"'],
  ['src="/js/app.js"', 'src="here.js"'],
]);
console.log('Готово: page-built/index.html');

async function change(from, to, replacements) {
  let text = await readFile(path.join(HOME, from), 'utf8');
  for (const [old, fresh] of replacements) {
    const changed = text.replace(old, fresh);
    if (changed === text) throw new Error(`${from}: ${old} not found`);
    text = changed;
  }
  await writeFile(path.join(OUT, to), text);
}
