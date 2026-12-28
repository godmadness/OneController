import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, describe, test } from 'node:test';

import { createStub } from '../server/ai/stub.js';
import { Library } from '../server/library.js';
import { FileStore } from '../server/store.js';

const INK = { type: 'image/png', bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) };
const NEWTON = 'Второй закон Ньютона\nСила равна массе, умноженной на ускорение.';
const TWO_TOPICS =
  'Производная функции\nПредел отношения, уравнение касательной.\n\nНаполеон\nИмперия, битва при Ватерлоо, король и договор 1815.';

let dir;
let store;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'notes-'));
  store = new FileStore(dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const open = (reader = createStub()) => Library.open({ store, reader });
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function typed(library, text) {
  const page = await library.addPage({ from: 'sheet', paper: 'lines', typed: text });
  await library.idle();
  return notesOf(library, page);
}

async function drawn(library, original = INK) {
  const page = await library.addPage({ from: 'sheet', paper: 'grid', original, reading: INK });
  await library.idle();
  return notesOf(library, page);
}

function notesOf(library, page) {
  const { notes, topics } = library.snapshot();
  return notes
    .filter((note) => note.page === page)
    .map((note) => ({ ...note, topic: topics.find((topic) => topic.id === note.topic)?.name ?? null }));
}

/** A reader that answers whatever the test tells it to, and records what it was asked. */
function fakeReader(answers) {
  const calls = [];
  return {
    name: 'fake',
    calls,
    async read(request) {
      calls.push(structuredClone(request));
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return { notes: answer.map((note) => ({ related: [], sure: true, doubt: '', ...note })) };
    },
  };
}

describe('the original', () => {
  test('stays byte for byte the same through reading, corrections and re-reading', async () => {
    const library = await open();
    const [note] = await drawn(library);
    const file = path.join(dir, 'originals', `${note.page}.png`);
    const before = sha(await readFile(file));

    await library.label(note.id, { title: 'Законы', topic: 'Физика' });
    await library.split(note.page);
    await library.idle();
    await library.join(note.page, note.id);
    await library.retry(note.page);
    await library.idle();

    assert.equal(sha(await readFile(file)), before);
    assert.equal(sha((await library.openOriginal(note.page)).bytes), sha(INK.bytes));
  });

  test('can only be written once', async () => {
    await store.load();
    await store.keepOriginal('p1', INK);
    await assert.rejects(store.keepOriginal('p1', { ...INK, bytes: new Uint8Array([0]) }), { code: 'EEXIST' });
    assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'originals', 'p1.png'))), INK.bytes);
  });

  test('is not overwritten when notes.json is lost and numbering starts again', async () => {
    const [first] = await drawn(await open());
    await rm(path.join(dir, 'notes.json'));
    const [second] = await drawn(await open(), { ...INK, bytes: new Uint8Array([9, 9]) });

    assert.notEqual(second.page, first.page);
    assert.equal(sha(await readFile(path.join(dir, 'originals', `${first.page}.png`))), sha(INK.bytes));
  });

  test('keeps typed text exactly, spaces included', async () => {
    const library = await open();
    const [note] = await typed(library, '  два пробела\n\n\nи пустые строки  ');
    assert.equal(new TextDecoder().decode((await library.openOriginal(note.page)).bytes), '  два пробела\n\n\nи пустые строки  ');
  });
});

describe('sorting with the stub', () => {
  test('gives a typed page a title and a topic', async () => {
    const [note, ...rest] = await typed(await open(), NEWTON);
    assert.equal(rest.length, 0);
    assert.equal(note.title, 'Второй закон Ньютона');
    assert.equal(note.topic, 'Физика');
    assert.equal(note.sure, true);
  });

  test('divides a page only when it holds two topics', async () => {
    const library = await open();
    assert.deepEqual((await typed(library, TWO_TOPICS)).map((note) => note.topic), ['Математика', 'История']);
    assert.equal((await typed(library, `${NEWTON}\n\nЕсть ещё масса покоя.\n\nИ энергия.`)).length, 1);
  });

  test('sends handwriting it cannot read to review instead of guessing', async () => {
    const [note] = await drawn(await open());
    assert.equal(note.sure, false);
    assert.equal(note.topic, null);
    assert.match(note.doubt, /не читает почерк/);
  });

  test('admits it does not know an unfamiliar text', async () => {
    const library = await open();
    await typed(library, NEWTON);
    const [note] = await typed(library, 'странная мысль про облака');
    assert.equal(note.sure, false);
    assert.equal(note.topic, null);
  });

  test('links similar notes', async () => {
    const library = await open();
    const [first] = await typed(library, NEWTON);
    const [second] = await typed(library, 'Третий закон Ньютона\nСила действия равна силе противодействия.');
    assert.deepEqual(second.links, [first.id]);
  });
});

describe('corrections', () => {
  test('teach the next similar note', async () => {
    const library = await open();
    const [first] = await typed(library, 'Кадр из фильма\nСвет слева, камера внизу, тень длинная');
    assert.equal(first.sure, false);

    await library.label(first.id, { title: 'Свет в кадре', topic: 'кино' });
    const [second] = await typed(library, 'Ещё про фильм\nКамера внизу, свет сзади, тень короткая');
    assert.equal(second.topic, 'Кино');
    assert.equal(second.sure, true);
    assert.equal(library.snapshot().learned, 1);
  });

  test('are passed to the reader with what was wrong and what is right', async () => {
    const reader = fakeReader([[{ text: 'F = ma', title: 'Формула', topic: 'Математика' }], [{ text: 'x', title: 'x', topic: 'Физика' }]]);
    const library = await open(reader);
    const [note] = await drawn(library);
    await library.label(note.id, { title: 'Второй закон', topic: 'Физика' });
    await drawn(library);

    const [example] = reader.calls[1].examples;
    assert.deepEqual(example.was, { title: 'Формула', topic: 'Математика' });
    assert.deepEqual([example.title, example.topic, example.text], ['Второй закон', 'Физика', 'F = ma']);
  });

  test('survive the page being read again', async () => {
    const reader = fakeReader([
      [{ text: 'a', title: 'Не то', topic: 'Не то' }],
      [{ text: 'better text', title: 'Опять не то', topic: 'Опять не то' }],
    ]);
    const library = await open(reader);
    const [note] = await drawn(library);
    await library.label(note.id, { title: 'Моё', topic: 'Моя тема' });
    await library.retry(note.page);
    await library.idle();

    const [after] = notesOf(library, note.page);
    assert.deepEqual([after.title, after.topic, after.text], ['Моё', 'Моя тема', 'better text']);
    assert.deepEqual(reader.calls[1].labels, [{ title: 'Моё', topic: 'Моя тема' }]);
  });

  test('made while the page is still being read are not undone by it', async () => {
    let finish;
    const reader = {
      name: 'slow',
      read: () => new Promise((resolve) => (finish = () => resolve({ notes: [one('Первая'), one('Вторая')] }))),
    };
    const one = (title) => ({ text: title, title, topic: 'Чужая', related: [], sure: true, doubt: '' });
    const library = await open(reader);
    const page = await library.addPage({ from: 'sheet', paper: 'blank', original: INK, reading: INK });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [note] = notesOf(library, page);
    await library.label(note.id, { title: 'Моё', topic: 'Моя тема' });
    finish();
    await library.idle();

    const after = notesOf(library, page);
    assert.equal(after.length, 1);
    assert.deepEqual([after[0].title, after[0].topic], ['Моё', 'Моя тема']);
  });

  test('"two topics" divides a page and "one note" puts it back', async () => {
    const library = await open();
    const [whole] = await typed(library, 'Первая мысль\nВторая мысль');
    await library.split(whole.page);
    await library.idle();
    const halves = notesOf(library, whole.page);
    assert.deepEqual(halves.map((note) => note.text), ['Первая мысль', 'Вторая мысль']);

    await library.join(whole.page, halves[1].id);
    const joined = notesOf(library, whole.page);
    assert.equal(joined.length, 1);
    assert.equal(joined[0].id, halves[1].id);
    assert.equal(joined[0].text, 'Первая мысль\n\nВторая мысль');
  });
});

describe('the notebook', () => {
  test('is still there after a restart, and finishes pages that were waiting', async () => {
    const never = { name: 'stub', read: () => new Promise(() => {}) };
    const first = await open(never);
    const page = await first.addPage({ from: 'phone', paper: 'blank', typed: NEWTON });
    assert.equal(first.snapshot().pages[0].state, 'waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));

    const second = await open();
    await second.idle();
    assert.equal(second.snapshot().pages[0].state, 'done');
    assert.equal(notesOf(second, page)[0].topic, 'Физика');
  });

  test('reads old pages again once a real reader replaces the stub', async () => {
    const [note] = await drawn(await open());
    const library = await open(fakeReader([[{ text: 'E = mc²', title: 'Энергия покоя', topic: 'Физика' }]]));
    await library.idle();
    assert.equal(notesOf(library, note.page)[0].title, 'Энергия покоя');
  });

  test('looks again at pictures that an earlier kind of reader has read, and keeps the old reading if that fails', async () => {
    const earlier = fakeReader([[{ text: 'F = та', title: 'Старое', topic: 'Т' }], [{ text: 'x', title: 'Напечатано', topic: 'Т' }]]);
    const first = await open(earlier);
    const [note] = await drawn(first);
    await typed(first, 'Напечатанный лист');

    const later = (answers) => ({ ...fakeReader(answers), name: 'later' });
    const failing = later([new Error('no connection')]);
    const second = await open(failing);
    await second.idle();
    assert.equal(failing.calls.length, 1); // typed text needs no second look
    assert.deepEqual([second.snapshot().pages[0].state, notesOf(second, note.page)[0].title], ['done', 'Старое']);

    const third = await open(later([[{ text: 'F = ma', title: 'Новое', topic: 'Т' }]]));
    await third.idle();
    assert.equal(notesOf(third, note.page)[0].title, 'Новое');
    const calm = later([]);
    await (await open(calm)).idle();
    assert.equal(calm.calls.length, 0);
  });

  test('keeps the page when reading fails, and says so', async () => {
    const failure = Object.assign(new Error('secret detail'), { forPerson: 'Ключ не подошёл.' });
    const library = await open(fakeReader([failure, [{ text: 'ok', title: 'Ок', topic: 'Т' }]]));
    const [note] = await drawn(library);
    assert.deepEqual([library.snapshot().pages[0].state, library.snapshot().pages[0].problem], ['failed', 'Ключ не подошёл.']);

    await library.retry(note.page);
    await library.idle();
    assert.equal(library.snapshot().pages[0].state, 'done');
    assert.equal(library.snapshot().pages[0].problem, undefined);
  });

  test('tries an unread page again at the next start', async () => {
    const [note] = await drawn(await open(fakeReader([new Error('no money')])));
    const library = await open(fakeReader([[{ text: 'ok', title: 'Прочитан', topic: 'Т' }]]));
    await library.idle();
    assert.equal(library.snapshot().pages[0].state, 'done');
    assert.equal(notesOf(library, note.page)[0].title, 'Прочитан');
  });

  test('gives eight topics their own colour and the rest a neutral one', async () => {
    const topics = Array.from({ length: 10 }, (_, i) => [{ text: `t${i}`, title: `t${i}`, topic: `Тема ${i}` }]);
    const library = await open(fakeReader(topics));
    for (let i = 0; i < 10; i++) await drawn(library);
    assert.deepEqual(library.snapshot().topics.map((topic) => topic.colour), [0, 1, 2, 3, 4, 5, 6, 7, 8, 8]);
  });

  test('refuses an empty page', async () => {
    await assert.rejects((await open()).addPage({ from: 'sheet', paper: 'blank', typed: ' \n' }), { status: 400 });
  });
});

describe('a question', () => {
  test('comes to the reader with a way to look at the page itself', async () => {
    const reader = fakeReader([[{ text: 'Рисунок', title: 'Рисунок', topic: 'Т' }], [{ text: 'x', title: 'Текст', topic: 'Т' }]]);
    reader.ask = async ({ notes }) => {
      assert.deepEqual(notes.map((note) => note.typed), [false, true]);
      assert.deepEqual([...(await notes[0].picture()).bytes], [...INK.bytes]);
      assert.ok(!notes[1].picture);
      return { parts: [{ text: 'Вот', notes: [notes[0].id, 'n999'] }], sources: [{ note: 'n999', quote: '' }] };
    };
    const library = await open(reader);
    const [note] = await drawn(library);
    await typed(library, 'Текст');
    assert.deepEqual(await library.ask('что нарисовано?'), { parts: [{ text: 'Вот', notes: [note.id] }], sources: [] });
  });
});

describe('questions to the stub', () => {
  test('are answered with quotes that point to their notes', async () => {
    const library = await open();
    const [note] = await typed(library, NEWTON);
    await typed(library, TWO_TOPICS);
    const answer = await library.ask('чему равна сила?');
    assert.equal(answer.sources[0].note, note.id);
    assert.match(answer.sources[0].quote, /Сила равна массе/);
  });

  test('get an honest "not found"', async () => {
    const library = await open();
    await typed(library, NEWTON);
    const answer = await library.ask('рецепт пиццы');
    assert.deepEqual(answer.sources, []);
    assert.match(answer.parts[0].text, /не нашлось/);
  });
});

describe('one notebook on two devices', () => {
  const travel = (value) => JSON.parse(JSON.stringify(value)); // the way it goes through a storage
  let other;
  let elsewhere;
  beforeEach(async () => {
    other = await mkdtemp(path.join(tmpdir(), 'notes-'));
    const far = { next: 1000, pages: [], notes: [], topics: [], examples: [] }; // no id is given twice
    await writeFile(path.join(other, 'notes.json'), JSON.stringify(far));
    elsewhere = await Library.open({ store: new FileStore(other), reader: createStub() });
  });
  afterEach(() => rm(other, { recursive: true, force: true }));

  test('a page arrives with its notes, topics and corrections', async () => {
    const library = await open();
    await typed(library, NEWTON);
    const [divided] = await typed(library, TWO_TOPICS);
    await library.label(divided.id, { title: 'Касательная', topic: 'Анализ' });

    await typed(elsewhere, 'ДНК\nГен это участок с рецептом белка в клетке.');
    const [, leaf] = travel(library.leaves());
    await elsewhere.take([leaf]);

    const arrived = notesOf(elsewhere, divided.page);
    assert.deepEqual(arrived.map(({ topic }) => topic), ['Анализ', 'История']);
    assert.deepEqual([arrived[0].title, elsewhere.snapshot().learned], ['Касательная', 1]);
    assert.equal(elsewhere.snapshot().topics.find(({ name }) => name === 'Анализ').colour, leaf.notes[0].topic.colour);
    assert.deepEqual(travel(elsewhere.leaves()).find(({ page }) => page.id === divided.page), leaf); // nothing was lost on the way
  });

  test('a page that was joined elsewhere loses its second note here, and links follow', async () => {
    const library = await open();
    const [first, second] = await typed(library, TWO_TOPICS);
    await elsewhere.take(travel(library.leaves()));
    const [third] = await typed(elsewhere, 'Наполеон и Ватерлоо\nИмперия, битва, король и договор.');
    assert.deepEqual(third.links, [second.id]);
    await library.join(first.page, first.id);
    await elsewhere.take(travel(library.leaves()));
    assert.deepEqual(notesOf(elsewhere, first.page).map(({ id, sure }) => [id, sure]), [[first.id, true]]);
    assert.deepEqual(notesOf(elsewhere, third.page)[0].links, [first.id]);
  });

  test('a page that is being read elsewhere waits, and is read here only when asked', async () => {
    const library = await open();
    await typed(library, NEWTON);
    const leaves = travel(library.leaves());
    leaves[0].page.state = 'waiting';
    await elsewhere.take(leaves, { revisit: true });
    await elsewhere.idle();
    assert.equal(elsewhere.snapshot().pages[0].state, 'waiting');
    await elsewhere.retry(leaves[0].page.id);
    await elsewhere.idle();
    assert.equal(elsewhere.snapshot().pages[0].state, 'done');
  });

  test('a page that failed elsewhere gets another chance only at the start', async () => {
    const library = await open();
    await typed(library, NEWTON);
    const leaves = travel(library.leaves());
    Object.assign(leaves[0].page, { state: 'failed', problem: 'Не вышло.' });
    await elsewhere.take(leaves);
    assert.deepEqual([elsewhere.snapshot().pages[0].state, elsewhere.snapshot().pages[0].problem], ['failed', 'Не вышло.']);
    await elsewhere.take(leaves, { revisit: true });
    await elsewhere.idle();
    assert.deepEqual([elsewhere.snapshot().pages[0].state, elsewhere.snapshot().pages[0].problem], ['done', undefined]);
  });
});
