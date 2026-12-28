// A question to the notes. Every claim in the answer leads to the page it came from.

import { fill, h } from './dom.js';
import { topicTag } from './note.js';
import { call, noteById, pageOf, titleOf, topicOf } from './server.js';

export class Ask {
  #field = h('input', {
    class: 'field',
    type: 'search',
    placeholder: 'Например: что я записал про второй закон?',
    'aria-label': 'Вопрос по записям',
    enterkeyhint: 'search',
    maxlength: 500,
  });
  #send = h('button', { class: 'primary' }, 'Спросить');
  #answer = h('div', { class: 'answer', 'aria-live': 'polite' });

  constructor(root) {
    const form = h('form', { class: 'question', onsubmit: (event) => this.#ask(event) }, this.#field, this.#send);
    root.append(h('div', { class: 'column' }, form, this.#answer));
  }

  show() {
    if (matchMedia('(hover: hover)').matches) this.#field.focus(); // elsewhere it would call up the keyboard
  }

  async #ask(event) {
    event.preventDefault();
    const question = this.#field.value.trim();
    if (!question) return this.#field.focus();
    this.#field.blur();
    this.#send.disabled = true;
    fill(this.#answer, h('p', { class: 'hint' }, 'Ищу в записях…'));
    try {
      this.#show(await call('/api/ask', { question }));
    } catch (error) {
      fill(this.#answer, h('p', { class: 'doubt' }, error.message));
    } finally {
      this.#send.disabled = false;
    }
  }

  #show({ parts, sources }) {
    const notes = [...new Set(sources.map((source) => source.note))].filter(noteById);
    const mark = (id) => h('a', { class: 'mark', href: `#/note/${id}`, 'aria-label': `Источник ${notes.indexOf(id) + 1}` }, String(notes.indexOf(id) + 1));
    fill(
      this.#answer,
      h('p', { class: 'text' }, parts.flatMap((part) => [part.text, ...part.notes.filter((id) => notes.includes(id)).map(mark)])),
      ...notes.map((id, i) => sourceCard(noteById(id), i + 1, sources.filter((source) => source.note === id))),
    );
  }
}

function sourceCard(note, number, sources) {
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
      quotes.map((quote) => h('q', {}, quote)),
      h('span', { class: 'meta' }, topic && topicTag(topic), h('span', {}, at)),
    ),
    page.kind !== 'text' && h('img', { src: `/api/pages/${page.id}/reading`, alt: '', loading: 'lazy' }),
  );
}
