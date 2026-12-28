// The app as the browser sees it: the real server on a real port, with the stub and with a key.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);

/** Starts `server/index.js` as `npm start` would. */
async function start(env) {
  const dir = await mkdtemp(path.join(tmpdir(), 'notes-app-'));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ANTHROPIC_')));
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], { cwd: HOME, env: { ...clean, PORT: port, DATA_DIR: dir, ...env } });
  let log = '';
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => (log += chunk).includes('localhost') && resolve());
    child.stderr.on('data', (chunk) => (log += chunk));
    child.on('exit', () => reject(new Error(log)));
  });
  return {
    url: `http://127.0.0.1:${port}`,
    log: () => log,
    stop: async () => {
      child.removeAllListeners('exit');
      await new Promise((resolve) => child.on('exit', resolve) && child.kill());
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function freePort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function page(fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

const post = (url, body, headers) => fetch(url, { method: 'POST', body, headers });

async function read(url) {
  for (let i = 0; i < 100; i++) {
    const library = await (await fetch(`${url}/api/library`)).json();
    if (library.pages.length && library.pages.every((each) => each.state !== 'waiting')) return library;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('The pages were not read in time.');
}

describe('without a key', () => {
  let app;
  before(async () => (app = await start({ ANTHROPIC_API_KEY: '' })));
  after(() => app.stop());

  test('a page goes in, comes back sorted, and its original is byte for byte the same', async () => {
    const original = new Blob([PNG], { type: 'image/png' });
    const sent = await post(`${app.url}/api/pages`, page({ from: 'phone', typed: 'Закон Ньютона: сила и ускорение', original }));
    assert.equal(sent.status, 201);
    const { id } = await sent.json();
    const library = await read(app.url);
    assert.deepEqual([library.reader, library.pages[0].id, library.pages[0].kind, library.topics[0].name], ['stub', id, 'photo', 'Физика']);

    const back = await fetch(`${app.url}/api/pages/${id}/original`);
    assert.equal(back.headers.get('content-type'), 'image/png');
    assert.deepEqual(new Uint8Array(await back.arrayBuffer()), PNG);
    for (const method of ['PUT', 'DELETE', 'PATCH', 'POST']) {
      assert.equal((await fetch(`${app.url}/api/pages/${id}/original`, { method })).status, 404);
    }
    assert.equal((await fetch(`${app.url}/api/library?have=${library.version}`)).status, 204);
  });

  test('refuses what it cannot keep, in words for the person', async () => {
    const said = async (response) => [response.status, (await response.json()).error];
    assert.deepEqual(await said(await post(`${app.url}/api/pages`, page({ typed: ' ' }))), [400, 'Лист пустой: сохранять нечего.']);
    const svg = new Blob(['<svg onload="alert(1)"/>'], { type: 'image/svg+xml' });
    assert.equal((await said(await post(`${app.url}/api/pages`, page({ original: svg }))))[0], 415);
    assert.deepEqual(await said(await post(`${app.url}/api/ask`, '{"question":""}')), [400, 'Напиши вопрос.']);
    assert.deepEqual(await said(await post(`${app.url}/api/ask`, 'nonsense')), [400, 'Непонятный запрос.']);
    assert.equal((await said(await fetch(`${app.url}/api/pages/p999/original`)))[0], 404);
  });

  test('does not take posts from other websites', async () => {
    const from = (origin, more) => post(`${app.url}/api/ask`, '{"question":"x"}', { origin, ...more }).then((response) => response.status);
    assert.equal(await from('https://example.com'), 403);
    assert.equal(await from('null'), 403);
    assert.equal(await from(app.url), 200);
    assert.equal(await from('https://notes.example', { 'sec-fetch-site': 'same-origin' }), 200); // behind a proxy with https
    assert.equal(await from(app.url, { 'sec-fetch-site': 'cross-site' }), 403);
  });

  test('serves the public folder and nothing beside it', async () => {
    const index = await fetch(app.url);
    assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
    for (const secret of ['/../.env', '/..%2f.env.example', '/%2e%2e/package.json', '/..%2fserver%2findex.js', '/js/..%2f..%2fserver%2fapp.js', '/data/notes.json']) {
      const { port } = new URL(app.url);
      const status = await new Promise((resolve) => http.get({ port, path: secret }, (response) => resolve(response.resume().statusCode)));
      assert.equal(status, 404, secret);
    }
  });
});

describe('with a key', () => {
  const KEY = 'sk-ant-test-0123456789';
  let app;
  let api;
  const headers = [];

  before(async () => {
    const note = { text: '', title: 'Энергия покоя', topic: 'Физика', related: [], doubt: '', sure: true };
    api = http.createServer(async (request, response) => {
      headers.push(request.headers);
      let body = '';
      for await (const chunk of request) body += chunk;
      const { format } = JSON.parse(body).output_config;
      const answers = { notes: [note], answer: [{ text: 'Ответ', from: [] }] };
      const text = format ? JSON.stringify(answers) : 'Формула энергии покоя, E = mc².';
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
    });
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    app = await start({ ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}` });
  });
  after(async () => {
    api.close();
    await app.stop();
  });

  test('the server uses it and the browser never gets it', async () => {
    const picture = new Blob([PNG], { type: 'image/png' });
    const { id } = await (await post(`${app.url}/api/pages`, page({ from: 'sheet', original: picture, reading: picture }))).json();
    const library = await read(app.url);
    assert.equal(library.reader, 'claude-look');
    assert.deepEqual([library.notes[0].title, library.notes[0].text], ['Энергия покоя', 'Формула энергии покоя, E = mc².']);
    assert.equal(headers[0].authorization, `Bearer ${KEY}`);

    const files = (await readdir(path.join(HOME, 'public'), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => `/${path.relative(path.join(HOME, 'public'), path.join(entry.parentPath, entry.name))}`);
    assert.ok(files.length > 15);
    const places = ['/', ...files, '/api/library', `/api/pages/${id}/original`, `/api/pages/${id}/reading`];
    const answers = await Promise.all([
      ...places.map((place) => fetch(app.url + place)),
      post(`${app.url}/api/ask`, '{"question":"что такое энергия покоя?"}'),
      post(`${app.url}/api/pages/${id}/retry`),
      post(`${app.url}/api/pages/nothing/retry`),
    ]);
    for (const answer of answers) {
      const all = JSON.stringify([...answer.headers]) + Buffer.from(await answer.arrayBuffer()).toString('latin1');
      assert.equal(all.includes(KEY), false, answer.url);
      assert.equal(all.includes('sk-ant'), false, answer.url);
    }
    assert.equal(app.log().includes(KEY), false);
  });

  test('the page has no way to call Claude itself', async () => {
    const code = await Promise.all((await readdir(path.join(HOME, 'public/js'))).map((file) => readFile(path.join(HOME, 'public/js', file), 'utf8')));
    assert.equal(/anthropic|api[_-]?key/i.test(code.join('\n')), false);
    const policy = (await fetch(app.url)).headers.get('content-security-policy');
    assert.equal(/connect-src|https:/.test(policy), false); // default-src 'self' stands for everything
  });
});
