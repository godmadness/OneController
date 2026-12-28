// The phone's first screen: throw in a text or photos of a page, they sort themselves later.

import { composer } from './composer.js';
import { h, icon, toast } from './dom.js';
import { photoForModel } from './picture.js';
import { addPage } from './server.js';

export class Drop {
  #field;
  #sent = h('ul', { class: 'sent', 'aria-live': 'polite' });

  constructor(root) {
    const photos = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden-input', 'aria-label': 'Фото страницы' });
    photos.addEventListener('change', () => {
      const files = [...photos.files];
      photos.value = '';
      for (const file of files) this.#sendPhoto(file);
    });
    const { form, field, refresh } = composer({
      placeholder: 'Текст или фото страницы',
      label: 'Текст записи',
      action: 'Отправить',
      before: h('label', { class: 'photo-button' }, photos, icon('photo')),
      send: (typed) => this.#sendText(typed),
    });
    this.#field = field;
    field.value = localStorage.unsent ?? '';
    field.addEventListener('input', () => (localStorage.unsent = field.value));
    root.append(h('h1', { class: 'greeting' }, 'Что закинуть?'), form, this.#sent);
    refresh();
  }

  /** The text stays in the field until the server has it. */
  async #sendText(typed) {
    try {
      await addPage({ from: 'phone', typed });
    } catch (error) {
      return toast(`${error.message} Текст на месте, попробуй ещё раз.`);
    }
    this.#field.value = localStorage.unsent = '';
    this.#sent.prepend(h('li', {}, h('span', { class: 'name' }, typed.trim().split('\n')[0]), onTheGraph()));
  }

  #sendPhoto(file) {
    const state = h('span', { class: 'state' });
    const preview = h('img', { src: URL.createObjectURL(file), alt: '' });
    this.#sent.prepend(h('li', {}, preview, h('span', { class: 'name' }, 'Фото страницы'), state));
    const attempt = async () => {
      state.replaceChildren('Отправляю…');
      try {
        await addPage({ from: 'phone', original: file, reading: await photoForModel(file) });
        state.replaceChildren(onTheGraph());
      } catch (error) {
        state.replaceChildren(`${error.message} `, h('button', { class: 'link', onclick: attempt }, 'Ещё раз'));
      }
    };
    attempt();
  }
}

function onTheGraph() {
  return h('a', { class: 'state', href: '#/graph' }, 'На графе');
}
