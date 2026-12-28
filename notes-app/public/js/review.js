// «Разобрать»: the notes the reader was not sure about, one card each.

import { h, icon, toast } from './dom.js';
import { labelForm } from './label.js';
import { change, library, pageOf, unsure } from './server.js';

export class Review {
  #list = h('div', { class: 'cards' });
  #done = h('p', { class: 'hint' }, 'Разбирать нечего. Сюда попадают записи, в которых ИИ не уверен.');
  #learned = h('p', { class: 'hint' });
  #cards = new Map(); // note id → { element, state }

  constructor(root) {
    root.append(
      h('header', {}, h('h2', {}, 'Разобрать'), h('a', { class: 'tool', href: '#/graph', 'aria-label': 'Закрыть' }, icon('close'))),
      this.#done,
      this.#list,
      this.#learned,
    );
  }

  /** Cards the person may be filling in stay untouched: only new ones come and sorted ones go. */
  update() {
    const notes = unsure();
    const kept = new Map(notes.map((note) => [note.id, `${note.doubt}|${note.title}|${note.topic}|${pageOf(note).problem ?? ''}`]));
    for (const [id, card] of this.#cards) {
      if (kept.get(id) === card.state) continue;
      card.element.remove();
      this.#cards.delete(id);
    }
    for (const note of notes) {
      if (this.#cards.has(note.id)) continue;
      const element = cardFor(note);
      this.#cards.set(note.id, { element, state: kept.get(note.id) });
      this.#list.append(element);
    }
    this.#done.hidden = notes.length > 0;
    this.#learned.hidden = !library.learned;
    this.#learned.textContent = `Запомнено примеров: ${library.learned}. ИИ смотрит на них, когда читает новый лист.`;
  }
}

function cardFor(note) {
  const page = pageOf(note);
  const peek =
    page.kind === 'text'
      ? h('span', { class: 'excerpt' }, note.text.slice(0, 220))
      : h('img', { src: `/api/pages/${page.id}/reading`, 'data-kind': page.kind, alt: 'Лист', loading: 'lazy' });
  return h(
    'article',
    { class: 'card' },
    h('a', { class: 'peek', href: `#/note/${note.id}`, 'aria-label': 'Открыть оригинал' }, peek),
    h('p', { class: 'doubt' }, page.problem ?? note.doubt),
    page.problem && retryButton(page.id),
    labelForm(note.id),
  );
}

export function retryButton(pageId) {
  const again = async ({ target }) => {
    target.disabled = true;
    try {
      await change(`/api/pages/${pageId}/retry`);
    } catch (error) {
      toast(error.message);
      target.disabled = false;
    }
  };
  return h('button', { class: 'quiet-button', onclick: again }, 'Посмотреть ещё раз');
}
