// A question to the notes. Every claim in the answer leads to the page it came from.

import { composer } from './composer.js';
import { fill, h } from './dom.js';
import { topicTag } from './note.js';
import { call, noteById, pageOf, titleOf, topicOf } from './server.js';

export class Ask {
  #root;
  #field;
  #answer = h('div', { class: 'answer', 'aria-live': 'polite', hidden: true });

  constructor(root) {
    this.#root = root;
    const { form, field } = composer({
      placeholder: 'Например: второй закон Ньютона',
      label: 'Вопрос по записям',
      action: 'Спросить',
      send: (question) => this.#ask(question.trim()),
    });
    this.#field = field;
    field.maxLength = 500;
    root.append(h('h1', { class: 'greeting' }, 'Что найти в записях?'), this.#answer, form);
  }

  show() {
    if (matchMedia('(hover: hover)').matches) this.#field.focus(); // elsewhere it would call up the keyboard
  }

  async #ask(question) {
    this.#field.value = '';
    this.#field.blur();
    this.#field.placeholder = 'Ещё вопрос';
    this.#root.classList.add('answered');
    this.#answer.hidden = false;
    const asked = h('p', { class: 'asked' }, question);
    fill(this.#answer, asked, h('p', { class: 'hint' }, 'Ищу в записях…'));
    try {
      fill(this.#answer, asked, answerTo(await call('/api/ask', { question })));
    } catch (error) {
      this.#field.value = question;
      fill(this.#answer, asked, h('p', { class: 'hint' }, error.message));
    }
  }
}

function answerTo({ parts, sources }) {
  const notes = [...new Set(sources.map((source) => source.note))].filter(noteById);
  const number = (id) => notes.indexOf(id) + 1;
  const mark = (id) => h('a', { class: 'mark', href: `#/note/${id}`, 'aria-label': `Источник ${number(id)}` }, String(number(id)));
  return [
    h('p', { class: 'text' }, parts.flatMap((part) => [part.text, ...part.notes.filter((id) => notes.includes(id)).map(mark)])),
    ...notes.map((id) => sourceOf(noteById(id), number(id), sources.filter((source) => source.note === id))),
  ];
}

function sourceOf(note, number, sources) {
  const page = pageOf(note);
  const topic = topicOf(note);
  const at = new Date(page.at).toLocaleDateString('ru', { day: 'numeric', month: 'long' });
  const quotes = [...new Set(sources.map((source) => source.quote.trim()).filter(Boolean))];
  return h(
    'a',
    { class: 'source', href: `#/note/${note.id}` },
    h('span', { class: 'mark' }, String(number)),
    h(
      'span',
      { class: 'what' },
      h('b', {}, titleOf(note)),
      quotes.map((quote) => h(note.text.includes(quote) ? 'q' : 'span', { class: 'shows' }, quote)),
      h('span', { class: 'meta' }, topic && topicTag(topic), h('span', {}, at)),
    ),
    page.kind !== 'text' && h('img', { src: `/api/pages/${page.id}/reading`, 'data-kind': page.kind, alt: '', loading: 'lazy' }),
  );
}
