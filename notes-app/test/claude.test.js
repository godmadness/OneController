// The adapter for Claude against a local stand-in for the API: the real SDK, no key, no cost.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';

import { createClaude } from '../server/ai/claude.js';

const PNG = { type: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) };
const PAGE = { typed: '', image: PNG, topics: [], examples: [], known: [], labels: null, parts: null };
const FILED = { title: 'Второй закон', topic: 'Физика', related: [], doubt: '', sure: true };
const SEEN = 'Конспект: F = ma.\n• Рисунок: брусок на склоне.\n• К четвергу: задачи 12, 15';

let server;
let claude;
let answers; // what the stand-in says next: { status, body } each
let asked; // the requests it got

before(async () => {
  server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    asked.push({ url: request.url, headers: request.headers, body: JSON.parse(body) });
    const { status = 200, body: answer } = answers.shift();
    response.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
    response.end(JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  claude = createClaude(new Anthropic({ apiKey: 'test-key', baseURL }));
});
after(() => server.close());
beforeEach(() => {
  answers = [];
  asked = [];
});

const message = (content, stop_reason = 'end_turn') => ({
  body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
});
const text = (value) => ({ type: 'text', text: value });
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
const seen = (said) => message([thinking, text(said)]);
const filed = (...notes) => message([thinking, text(JSON.stringify({ notes }))]);
const failure = (status, type, said) => ({ status, body: { type: 'error', error: { type, message: said } } });
const textIn = (request) => request.body.messages[0].content.filter((block) => block.type === 'text').map((block) => block.text).join('\n\n');

describe('looking at a page', () => {
  const picturesIn = ({ body }) => body.messages[0].content.filter((block) => block.type === 'image');
  const NOTEBOOK = {
    topics: ['Физика', 'История'],
    examples: [
      { kind: 'label', text: 'p = mv', title: 'Импульс', topic: 'Физика', was: { title: 'Формула', topic: 'Математика' } },
      { kind: 'split', text: 'два дела сразу', title: '', topic: '' },
      { kind: 'join', text: 'одна тема', title: 'Одна', topic: 'Физика', was: { titles: ['А', 'Б'], topics: ['', ''] } },
    ],
    known: [{ id: 'n7', title: 'Третий закон', topic: 'Физика', text: 'Сила действия\nравна силе противодействия', sure: true }],
  };

  test('shows the picture first, and files what was seen afterwards', async () => {
    answers = [seen(SEEN), filed(FILED)];
    assert.deepEqual(await claude.read(PAGE), { notes: [{ text: SEEN, ...FILED }] });

    const [look, file] = asked;
    for (const { url, headers, body } of asked) {
      assert.equal(url, '/v1/messages');
      assert.equal(headers.authorization, 'Bearer test-key');
      assert.equal(body.model, 'claude-haiku-5-5');
      for (const refused of ['temperature', 'top_p', 'top_k', 'thinking']) assert.equal(refused in body, false);
    }
    assert.deepEqual(look.body.output_config, { effort: 'high' });
    assert.deepEqual(look.body.messages[0].content[0], {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: Buffer.from(PNG.bytes).toString('base64') },
    });
    assert.equal(file.body.output_config.format.type, 'json_schema');
    assert.deepEqual(picturesIn(file), []);
    assert.ok(textIn(file).includes(`<part_1>\n${SEEN}\n</part_1>`));
  });

  test('asks for the meaning of the page with its drawings, not for a typed copy', async () => {
    answers = [seen(SEEN), filed(FILED)];
    await claude.read(PAGE);
    const { system } = asked[0].body;
    assert.match(system, /photo of a diary page/);
    assert.match(system, /drawings, diagrams, tables/);
    assert.doesNotMatch(system, /word for word/);
  });

  test('keeps the notebook out of the look, and brings it in for filing', async () => {
    answers = [seen(SEEN), filed(FILED)];
    await claude.read({ ...PAGE, ...NOTEBOOK });
    assert.doesNotMatch(JSON.stringify(asked[0].body), /История|Импульс|Третий закон/);

    const said = textIn(asked[1]);
    assert.match(said, /<topics>\nФизика\nИстория\n<\/topics>/);
    assert.match(said, /"page":"p = mv","title":"Импульс","topic":"Физика","instead_of":\{"title":"Формула","topic":"Математика"\}/);
    assert.match(said, /"decision":"two notes, not one"/);
    assert.match(said, /"decision":"one note, not to be divided"/);
    assert.match(said, /"id":"n7","topic":"Физика","title":"Третий закон","begins":"Сила действия\\nравна силе противодействия"/);
  });

  test('makes two notes of a page with two subjects, and tidies what a small model leaves behind', async () => {
    const said = 'Законы Ньютона.\n\n---\n\n- **Второй:** F = ma\n\n**ANOTHER SUBJECT**\n\n## Покупки\n* Мел\n';
    answers = [seen(said), filed(FILED, { ...FILED, title: 'Покупки', topic: 'Дела' })];
    const { notes } = await claude.read(PAGE);
    assert.deepEqual(
      notes.map(({ title, text }) => [title, text]),
      [
        ['Второй закон', 'Законы Ньютона.\n• Второй: F = ma'],
        ['Покупки', 'Покупки\n• Мел'],
      ],
    );
    assert.match(textIn(asked[1]), /<part_2>\nПокупки\n• Мел\n<\/part_2>/);
  });

  test('a part that was left out while filing goes to the person', async () => {
    answers = [seen('Физика\nANOTHER SUBJECT\nПокупки'), filed(FILED)];
    const { notes } = await claude.read(PAGE);
    assert.deepEqual([notes[1].text, notes[1].sure, notes[1].title], ['Покупки', false, '']);
    assert.match(notes[1].doubt, /к какой теме/);
  });

  test('says how many notes there are once the person has decided it', async () => {
    const two = seen('А\nAnother subject:\nБ');
    answers = [two, filed(FILED, FILED), two, filed(FILED), seen('А'), filed(FILED)];
    assert.equal((await claude.read({ ...PAGE, parts: 2 })).notes.length, 2);
    const { notes } = await claude.read({ ...PAGE, parts: 1 });
    assert.deepEqual(notes.map((note) => note.text), ['А\nБ']); // it was told one, whatever it saw
    await claude.read({ ...PAGE, parts: 1, labels: [{ title: 'Моё', topic: 'Моя тема' }] });
    assert.match(textIn(asked[0]), /exactly 2 notes/);
    assert.match(textIn(asked[2]), /exactly one note/);
    assert.match(textIn(asked[5]), /already named[^\n]*\n\{"title":"Моё","topic":"Моя тема"\}/);
  });

  test('knows what was typed on a page with a drawing', async () => {
    answers = [seen(SEEN), filed(FILED)];
    await claude.read({ ...PAGE, typed: 'Кинетическая энергия\n' });
    assert.match(textIn(asked[0]), /<typed_text>\nКинетическая энергия\n<\/typed_text>/);
  });

  test('keeps typed text as it was typed', async () => {
    const typed = 'Кинетичиская  энергия\n\nс ошипкой';
    answers = [filed({ ...FILED, text: '' })];
    const { notes } = await claude.read({ ...PAGE, typed, image: null });
    assert.equal(notes[0].text, typed);
    assert.equal(asked.length, 1); // there is nothing to look at
    assert.match(textIn(asked[0]), /<typed_page>\nКинетичиская  энергия\n\nс ошипкой\n<\/typed_page>/);
  });

  test('takes the parts from the model when a typed page holds two subjects', async () => {
    answers = [filed({ ...FILED, text: 'физика' }, { ...FILED, text: 'покупки' })];
    const { notes } = await claude.read({ ...PAGE, typed: 'физика\n\nпокупки', image: null });
    assert.deepEqual(notes.map((note) => note.text), ['физика', 'покупки']);
  });

  test('does not call Claude for a page with nothing to look at', async () => {
    await assert.rejects(claude.read({ ...PAGE, image: null }), (error) => /Подпиши лист сам/.test(error.forPerson));
    assert.equal(asked.length, 0);
  });
});

describe('answering a question', () => {
  const picture = (byte) => async () => ({ type: 'image/png', bytes: new Uint8Array([byte]) });
  const notes = [
    { id: 'n1', page: 'p1', title: 'Второй закон', topic: 'Физика', text: 'Сила равна массе на ускорение.', sure: true, typed: true, at: '2026-12-01T10:00:00.000Z' },
    { id: 'n2', page: 'p2', title: 'Брусок', topic: 'Физика', text: 'Рисунок: сила трения вдоль склона.', sure: true, typed: false, picture: picture(2), at: '2026-12-02T10:00:00.000Z' },
    { id: 'n3', page: 'p2', title: 'Покупки', topic: 'Дела', text: 'Купить мел.', sure: false, typed: false, picture: picture(2), at: '2026-12-02T10:00:00.000Z' },
    { id: 'n4', page: 'p4', title: 'Кот', topic: '', text: 'Рисунок кота.', sure: true, typed: false, picture: picture(4), at: '2026-12-03T10:00:00.000Z' },
  ];
  const answered = (...answer) => message([thinking, text(JSON.stringify({ answer }))]);
  const picturesIn = ({ body }) => body.messages[0].content.filter((block) => block.type === 'image').map((block) => [...Buffer.from(block.source.data, 'base64')]);

  test('gives the notes as text, the closest pages as pictures, and gets links to the notes back', async () => {
    answers = [answered({ text: 'Сила это масса на ускорение.', from: [{ note: 'n1', shows: ' Сила равна массе ' }] }, { text: 'На склоне есть трение', from: [{ note: 'n2', shows: 'стрелка вдоль склона' }, { note: 'n2', shows: 'подпись' }] }, { text: '.', from: [] })];
    const answer = await claude.ask({ question: 'что такое сила?', notes });
    assert.deepEqual(answer, {
      parts: [
        { text: 'Сила это масса на ускорение.', notes: ['n1'] },
        { text: ' На склоне есть трение', notes: ['n2'] },
        { text: '.', notes: [] },
      ],
      sources: [
        { note: 'n1', quote: 'Сила равна массе' },
        { note: 'n2', quote: 'стрелка вдоль склона' },
        { note: 'n2', quote: 'подпись' },
      ],
    });

    const said = textIn(asked[0]);
    assert.match(said, /\{"id":"n1","title":"Второй закон","topic":"Физика","written":"2026-12-01","text":"Сила равна массе на ускорение\."\}/);
    assert.match(said, /"id":"n2".*"seen":"Рисунок: сила трения вдоль склона\."/);
    assert.match(said, /Picture 1 is the page of n2\.\nToday is \d{4}-\d\d-\d\d\.\nQuestion: что такое сила\?$/);
    assert.deepEqual(picturesIn(asked[0]), [[2]]); // the cat has nothing to do with it
    assert.deepEqual(asked[0].body.messages[0].content[0].cache_control, { type: 'ephemeral' });
  });

  test('looks at the newest pages when no word of the question is in the notes', async () => {
    answers = [answered({ text: 'A cat.', from: [{ note: 'n4', shows: 'кот' }] })];
    await claude.ask({ question: 'which animal did I draw?', notes });
    assert.deepEqual(picturesIn(asked[0]), [[4], [2]]);
    assert.match(textIn(asked[0]), /Picture 1 is the page of n4\.\nPicture 2 is the page of n3 and n2\./);
  });

  test('answers without a picture that can not be opened', async () => {
    answers = [answered({ text: 'Ответ', from: [] })];
    const lost = { ...notes[1], picture: async () => assert.fail('gone') };
    await claude.ask({ question: 'трение', notes: [notes[0], lost] });
    assert.deepEqual(picturesIn(asked[0]), []);
  });

  test('picks the closest and the newest notes when there are too many', async () => {
    const filler = 'слово '.repeat(1000);
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, page: `p${i}`, title: `Лист ${i}`, topic: '', text: filler, sure: true, typed: true, at: '2026-12-01T10:00:00.000Z' }));
    many[3].text = 'Фотосинтез идёт в хлоропластах.';
    answers = [answered({ text: 'Ответ', from: [{ note: 'n3', shows: 'Фотосинтез' }] })];
    const { sources } = await claude.ask({ question: 'где идёт фотосинтез?', notes: many });

    const said = textIn(asked[0]);
    assert.ok(said.length < 110_000);
    assert.ok(said.includes('"Лист 3"') && said.includes('"Лист 59"') && !said.includes('"Лист 10"'));
    assert.equal(sources[0].note, 'n3');
  });
});

describe('when something goes wrong', () => {
  const said = async (...given) => {
    answers = given;
    return claude.read(PAGE).then(
      () => assert.fail('should have been refused'),
      (error) => error.forPerson,
    );
  };

  test('the person gets a reason, not a stack trace', async () => {
    assert.match(await said(message([], 'refusal')), /отказался/);
    assert.match(await said(message([text('Конспект')], 'max_tokens')), /Слишком длинно/);
    assert.match(await said(message([text(' \n---\n ')])), /непонятно/);
    assert.match(await said(seen(SEEN), message([text('{}')], 'schema_enforcement_failed')), /непонятно/);
    assert.match(await said(seen(SEEN), message([text('не JSON')])), /непонятно/);
    assert.match(await said(failure(401, 'authentication_error', 'invalid x-api-key')), /не принял ключ/);
    assert.match(await said(failure(400, 'invalid_request_error', 'Your credit balance is too low')), /кончились деньги/);
    assert.match(await said(failure(400, 'invalid_request_error', 'bad image')), /не смог/);
  });

  test('a busy API is tried again before giving up', async () => {
    const busy = failure(529, 'overloaded_error', 'Overloaded');
    const slowDown = failure(429, 'rate_limit_error', 'Slow down');
    answers = [busy, seen(SEEN), busy, filed(FILED)];
    assert.equal((await claude.read(PAGE)).notes[0].title, FILED.title);
    assert.equal(asked.length, 4);
    assert.match(await said(busy, busy, busy), /перегружен/);
    assert.match(await said(slowDown, slowDown, slowDown), /много запросов/);
  });

  test('no connection is told apart from a bad answer', async () => {
    const lost = createClaude(new Anthropic({ apiKey: 'test-key', baseURL: 'http://127.0.0.1:1', maxRetries: 0 }));
    await assert.rejects(lost.read(PAGE), (error) => /не достучался/.test(error.forPerson));
  });
});
