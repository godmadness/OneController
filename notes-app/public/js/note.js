// One note: the original page as it was written, and beside it what the reader made of it.

import { fill, h, icon, toast } from './dom.js';
import { labelForm } from './label.js';
import { paperCss, PAPERS } from './paper.js';
import { retryButton } from './review.js';
import { change, library, noteById, pageOf, titleOf, topicOf } from './server.js';

const FROM = { ink: 'с листа', text: 'с клавиатуры', photo: 'фото с телефона' };

export class NoteView {
  #original = h('div', { class: 'original' });
  #about = h('aside', { class: 'about' });
  #id = null;
  #page = null; // id of the page on show
  #state = ''; // what the panel was drawn from

  /** `back()` returns to where the note was opened from. */
  constructor(root, { back }) {
    root.append(h('button', { class: 'back', onclick: back }, icon('back'), 'Назад'), this.#original, this.#about);
  }

  show(id) {
    this.#id = id;
    this.#state = '';
    this.update();
  }

  update() {
    if (!this.#id || !library.version) return;
    const note = noteById(this.#id);
    if (!note) {
      const heir = library.notes.find((other) => other.page === this.#page);
      location.replace(heir ? `#/note/${heir.id}` : '#/graph');
      return;
    }
    const page = pageOf(note);
    const others = library.notes.filter((other) => other.id !== note.id);
    const about = {
      note,
      page,
      topic: topicOf(note),
      siblings: others.filter((other) => other.page === page.id),
      // Links go one way in the data. On the screen they count both ways.
      similar: others.filter((other) => other.page !== page.id && (note.links.includes(other.id) || other.links.includes(note.id))),
    };
    const state = JSON.stringify(about);
    if (state === this.#state) return;
    this.#state = state;
    this.#showOriginal(page);
    this.#showAbout(about);
  }

  async #showOriginal(page) {
    if (this.#page === page.id) return;
    this.#page = page.id;
    const source = `/api/pages/${page.id}/original`;
    this.#original.scrollTop = 0;
    if (page.kind !== 'text') {
      const image = h('img', { src: source, alt: 'Оригинал' });
      // Not every browser opens an iPhone's HEIC. The original stays, a readable copy is shown.
      image.addEventListener('error', () => (image.src = `/api/pages/${page.id}/reading`), { once: true });
      this.#original.replaceChildren(image);
      return;
    }
    const { step } = PAPERS[page.paper];
    const sheet = h('div', { class: 'typed-page', style: `background: ${paperCss(page.paper)}; --step: ${step}px`, 'data-paper': page.paper });
    this.#original.replaceChildren(sheet);
    const response = await fetch(source).catch(() => null);
    sheet.append(h('div', { class: 'typed' }, response?.ok ? await response.text() : 'Не вышло открыть оригинал.'));
  }

  #showAbout({ note, page, topic, siblings, similar }) {
    const at = new Date(page.at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    const waiting = page.state === 'waiting';
    const listOf = (name, notes) => notes.length > 0 && h('section', {}, h('h2', {}, name), notes.map(noteLink));
    fill(
      this.#about,
      h('h1', {}, titleOf(note)),
      h('p', { class: 'meta' }, topic && topicTag(topic), h('span', {}, `${at}, ${FROM[page.kind]}`)),
      waiting ? h('p', { class: 'hint' }, 'Лист сохранён, сейчас его читает ИИ.') : this.#sorting(note, page),
      note.text &&
        page.kind !== 'text' &&
        h('section', {}, h('h2', {}, 'Что прочитал ИИ'), h('p', { class: 'reading' }, note.text)),
      listOf('На этом же листе', siblings),
      listOf('Похожие', similar),
      !waiting && this.#division(note, page, siblings),
    );
    this.#about.scrollTop = 0;
  }

  /** Unsure notes come with the form open. The rest can be corrected too. */
  #sorting(note, page) {
    if (!note.sure) {
      return [h('p', { class: 'doubt' }, page.problem ?? note.doubt), page.problem && retryButton(page.id), labelForm(note.id)];
    }
    const open = () => fix.replaceWith(labelForm(note.id));
    const fix = h('button', { class: 'quiet-button', onclick: open }, 'Исправить заголовок или тему');
    return [fix];
  }

  #division(note, page, siblings) {
    const act = (path, body) => async (event) => {
      event.target.disabled = true;
      try {
        await change(`/api/pages/${page.id}/${path}`, body);
      } catch (error) {
        toast(error.message);
        event.target.disabled = false;
      }
    };
    return siblings.length
      ? h('button', { class: 'quiet-button', onclick: act('join', { note: note.id }) }, 'Это одна запись, не дели')
      : h('button', { class: 'quiet-button', onclick: act('split') }, 'Здесь две темы, раздели');
  }
}

export function noteLink(note) {
  return h('a', { class: 'note-link', href: `#/note/${note.id}` }, dotFor(topicOf(note)), titleOf(note));
}

export function topicTag(topic) {
  return h('span', { class: 'topic' }, dotFor(topic), topic.name);
}

function dotFor(topic) {
  return h('i', { class: 'dot', style: `--topic: var(--topic-${topic?.colour ?? 8})` });
}
