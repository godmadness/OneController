// The single page without a server, in a browser whose storage misbehaves the way Safari's does,
// and with stand-ins for what claude.ai offers to pages: Claude itself and a private storage.
//
//   npm run test:page

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from './playwright.mjs';

const BUILT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'page-built');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const SAMPLES = 15; // notes the page starts with

const clouds = new Map(); // name → { version, docs }, one for each check that needs a storage
const blobs = [];

async function storage(request, response, [, name, id]) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (name === '_blob') {
    if (request.method === 'GET') return response.writeHead(200, { 'content-type': 'image/png' }).end(blobs[id]);
    return response.end(JSON.stringify({ id: String(blobs.push(body) - 1) }));
  }
  if (!clouds.has(name)) clouds.set(name, { version: 1, docs: {} });
  const cloud = clouds.get(name);
  if (request.method !== 'GET') cloud.version++;
  if (request.method === 'PUT') cloud.docs[id] = JSON.parse(body);
  if (request.method === 'DELETE') delete cloud.docs[id];
  response.end(JSON.stringify(cloud));
}

const files = http.createServer(async (request, response) => {
  const inStorage = /^\/(_blob|cloud-\w+)(?:\/(\w+))?$/.exec(request.url);
  if (inStorage) return storage(request, response, inStorage);
  const file = path.join(BUILT, path.normalize(new URL(request.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  const body = await readFile(file).catch(() => null);
  response.writeHead(body ? 200 : 404, { 'content-type': `${TYPES[path.extname(file)]}; charset=utf-8` }).end(body);
});
await new Promise((resolve) => files.listen(0, '127.0.0.1', resolve));
const address = `http://127.0.0.1:${files.address().port}/`;
const browser = await chromium.launch();

/** Lets a test cut the connections there are, or shut the storage altogether. */
function breakable() {
  const alive = new WeakSet();
  window.storage = { shut: Boolean(sessionStorage.shut), silent: false, epoch: 0 };
  const epochs = new WeakMap();
  const { open } = IDBFactory.prototype;
  IDBFactory.prototype.open = function (...how) {
    if (window.storage.shut) throw new DOMException('Connection to Indexed Database server lost', 'UnknownError');
    const request = open.apply(this, how);
    request.addEventListener('success', () => epochs.set(request.result, window.storage.epoch));
    return request;
  };
  const { transaction } = IDBDatabase.prototype;
  IDBDatabase.prototype.transaction = function (...how) {
    const dead = window.storage.shut || epochs.get(this) !== window.storage.epoch;
    if (dead && window.storage.silent) return { objectStore: () => ({ get: () => ({}), put: () => ({}), add: () => ({}) }) };
    if (dead) throw new DOMException('Connection to Indexed Database server lost', 'UnknownError');
    return transaction.apply(this, how);
  };
}

/** What claude.use('sample') gives: it keeps what it was asked, and answers with `window.answers` in turn. */
function claudeFor(answers) {
  window.asked = [];
  window.answers = answers;
  const sizeOf = async (blob) => {
    const { width, height } = await createImageBitmap(blob);
    return { width, height, type: blob.type };
  };
  const next = async (prompt, { images = [], ...options }) => {
    window.asked.push({ prompt, options, images: await Promise.all(images.map(sizeOf)) });
    const answer = window.answers.shift();
    if (answer.code) throw answer;
    return answer;
  };
  const sample = async (prompt, options) => ({ text: await next(prompt, options), truncated: false });
  sample.json = next;
  window.offers = { ...window.offers, sample };
  window.claude = { use: async (name) => window.offers[name] ?? null };
}

/** What claude.use gives for the storage. Visits with the same name share it, like the devices of one person. */
function storageFor(name) {
  const ask = async (address, how) => {
    if (how && window.trouble && !address.includes('_drafts')) throw window.trouble;
    return (await fetch(address, how)).json();
  };
  const metadata = { fromCache: false, hasPendingWrites: false };
  const snapshot = (id, data) => ({ id, exists: Boolean(data), metadata, data: () => data && Object.freeze(data) });
  const rows = (at) => ({
    doc: (id) => ({
      set: (data) => ask(`${at}/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
      delete: () => ask(`${at}/${id}`, { method: 'DELETE' }),
    }),
    get: async () => ({ metadata, docs: Object.entries((await ask(at)).docs).map(([id, data]) => snapshot(id, data)) }),
    onSnapshot(next) {
      let seen;
      const timer = setInterval(async () => {
        const { version, docs } = await ask(at);
        if (version === seen) return;
        seen = version;
        next({ metadata, docs: Object.entries(docs).map(([id, data]) => snapshot(id, data)) });
      }, 60);
      return () => clearInterval(timer);
    },
  });
  window.offers = {
    ...window.offers,
    db: { collection: (path) => rows(path.endsWith('/unfinished') ? `/${name}_drafts` : `/${name}`) },
    assets: { upload: (body) => ask('/_blob', { method: 'POST', body }) },
    user: { id: async () => 'somebody' },
  };
  window.claude = { use: async (name) => window.offers[name] ?? null };
}

async function visit(context, answers, cloud) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.faults = [];
  page.on('pageerror', (error) => page.faults.push(error.stack));
  await page.addInitScript(breakable);
  if (answers) await page.addInitScript(claudeFor, answers);
  if (cloud) await page.addInitScript(storageFor, `cloud-${cloud}`);
  await page.goto(address);
  await page.waitForSelector('#sheet .paper, #drop .greeting');
  return page;
}

/** Writes into the notebook who has read the pages with pictures. */
function readBy(name) {
  return new Promise((done) => {
    const opening = indexedDB.open('notes', 1);
    opening.onsuccess = () => {
      const work = opening.result.transaction('files', 'readwrite');
      const files = work.objectStore('files');
      const loading = files.get('notes.json');
      loading.onsuccess = () => {
        for (const page of loading.result.pages) if (page.kind !== 'text') page.reader = name;
        files.put(loading.result, 'notes.json');
      };
      work.oncomplete = done;
    };
  });
}

const newVisitor = () => browser.newContext({ viewport: { width: 1180, height: 820 } });
const newPhone = () => browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 } });
const library = (page) => page.evaluate(() => fetch('/api/library').then((answer) => answer.json()));
const titles = async (page) => (await library(page)).notes.map((note) => note.title);
const said = (page) => page.locator('#toasts').innerText();

async function write(page, text) {
  await page.click('[data-tool=type]');
  await page.keyboard.insertText(text);
  await finish(page);
}

async function finish(page) {
  await page.click('#done');
  await page.waitForFunction(() => {
    const done = document.querySelector('#done');
    return done.disabled && done.textContent === 'Готово'; // the sheet is blank again
  });
}

/** A few waves of ink from edge to edge, as a full page has. */
async function draw(page, { lines = 7, wide = 1000, unfinished = false } = {}) {
  const { x, y } = await page.locator('#sheet .paper').boundingBox();
  for (let line = 0; line < lines; line++) {
    await page.mouse.move(x + 60, y + 90 + line * 90);
    await page.mouse.down();
    for (let i = 1; i <= wide / 20; i++) await page.mouse.move(x + 60 + i * 20, y + 90 + line * 90 + (i % 2) * 14);
    await page.mouse.up();
  }
  if (!unfinished) await finish(page);
}

/** The newest page and its note, once nothing waits to be read and there are `count` pages besides the samples. */
async function reading(page, count = 0) {
  for (let tries = 0; tries < 100; tries++) {
    const { pages, notes } = await library(page);
    const all = pages.length >= SAMPLES + count && pages.every(({ state }) => state !== 'waiting');
    if (all) return { page: pages.at(-1), note: notes.at(-1) };
    await page.waitForTimeout(50);
  }
  throw new Error('a page is still waiting');
}

/** Waits until the copy has `count` pages, all read. */
async function copied(name, count) {
  for (let tries = 0; tries < 100; tries++) {
    const pages = Object.values(clouds.get(`cloud-${name}`)?.docs ?? {});
    if (pages.length === count && pages.every(({ page }) => page.state !== 'waiting')) return pages;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the copy has not come to ${count} pages`);
}

/** Waits until the copy has `count` sheets that are not finished. */
async function drafted(name, count) {
  const drafts = () => Object.keys(clouds.get(`cloud-${name}_drafts`)?.docs ?? {}).length;
  for (let tries = 0; tries < 100 && drafts() !== count; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(drafts(), count);
}

const back = (page) => page.getByRole('button', { name: 'Вернуть незаконченный лист' });

const SEEN = 'Конспект про волны.\n• Рисунок: семь волн.\n• Стрелка ведёт к гребню.';
const FILED = { notes: [{ title: 'Волны', topic: 'Физика', related: ['n2', 'n999'], doubt: '', sure: true }] };

const checks = {
  async 'Claude looks at the whole page and at its halves, and the note says what is on it'() {
    const page = await visit(await newVisitor(), [SEEN, FILED]);
    await draw(page);
    const { note } = await reading(page);
    await page.evaluate((id) => window.answers.push({ answer: [{ text: 'Семь волн.', from: [{ note: id, shows: 'рисунок с волнами' }] }] }), note.id);
    assert.deepEqual([note.title, note.text, note.links], ['Волны', SEEN, ['n2']]);
    const [{ images, options, prompt }, filing] = await page.evaluate(() => window.asked);
    assert.deepEqual([options.model, options.effort, options.cache], ['claude-haiku-5-5', 'high', false]);
    assert.doesNotMatch(prompt, /JSON|earlier_notes/);
    assert.deepEqual([filing.images.length, filing.prompt.includes(SEEN)], [0, true]);
    assert.equal(images.length, 3);
    for (const { width, height } of images.slice(1)) assert.ok(Math.ceil(width / 28) * Math.ceil(height / 28) <= 1568 && Math.max(width, height) <= 1568);
    assert.match(prompt, /Picture 1 is the whole page\. The 2 pictures after it show its left and its right half/);

    await page.evaluate((id) => (location.hash = `#/note/${id}`), note.id);
    await page.getByRole('heading', { name: 'Что на листе' }).waitFor();
    assert.deepEqual(await page.locator('.seen li').allInnerTexts(), ['Рисунок: семь волн.', 'Стрелка ведёт к гребню.']);
    await page.click('#tab-ask');
    await page.fill('#ask textarea', 'сколько волн я нарисовал?');
    await page.click('#ask .send');
    assert.match(await page.locator('.answer .source').innerText(), /Волны\s+рисунок с волнами/);
    const [, , question] = await page.evaluate(() => window.asked);
    assert.match(question.prompt, new RegExp(`Picture 1 is the page of ${note.id}\\.`));

    // Another look that comes to nothing says why, and what was seen before stays.
    await page.click('.answer .source');
    await page.evaluate(() => window.answers.push({ code: 'rate_limited', message: 'later' }));
    await page.getByRole('button', { name: 'Посмотреть ещё раз' }).click();
    await page.getByText('Лимит Claude на сейчас кончился').waitFor();
    assert.equal(await page.locator('.seen li').count(), 2);
    assert.equal(await page.getByRole('button', { name: 'Посмотреть ещё раз' }).count(), 1);
    assert.deepEqual(page.faults, []);
  },

  async 'a short note goes in as it is'() {
    const page = await visit(await newVisitor(), [SEEN, FILED]);
    await draw(page, { lines: 1, wide: 300 });
    await reading(page);
    const [{ images, prompt }] = await page.evaluate(() => window.asked);
    assert.equal(images.length, 1);
    assert.doesNotMatch(prompt, /Picture 1 is the whole page/);
  },

  async 'without a yes to Claude the page goes on alone, and with one it looks at what is waiting'() {
    const context = await newVisitor();
    const page = await visit(context, [{ code: 'not_granted', message: 'no' }]);
    await draw(page);
    assert.match((await reading(page)).page.problem, /здесь он недоступен/);
    await page.close();
    const later = await visit(context, [SEEN, FILED]);
    assert.equal((await reading(later)).note.title, 'Волны');
    await later.close();
    const last = await visit(context, []);
    assert.equal((await reading(last)).note.title, 'Волны');
    assert.equal(await last.evaluate(() => window.asked.length), 0); // everything has been looked at
  },

  async 'a page that was only copied out gets a proper look, and keeps the old text if Claude is busy'() {
    const context = await newVisitor();
    const page = await visit(context, ['Старое', FILED, 'Второе старое', FILED]);
    await draw(page);
    await draw(page);
    await reading(page);
    await page.evaluate(readBy, 'page');
    await page.close();
    const busy = await visit(context, [{ code: 'rate_limited', message: 'later' }]);
    const { page: still, note } = await reading(busy);
    assert.deepEqual([still.state, note.text], ['done', 'Второе старое']);
    assert.equal(await busy.evaluate(() => window.asked.length), 1); // the second page doesn't push after a refusal
    await busy.close();
    const calm = await visit(context, [SEEN, FILED, SEEN, FILED]);
    assert.equal((await reading(calm)).note.text, SEEN);
  },

  async 'a connection lost in the background is made again, unnoticed'() {
    const context = await newVisitor();
    const page = await visit(context);
    await page.evaluate(() => window.storage.epoch++);
    await write(page, 'Закон Ома\nI = U / R');
    assert.doesNotMatch(await said(page), /Safari|сбой|споткнулся/i);
    await page.reload();
    await page.waitForSelector('#sheet .paper');
    assert.equal((await titles(page)).at(-1), 'Закон Ома');
  },

  async 'a connection that stopped answering is replaced'() {
    const page = await visit(await newVisitor());
    await page.evaluate(() => Object.assign(window.storage, { silent: true, epoch: 1 }));
    await write(page, 'Закон Ома\nI = U / R');
    assert.equal((await library(page)).pages.length, SAMPLES + 1);
    assert.doesNotMatch(await said(page), /Safari|сбой/i);
  },

  async 'while the storage is shut the sheet is safe in memory, and is written once it opens'() {
    const page = await visit(await newVisitor());
    await page.evaluate(() => (window.storage.shut = true));
    await write(page, 'Закон Ома\nI = U / R');
    assert.match(await said(page), /Не закрывай страницу/);
    const { pages } = await library(page);
    assert.equal(pages.length, SAMPLES + 1);
    assert.equal(await page.evaluate((id) => fetch(`/api/pages/${id}/original`).then((answer) => answer.text()), pages.at(-1).id), 'Закон Ома\nI = U / R');

    await page.evaluate(() => (window.storage.shut = false));
    await page.locator('.warning').waitFor({ state: 'detached' });
    await page.reload();
    await page.waitForSelector('#sheet .paper');
    assert.equal((await titles(page)).at(-1), 'Закон Ома');
  },

  async 'a notebook that can not be opened is not written over'() {
    const context = await newVisitor();
    const page = await visit(context);
    await write(page, 'Закон Ома\nI = U / R');
    await page.evaluate(() => (sessionStorage.shut = 'yes'));
    await page.reload();
    await page.waitForSelector('#sheet .paper');
    assert.match(await said(page), /не открыл сохранённые записи/);
    await write(page, 'Лист без хранилища');
    await page.evaluate(() => {
      sessionStorage.removeItem('shut');
      window.storage.shut = false;
    });
    await page.waitForTimeout(4500);
    await page.reload();
    await page.waitForSelector('#sheet .paper');
    assert.deepEqual((await titles(page)).slice(SAMPLES), ['Закон Ома']);
  },

  async 'what is thrown in on the phone comes to the iPad, and is read once'() {
    const ipad = await visit(await newVisitor(), [], 'phone');
    const ohm = { notes: [{ title: 'Закон Ома', topic: 'Физика', related: [], doubt: '', sure: true }] };
    const phone = await visit(await newPhone(), [ohm, SEEN, FILED], 'phone');
    await phone.fill('#drop textarea', 'Закон Ома\nI = U / R');
    await phone.getByRole('button', { name: 'Отправить' }).click();
    await phone.getByText('На графе').waitFor();
    const photo = await ipad.screenshot();
    await phone.setInputFiles('#drop input[type=file]', { name: 'page.png', mimeType: 'image/png', buffer: photo });
    await phone.getByText('На графе').nth(1).waitFor();
    assert.equal(Object.keys(clouds.get('cloud-phone').docs).length, 2); // the phone may be closed now
    const { page, note } = await reading(ipad, 2);
    assert.deepEqual([page.kind, note.title, note.text], ['photo', 'Волны', SEEN]);
    assert.deepEqual(await library(ipad).then(({ topics }) => topics.find(({ id }) => id === note.topic).name), 'Физика');
    assert.deepEqual(note.links, ['n2']); // a sample note, the same one on both devices
    assert.equal(await ipad.evaluate(() => window.asked.length), 0);

    await ipad.evaluate((id) => (location.hash = `#/note/${id}`), note.id);
    await ipad.waitForFunction(() => document.querySelector('.original img')?.naturalWidth === 1180);
    const original = await ipad.evaluate((id) => fetch(`/api/pages/${id}/original`).then((answer) => answer.arrayBuffer()).then((bytes) => [...new Uint8Array(bytes)]), page.id);
    assert.ok(Buffer.from(original).equals(photo)); // to the last byte
    const { pages } = await library(ipad);
    assert.equal(await ipad.evaluate((id) => fetch(`/api/pages/${id}/original`).then((answer) => answer.text()), pages.at(-2).id), 'Закон Ома\nI = U / R');
    assert.deepEqual([...ipad.faults, ...phone.faults], []);
  },

  async 'what Safari has forgotten comes back from the copy, corrections included'() {
    const first = await visit(await newVisitor(), [SEEN, FILED], 'forgotten');
    await draw(first);
    const { note } = await reading(first, 1);
    const correct = (page, id, title) =>
      page.evaluate(([id, title]) => fetch(`/api/notes/${id}/label`, { method: 'POST', body: JSON.stringify({ title, topic: 'Акустика' }) }), [id, title]);
    await correct(first, note.id, 'Звуковые волны');
    await correct(first, 'n2', 'Второй закон'); // one of the samples
    await copied('forgotten', 2);
    await first.context().close();

    const second = await visit(await newVisitor(), [], 'forgotten');
    await reading(second, 1);
    const { pages, notes, topics, learned } = await library(second);
    const shown = (id) => notes.filter((each) => each.id === id).map(({ title, topic }) => [title, topics.find((each) => each.id === topic).name]);
    assert.deepEqual([pages.length, learned], [SAMPLES + 1, 2]);
    assert.deepEqual([shown(note.id), shown('n2')], [[['Звуковые волны', 'Акустика']], [['Второй закон', 'Акустика']]]);
    assert.equal(await second.evaluate(() => window.asked.length), 0);
    // And the other way round, while both are open.
    const third = await visit(await newVisitor(), [], 'forgotten');
    await reading(third, 1);
    await correct(third, note.id, 'Волны на воде');
    await second.waitForFunction((id) => fetch('/api/library').then((answer) => answer.json()).then(({ notes }) => notes.some((each) => each.id === id && each.title === 'Волны на воде')), note.id);
    const { version } = clouds.get('cloud-forgotten');
    await second.waitForTimeout(400);
    assert.equal(clouds.get('cloud-forgotten').version, version); // both are content, nothing goes back and forth
  },

  async 'sheets that were not finished wait in the copy when Safari has forgotten them'() {
    const inTheCopy = (count) => drafted('draft', count);
    const inkOf = async (page) => {
      await page.waitForFunction(() => localStorage.draft);
      return page.evaluate(() => JSON.parse(localStorage.draft).ink.map((flat) => flat.map((value) => Math.round(value * 10) / 10)));
    };
    const inks = [];
    for (const lines of [2, 1]) {
      const page = await visit(await newVisitor(), undefined, 'draft');
      if (inks.length) await back(page).waitFor(); // but another sheet is begun
      await draw(page, { lines, wide: 400, unfinished: true });
      inks.push(await inkOf(page));
      await inTheCopy(inks.length);
      await page.context().close();
    }

    const page = await visit(await newVisitor(), undefined, 'draft');
    for (const count of [1, 2]) {
      await back(page).click();
      assert.deepEqual(await inkOf(page), inks.pop());
      await finish(page);
      assert.equal((await reading(page, count)).page.kind, 'ink');
    }
    await inTheCopy(0);
    const later = [await visit(await newVisitor(), undefined, 'draft'), await visit(await newPhone(), undefined, 'draft')];
    for (const each of later) await reading(each, 2);
    assert.equal(await later[0].locator('.offer').count(), 0);
    assert.deepEqual([page, ...later].flatMap(({ faults }) => faults), []);
  },

  async 'a finished sheet stays in the copy until the page made of it is there'() {
    const page = await visit(await newVisitor(), undefined, 'gap');
    await draw(page, { lines: 1, wide: 200, unfinished: true });
    await drafted('gap', 1);
    await page.evaluate(() => (window.trouble = { code: 'unavailable', message: 'later' }));
    await finish(page);
    await page.waitForTimeout(300);
    await page.context().close(); // and Safari forgets
    const again = await visit(await newVisitor(), undefined, 'gap');
    await back(again).click();
    await finish(again);
    await copied('gap', 1);
    await drafted('gap', 0);
    assert.deepEqual([...page.faults, ...again.faults], []);
  },

  async 'a sheet left by the version before is still offered'() {
    const context = await newVisitor();
    const sheet = { tab: 'before', page: { width: 1180, height: 750, screen: 750 }, paper: 'grid', text: { value: 'Закон Ома', top: 48, width: 400 }, ink: [] };
    await context.addInitScript((left) => (localStorage.unfinished ??= left), JSON.stringify(sheet));
    const page = await visit(context);
    await back(page).click();
    await finish(page);
    assert.equal((await reading(page, 1)).note.title, 'Закон Ома');
    assert.equal(await page.evaluate(() => localStorage.unfinished ?? localStorage.draft), undefined);
  },

  async 'while the copy can not be reached the page says so, and catches up later'() {
    const page = await visit(await newVisitor(), undefined, 'late');
    await page.evaluate(() => (window.trouble = { code: 'unavailable', message: 'later' }));
    await write(page, 'Закон Ома\nI = U / R');
    await page.getByText('Копия на claude.ai отстаёт (unavailable)').waitFor();
    await page.evaluate(() => (window.trouble = null));
    await write(page, 'Закон Гука\nF = kx');
    const pages = await copied('late', 2);
    assert.deepEqual(pages.map(({ page }) => page.typed.split('\n')[0]).sort(), ['Закон Гука', 'Закон Ома']);
    await page.locator('.warning').waitFor({ state: 'detached' });
  },

  async 'a page that another device left unread is read here'() {
    const phone = await visit(await newVisitor(), [{ code: 'rate_limited', message: 'later' }], 'left');
    await draw(phone);
    const [left] = await copied('left', 1);
    await phone.context().close();
    left.page.state = 'waiting'; // as if the phone had been closed at that moment, long ago
    left.sent = 0;
    const ipad = await visit(await newVisitor(), [SEEN, FILED], 'left');
    assert.equal((await reading(ipad, 1)).note.title, 'Волны');
  },

  async 'pages of two notebooks that both counted from one keep apart'() {
    const { newBook } = await import(path.join(BUILT, 'cloud.js'));
    const { pages, notes } = await library(await visit(await newVisitor()));
    const mine = { id: 'p90', typed: 'Моё', original: { file: 'originals/p90-x' } };
    const data = {
      next: 92,
      pages: [...pages, mine],
      notes: [...notes, { id: 'n91', page: 'p90', links: ['n2'] }, { ...notes[0], id: 'n50', links: ['n91'] }],
      examples: [{ note: 'n91' }, { note: 'n2' }],
    };
    newBook(data);
    const own = data.notes.find((note) => note.page === mine.id);
    assert.match(mine.id, /^p\d{3,}$/);
    assert.deepEqual([own.links, data.notes.at(-1).links, data.examples.map(({ note }) => note)], [['n2'], [own.id], [own.id, 'n2']]);
    assert.deepEqual([data.pages[0].id, mine.original.file], [pages[0].id, 'originals/p90-x']);
    assert.ok(data.next > Number(own.id.slice(1)));
  },

  async 'of two windows with one notebook only the newest writes'() {
    const context = await newVisitor();
    const first = await visit(context);
    await draw(first, { lines: 1, wide: 200, unfinished: true });
    await first.waitForFunction(() => localStorage.draft);
    const second = await visit(context);
    await first.getByText('Тетрадь открыта в другом окне').waitFor();
    await back(second).waitFor();
    await write(second, 'Из второго окна');
    await first.getByRole('button', { name: 'Продолжить здесь' }).click();
    await second.getByText('Тетрадь открыта в другом окне').waitFor();
    await first.waitForSelector('#sheet .paper');
    assert.equal((await titles(first)).at(-1), 'Из второго окна');
    await finish(first); // its own sheet is still there, and is not offered again afterwards
    assert.equal(await first.locator('.offer').count(), 0);
    assert.deepEqual([...first.faults, ...second.faults], []);
  },
};

let failed = 0;
await Promise.all(
  Object.entries(checks).map(async ([name, check]) => {
    try {
      await check();
      console.log('✓', name);
    } catch (error) {
      failed++;
      console.log('✗', name, '\n', error.message);
    }
  }),
);
await browser.close();
files.close();
process.exit(failed ? 1 : 0);
