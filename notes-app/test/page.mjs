// The single page without a server, in a browser whose storage misbehaves the way Safari's does.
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

async function visit(context, before = () => {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.faults = [];
  page.on('pageerror', (error) => page.faults.push(error.stack));
  await page.addInitScript(breakable);
  await page.addInitScript(before);
  await page.goto(address);
  await page.waitForSelector('#sheet .paper');
  return page;
}

const newVisitor = () => browser.newContext({ viewport: { width: 1180, height: 820 } });
const library = (page) => page.evaluate(() => fetch('/api/library').then((answer) => answer.json()));
const titles = async (page) => (await library(page)).notes.map((note) => note.title);
const said = (page) => page.locator('#toasts').innerText();

async function write(page, text) {
  await page.click('[data-tool=type]');
  await page.keyboard.insertText(text);
  await page.click('#done');
  await page.waitForFunction(() => {
    const done = document.querySelector('#done');
    return done.disabled && done.textContent === 'Готово'; // the sheet is blank again
  });
}

const checks = {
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
