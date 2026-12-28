// The phone's first screen: throw in a text or photos of a page, they sort themselves later.

import { h, icon, toast } from './dom.js';
import { photoForModel } from './picture.js';
import { addPage } from './server.js';

export class Drop {
  #text = h('textarea', { class: 'field', rows: 6, placeholder: 'Мысль, цитата, список…', 'aria-label': 'Текст записи' });
  #send = h('button', { class: 'primary', disabled: true }, 'Отправить');
  #sent = h('ul', { class: 'sent', 'aria-live': 'polite' });

  constructor(root) {
    this.#text.value = localStorage.unsent ?? '';
    this.#text.addEventListener('input', () => this.#edited());
    this.#send.addEventListener('click', () => this.#sendText());

    const photos = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden-input' });
    photos.addEventListener('change', () => {
      const files = [...photos.files];
      photos.value = '';
      for (const file of files) this.#sendPhoto(file);
    });
    root.append(
      h(
        'div',
        { class: 'column drop' },
        this.#text,
        this.#send,
        h('label', { class: 'photo-button' }, photos, icon('photo'), 'Фото страницы'),
        this.#sent,
      ),
    );
    this.#edited();
  }

  #edited() {
    this.#send.disabled = !this.#text.value.trim();
    localStorage.unsent = this.#text.value;
  }

  /** The text stays in the field until the server has it. */
  async #sendText() {
    const typed = this.#text.value;
    this.#send.disabled = this.#text.readOnly = true;
    try {
      await addPage({ from: 'phone', typed });
      this.#text.value = '';
      this.#sent.prepend(h('li', {}, h('span', { class: 'name' }, typed.trim().split('\n')[0]), onTheGraph()));
    } catch (error) {
      toast(`${error.message} Текст на месте, попробуй ещё раз.`);
    }
    this.#text.readOnly = false;
    this.#edited();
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
