// Starts the app: `npm start`, or `npm run demo` for a separate folder with sample notes.

import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStub } from './ai/stub.js';
import { createApp } from './app.js';
import { Library } from './library.js';
import { FileStore } from './store.js';

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 40 * 1024 * 1024;

const demo = process.argv.includes('--demo');
const port = Number(process.env.PORT) || 3000;
const dataDir = path.resolve(HOME, demo ? 'data-demo' : process.env.DATA_DIR || 'data');

const reader = await chooseReader();
const library = await Library.open({ store: new FileStore(dataDir), reader });
if (demo) await (await import('./demo.js')).fill(library);
const handle = createApp({ library, asset });

const server = http.createServer(async (incoming, outgoing) => {
  let response;
  try {
    response = await handle(await toRequest(incoming));
  } catch (error) {
    response = Response.json({ error: error.message }, { status: error.status ?? 400 });
  }
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(port, '0.0.0.0', () => {
  const name = reader.name === 'stub' ? 'заглушка (ключа нет)' : 'Claude Haiku 5.5';
  console.log(`\nЗаметки запущены. Читает: ${name}. Записи: ${path.relative(process.cwd(), dataDir) || '.'}\n`);
  console.log(`  Здесь:             http://localhost:${port}`);
  for (const address of lanAddresses()) console.log(`  iPad и телефон:    http://${address}:${port}`);
  console.log('\niPad и телефон должны быть в той же сети Wi-Fi.\n');
});

/** Claude if the server has a key or a sign-in, otherwise the stub. The browser is only told which one it is. */
async function chooseReader() {
  const access = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE'];
  if (!access.some((name) => process.env[name]?.trim())) return createStub();
  const { createClaude } = await import('./ai/claude.js');
  return createClaude();
}

async function toRequest(incoming) {
  const chunks = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Файл слишком большой.'), { status: 413 });
    chunks.push(chunk);
  }
  const hasBody = !['GET', 'HEAD'].includes(incoming.method);
  return new Request(`http://${incoming.headers.host ?? 'localhost'}${incoming.url}`, {
    method: incoming.method,
    headers: incoming.headers,
    body: hasBody ? Buffer.concat(chunks) : undefined,
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

async function asset(pathname) {
  const root = path.join(HOME, 'public');
  try {
    const target = path.join(root, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    const type = TYPES[path.extname(target)];
    if (!type || !target.startsWith(root + path.sep)) throw new Error('not a public file');
    return new Response(await readFile(target), {
      headers: {
        'content-type': type,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        // The page may only talk to this server. It has no way to call Claude itself.
        'content-security-policy':
          "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      },
    });
  } catch {
    return new Response('Нет такого файла', { status: 404 });
  }
}

function lanAddresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => address.address);
}
