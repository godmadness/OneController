// The adapter for Claude against a local stand-in for the API: the real SDK, no key, no cost.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';

import { createClaude } from '../server/ai/claude.js';

const PNG = { type: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) };
const PAGE = { typed: '', image: PNG, topics: [], examples: [], known: [], labels: null, parts: null };
const NOTE = { text: 'F = ma', title: 'Второй закон', topic: 'Физика', related: [], doubt: '', sure: true };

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
const text = (value, citations = null) => ({ type: 'text', text: value, citations });
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
const filed = (...notes) => message([thinking, text(JSON.stringify({ notes }))]);
const failure = (status, type, said) => ({ status, body: { type: 'error', error: { type, message: said } } });
const textIn = (request) => request.body.messages[0].content.find((block) => block.type === 'text').text;

describe('reading a page', () => {
  test('sends the picture and gets notes back, also when thinking comes first', async () => {
    answers = [filed(NOTE)];
    assert.deepEqual(await claude.read(PAGE), { notes: [NOTE] });

    const [{ url, headers, body }] = asked;
    assert.equal(url, '/v1/messages');
    assert.equal(headers.authorization, 'Bearer test-key');
    assert.equal(body.model, 'claude-haiku-5-5');
    assert.equal(body.output_config.format.type, 'json_schema');
    assert.deepEqual(body.messages[0].content[0], {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: Buffer.from(PNG.bytes).toString('base64') },
    });
    for (const refused of ['temperature', 'top_p', 'top_k', 'thinking']) assert.equal(refused in body, false);
  });

  test('shows the topics, the corrections and the earlier notes', async () => {
    answers = [filed(NOTE)];
    await claude.read({
      ...PAGE,
      topics: ['Физика', 'История'],
      examples: [
        { kind: 'label', text: 'p = mv', title: 'Импульс', topic: 'Физика', was: { title: 'Формула', topic: 'Математика' } },
        { kind: 'split', text: 'два дела сразу', title: '', topic: '' },
        { kind: 'join', text: 'одна тема', title: 'Одна', topic: 'Физика', was: { titles: ['А', 'Б'], topics: ['', ''] } },
      ],
      known: [{ id: 'n7', title: 'Третий закон', topic: 'Физика', text: 'Сила действия\nравна силе противодействия', sure: true }],
    });
    const said = textIn(asked[0]);
    assert.match(said, /<topics>\nФизика\nИстория\n<\/topics>/);
    assert.match(said, /"page":"p = mv","title":"Импульс","topic":"Физика","instead_of":\{"title":"Формула","topic":"Математика"\}/);
    assert.match(said, /"decision":"two notes, not one"/);
    assert.match(said, /"decision":"one note, not to be divided"/);
    assert.match(said, /"id":"n7","topic":"Физика","title":"Третий закон","begins":"Сила действия\\nравна силе противодействия"/);
    assert.match(said, /<typed_text>\nnone\n<\/typed_text>/);
  });

  test('says how many notes there are once the person has decided it', async () => {
    answers = [filed(NOTE, NOTE), filed(NOTE), filed(NOTE)];
    await claude.read({ ...PAGE, parts: 2 });
    await claude.read({ ...PAGE, parts: 1 });
    await claude.read({ ...PAGE, parts: 1, labels: [{ title: 'Моё', topic: 'Моя тема' }] });
    assert.match(textIn(asked[0]), /exactly 2 notes/);
    assert.match(textIn(asked[1]), /exactly one note/);
    assert.match(textIn(asked[2]), /already named[^\n]*\n\{"title":"Моё","topic":"Моя тема"\}/);
  });

  test('keeps typed text as it was typed', async () => {
    const typed = 'Кинетичиская  энергия\n\nс ошипкой';
    answers = [filed({ ...NOTE, text: 'Кинетическая энергия с ошибкой' })];
    const { notes } = await claude.read({ ...PAGE, typed, image: null });
    assert.equal(notes[0].text, typed);
    assert.equal(asked[0].body.messages[0].content.length, 1);
  });

  test('takes the parts from the model when a typed page holds two subjects', async () => {
    answers = [filed({ ...NOTE, text: 'физика' }, { ...NOTE, text: 'покупки' })];
    const { notes } = await claude.read({ ...PAGE, typed: 'физика\n\nпокупки', image: null });
    assert.deepEqual(notes.map((note) => note.text), ['физика', 'покупки']);
  });

  test('does not call Claude for a page with nothing to read', async () => {
    await assert.rejects(claude.read({ ...PAGE, image: null }), (error) => /Подпиши лист сам/.test(error.forPerson));
    assert.equal(asked.length, 0);
  });
});

describe('answering a question', () => {
  const notes = [
    { id: 'n1', title: 'Второй закон', topic: 'Физика', text: 'Сила равна массе на ускорение.', sure: true, at: '2026-12-01T10:00:00.000Z' },
    { id: 'n2', title: '', topic: '', text: 'Купить мел.', sure: false, at: '2026-12-02T10:00:00.000Z' },
  ];
  const cite = (index, quote) => ({ type: 'char_location', cited_text: quote, document_index: index, document_title: null, start_char_index: 0, end_char_index: 5 });

  test('sends the notes as documents and turns citations into links', async () => {
    answers = [message([thinking, text('Сила это масса на ускорение', [cite(0, 'Сила равна массе на ускорение. ')]), text('. Ещё нужен мел', [cite(1, 'Купить мел.')]), text('.')])];
    const answer = await claude.ask({ question: 'что такое сила?', notes });
    assert.deepEqual(answer, {
      parts: [
        { text: 'Сила это масса на ускорение', notes: ['n1'] },
        { text: '. Ещё нужен мел', notes: ['n2'] },
        { text: '.', notes: [] },
      ],
      sources: [
        { note: 'n1', quote: 'Сила равна массе на ускорение.' },
        { note: 'n2', quote: 'Купить мел.' },
      ],
    });

    const { body } = asked[0];
    const [first, second, question] = body.messages[0].content;
    assert.deepEqual(first, {
      type: 'document',
      title: 'Второй закон',
      context: 'Topic: Физика. Written on 2026-12-01.',
      source: { type: 'text', media_type: 'text/plain', data: 'Сила равна массе на ускорение.' },
      citations: { enabled: true },
    });
    assert.equal(second.title, 'Без заголовка');
    assert.deepEqual(second.cache_control, { type: 'ephemeral' });
    assert.match(question.text, /^Today is \d{4}-\d\d-\d\d\.\n\nQuestion: что такое сила\?$/);
    assert.equal('format' in body.output_config, false); // can't be combined with citations
  });

  test('picks the closest and the newest notes when there are too many', async () => {
    const filler = 'слово '.repeat(1000);
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, title: `Лист ${i}`, topic: '', text: filler, sure: true, at: '2026-12-01T10:00:00.000Z' }));
    many[3].text = 'Фотосинтез идёт в хлоропластах.';
    answers = [message([text('Ответ', [cite(0, 'Фотосинтез')])])];
    const { sources } = await claude.ask({ question: 'где идёт фотосинтез?', notes: many });

    const titles = asked[0].body.messages[0].content.filter((block) => block.type === 'document').map((block) => block.title);
    const size = asked[0].body.messages[0].content.reduce((sum, block) => sum + (block.source?.data.length ?? 0), 0);
    assert.ok(size < 120_000);
    assert.ok(titles.includes('Лист 3') && titles.includes('Лист 59') && !titles.includes('Лист 10'));
    assert.equal(sources[0].note, 'n3'); // the index counts what was sent, not what is in the notebook
  });
});

describe('when something goes wrong', () => {
  const said = async (answer, times = 1) => {
    answers = Array(times).fill(answer);
    return claude.read(PAGE).then(
      () => assert.fail('should have been refused'),
      (error) => error.forPerson,
    );
  };

  test('the person gets a reason, not a stack trace', async () => {
    assert.match(await said(message([], 'refusal')), /отказался/);
    assert.match(await said(message([text('{"notes": [')], 'max_tokens')), /Слишком длинно/);
    assert.match(await said(message([text('{}')], 'schema_enforcement_failed')), /непонятно/);
    assert.match(await said(message([text('не JSON')])), /непонятно/);
    assert.match(await said(failure(401, 'authentication_error', 'invalid x-api-key')), /не принял ключ/);
    assert.match(await said(failure(400, 'invalid_request_error', 'Your credit balance is too low')), /кончились деньги/);
    assert.match(await said(failure(400, 'invalid_request_error', 'bad image')), /не смог/);
  });

  test('a busy API is tried again before giving up', async () => {
    answers = [failure(529, 'overloaded_error', 'Overloaded'), filed(NOTE)];
    assert.equal((await claude.read(PAGE)).notes[0].title, NOTE.title);
    assert.equal(asked.length, 2);
    assert.match(await said(failure(529, 'overloaded_error', 'Overloaded'), 3), /перегружен/);
    assert.match(await said(failure(429, 'rate_limit_error', 'Slow down'), 3), /много запросов/);
  });

  test('no connection is told apart from a bad answer', async () => {
    const lost = createClaude(new Anthropic({ apiKey: 'test-key', baseURL: 'http://127.0.0.1:1', maxRetries: 0 }));
    await assert.rejects(lost.read(PAGE), (error) => /не достучался/.test(error.forPerson));
  });
});
