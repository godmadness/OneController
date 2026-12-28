// One note: the original page as it was written, and beside it what the reader made of it.

import { fill, h, icon, toast } from './dom.js';
import { labelForm } from './label.js';
import { paperCss, PAPERS } from './paper.js';
import { retryButton } from './review.js';
import { change, library, noteById, pageOf, refresh, titleOf, topicOf } from './server.js';

const FROM = { ink: 'с листа', text: 'с клавиатуры', photo: 'фото с телефона' };

export class NoteView {
  #root;
  #original = h('div', { class: 'original' });
  #about = h('aside', { class: 'about' });
  #parts = new Map(); // of the panel: name → { element, shows }
  #id = null;
  #page = null; // id of the page on show

  /** `back()` returns to where the note was opened from. */
  constructor(root, { back }) {
    this.#root = root;
    root.append(h('button', { class: 'back', onclick: back }, icon('back'), 'Назад'), this.#original, this.#about);
  }

  async show(id) {
    this.#id = id;
    this.#about.scrollTop = 0;
    if (!noteById(id)) await refresh(); // it may be newer than the copy we have
    this.update();
  }

  update() {
    if (this.#root.hidden || !library.version) return;
    const note = noteById(this.#id);
    if (!note) {
      const heir = library.notes.find((other) => other.page === this.#page);
      location.replace(heir ? `#/note/${heir.id}` : '#/graph');
      return;
    }
    const page = pageOf(note);
    this.#showOriginal(page);
    this.#showAbout(note, page);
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

  #showAbout(note, page) {
    const topic = topicOf(note);
    const waiting = page.state === 'waiting';
    const others = library.notes.filter((other) => other.id !== note.id);
    const siblings = others.filter((other) => other.page === page.id);
    // Links go one way in the data. On the screen they count both ways.
    const similar = others.filter((other) => other.page !== page.id && (note.links.includes(other.id) || other.links.includes(note.id)));

    this.#part('label', [note.id, titleOf(note), topic], () => {
      const at = new Date(page.at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
      return [
        h('h1', {}, titleOf(note)),
        h('p', { class: 'meta' }, topic && topicTag(topic), h('span', {}, `${at}, ${FROM[page.kind]}`)),
      ];
    });
    this.#part('sorting', [note.id, note.title, note.topic, note.sure, note.doubt, page.state, page.problem], () =>
      waiting ? h('p', { class: 'hint' }, 'Лист сохранён, ИИ на него смотрит.') : this.#sorting(note, page),
    );
    this.#part('rest', [note, waiting, page.problem, siblings, similar, library.topics], () => {
      const listOf = (name, notes) => notes.length > 0 && h('section', {}, h('h2', {}, name), notes.map(noteLink));
      return [
        page.kind !== 'text' && !waiting && note.text && this.#seen(note, page),
        listOf('На этом же листе', siblings),
        listOf('Похожие', similar),
        !waiting && this.#division(note, page, siblings),
      ];
    });
  }

  /** Redraws a part of the panel only when what it shows has changed: the person may be typing in another part. */
  #part(name, facts, build) {
    const shows = JSON.stringify(facts);
    if (!this.#parts.has(name)) {
      this.#parts.set(name, { element: h('div', { class: 'part' }) });
      this.#about.append(this.#parts.get(name).element);
    }
    const part = this.#parts.get(name);
    if (part.shows === shows) return;
    part.shows = shows;
    fill(part.element, build());
  }

  /** Unsure notes come with the form open. The rest can be corrected too. */
  #sorting(note, page) {
    const trouble = page.problem && [h('p', { class: 'doubt' }, page.problem), retryButton(page.id)];
    if (!note.sure) return [trouble ?? h('p', { class: 'doubt' }, note.doubt), labelForm(note.id)];
    const fix = h('button', { class: 'quiet-button' }, 'Исправить заголовок или тему');
    fix.onclick = () => {
      const form = labelForm(note.id, { saved: () => form.replaceWith(fix) });
      fix.replaceWith(form);
    };
    return [trouble, fix];
  }

  /** What the page tells, in the reader's words. The page itself is right beside it. */
  #seen(note, page) {
    const again = !page.problem && retryButton(page.id); // a problem comes with this button
    return h('section', { class: 'seen' }, h('h2', {}, 'Что на листе'), paragraphsOf(note.text), again);
  }

  #division(note, page, siblings) {
    return siblings.length
      ? h('button', { class: 'quiet-button', onclick: act(page, 'join', { note: note.id }) }, 'Это одна запись, не дели')
      : h('button', { class: 'quiet-button', onclick: act(page, 'split') }, 'Здесь две темы, раздели');
  }
}

function act(page, path, body) {
  return async (event) => {
    event.target.disabled = true;
    try {
      await change(`/api/pages/${page.id}/${path}`, body);
    } catch (error) {
      toast(error.message);
      event.target.disabled = false;
    }
  };
}

/** Lines become paragraphs, and lines that start with a bullet become lists. */
function paragraphsOf(text) {
  const blocks = [];
  for (const line of text.split('\n').filter((each) => each.trim())) {
    if (!line.startsWith('• ')) blocks.push(h('p', {}, line));
    else {
      if (blocks.at(-1)?.localName !== 'ul') blocks.push(h('ul'));
      blocks.at(-1).append(h('li', {}, line.slice(2)));
    }
  }
  return blocks;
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
