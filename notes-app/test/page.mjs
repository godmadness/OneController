// The single page without a server, in a browser whose storage misbehaves the way Safari's does,
// and with a stand-in for the Claude that claude.ai offers to pages.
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

const files = http.createServer(async (request, response) => {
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
  window.claude = { use: async (name) => (name === 'sample' ? sample : null) };
}

async function visit(context, answers) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.faults = [];
  page.on('pageerror', (error) => page.faults.push(error.stack));
  await page.addInitScript(breakable);
  if (answers) await page.addInitScript(claudeFor, answers);
  await page.goto(address);
  await page.waitForSelector('#sheet .paper');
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
async function draw(page, { lines = 7, wide = 1000 } = {}) {
  const { x, y } = await page.locator('#sheet .paper').boundingBox();
  for (let line = 0; line < lines; line++) {
    await page.mouse.move(x + 60, y + 90 + line * 90);
    await page.mouse.down();
    for (let i = 1; i <= wide / 20; i++) await page.mouse.move(x + 60 + i * 20, y + 90 + line * 90 + (i % 2) * 14);
    await page.mouse.up();
  }
  await finish(page);
}

/** The newest page and its note, once nothing waits to be read. */
async function reading(page) {
  for (let tries = 0; tries < 100; tries++) {
    const { pages, notes } = await library(page);
    if (pages.every(({ state }) => state !== 'waiting')) return { page: pages.at(-1), note: notes.at(-1) };
    await page.waitForTimeout(50);
  }
  throw new Error('a page is still waiting');
}

const SEEN = 'Конспект про волны.\n• Рисунок: семь волн.\n• Стрелка ведёт к гребню.';
const FILED = { notes: [{ title: 'Волны', topic: 'Физика', related: ['n2', 'n999'], doubt: '', sure: true }] };

const checks = {
  async 'Claude looks at the whole page and at its halves, and the note says what is on it'() {
    const page = await visit(await newVisitor(), [SEEN, FILED, { answer: [{ text: 'Семь волн.', from: [{ note: 'n37', shows: 'рисунок с волнами' }] }] }]);
    await draw(page);
    const { note } = await reading(page);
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

  async 'of two windows with one notebook only the newest writes'() {
    const context = await newVisitor();
    const first = await visit(context);
    const second = await visit(context);
    await first.getByText('Тетрадь открыта в другом окне').waitFor();
    await write(second, 'Из второго окна');
    await first.getByRole('button', { name: 'Продолжить здесь' }).click();
    await second.getByText('Тетрадь открыта в другом окне').waitFor();
    await first.waitForSelector('#sheet .paper');
    assert.equal((await titles(first)).at(-1), 'Из второго окна');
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
