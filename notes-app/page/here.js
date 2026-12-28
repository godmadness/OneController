// The notebook as a single page without a server, for trying it out: `npm run page` builds it.
// The server's own code runs inside the page, and the notes stay in this browser.
// Loaded before the app, which talks to /api as usual.

import { Box, MemoryBox } from './box.js';
import { h } from './js/dom.js';
import SampleClient from './sample.js';
import { createClaude } from './server/ai/claude.js';
import { createStub } from './server/ai/stub.js';
import { createApp } from './server/app.js';
import { fill } from './server/demo.js';
import { Library } from './server/library.js';

const HERE = 'https://notes.invalid'; // only a base for addresses, nothing is ever sent there

Response.json ??= (body, init) => new Response(JSON.stringify(body), init); // Safari before 17
globalThis.Buffer ??= { from: (bytes) => ({ toString: () => base64(bytes) }) }; // claude.js turns pictures into base64

// ——— Storage of this browser, or memory where a browser refuses it ———

for (const name of ['localStorage', 'sessionStorage']) {
  try {
    window[name].getItem('');
  } catch {
    const memory = {
      getItem: (key) => memory[key] ?? null,
      setItem: (key, value) => void (memory[key] = String(value)),
      removeItem: (key) => void delete memory[key],
    };
    Object.defineProperty(window, name, { value: memory });
  }
}

class PageStore {
  constructor(box) {
    this.box = box;
  }

  async load() {
    const data = (await this.box.get('notes.json')) ?? null;
    // The first version of this page had only the stub. Handwriting gets a proper look, typed notes are fine.
    for (const page of data?.pages ?? []) if (page.reader === 'stub' && page.kind === 'text') page.reader = 'page';
    return data;
  }

  async save(data) {
    if (!steppedAside) await this.box.put('notes.json', data);
  }

  /** The name is new every time, so an original can't take the place of another one. */
  async keepOriginal(id, { type, bytes }) {
    const file = `originals/${id}-${Math.random().toString(36).slice(2, 10)}`;
    await this.box.add(file, { type, bytes });
    return { file, type, size: bytes.length };
  }

  async putReading(id, { type, bytes }) {
    const file = `reading/${id}`;
    await this.box.put(file, { type, bytes });
    return { file, type };
  }

  open({ file }) {
    return this.box.get(file);
  }
}

/** The notebook of this browser. If it can't be read now, it is left alone and a new one lives in memory. */
async function openNotebook(reader) {
  try {
    return await Library.open({ store: new PageStore(new Box(storageChanged)), reader });
  } catch (error) {
    warn(`Safari не открыл сохранённые записи (${error.name}). Обнови страницу: новые пока живут, только пока она открыта.`);
    return Library.open({ store: new PageStore(new MemoryBox()), reader });
  }
}

function storageChanged(error) {
  if (!error) return warn(null);
  if (error.name === 'QuotaExceededError') return warn('В Safari кончилось место. Новые записи живут, пока страница открыта.');
  warn(`Safari пока не даёт сохранить (${error.name}). Не закрывай страницу, я пробую ещё.`);
}

/** Unlike a toast it stays until the trouble is over. */
function warn(text) {
  document.querySelector('.toast.warning')?.remove();
  if (!text) return;
  console.warn(text);
  document.querySelector('#toasts').append(h('div', { class: 'toast warning' }, text));
}

// ——— Two windows with one notebook would write over each other: the newest has it, the older one steps aside ———

const COVER = `display: grid; place-content: center; justify-items: center; gap: 20px; box-sizing: border-box;
  width: 100%; height: 100%; max-width: none; max-height: none; border: 0; color: var(--ink); background: var(--desk)`;
let steppedAside = false;

function takeNotebook() {
  return new Promise((ready) => {
    if (!navigator.locks) return ready();
    navigator.locks
      .request('notebook', { steal: true }, () => new Promise(() => ready()))
      .catch((error) => (error.name === 'AbortError' ? stepAside() : ready()));
  });
}

function stepAside() {
  steppedAside = true;
  const back = h('button', { class: 'primary', onclick: () => location.reload() }, 'Продолжить здесь');
  const cover = h('dialog', { style: COVER }, h('p', {}, 'Тетрадь открыта в другом окне.'), back);
  cover.addEventListener('cancel', (event) => event.preventDefault());
  document.body.append(cover);
  cover.showModal();
}

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// ——— Claude where this view offers it, the stub everywhere else ———

function chooseReader() {
  const stub = createStub();
  const offered = Promise.resolve(window.claude?.use('sample')).then((sample) => sample && new SampleClient(sample), () => null);
  const either = async (act, fallback) => {
    const client = await offered;
    if (!client) return fallback();
    try {
      return await act(createClaude(client));
    } catch (error) {
      if (client.saidNo) return fallback(); // the page goes on without Claude
      throw error;
    }
  };
  const readWithoutClaude = async (page) => {
    if (page.typed.trim()) return stub.read(page);
    const forPerson = 'Почерк и фото читает только Claude, а здесь он недоступен.';
    throw Object.assign(new Error('no Claude'), { forPerson });
  };
  return {
    name: 'page-look',
    samples: false, // while the sample notes come in, the stub sorts them without asking anyone
    read(page) {
      return this.samples ? stub.read(page) : either((claude) => claude.read(page), () => readWithoutClaude(page));
    },
    ask: (question) => either((claude) => claude.ask(question), () => stub.ask(question)),
  };
}

// ——— /api, answered here ———

async function start() {
  await takeNotebook();
  const reader = chooseReader();
  const library = await openNotebook(reader);
  if (!library.snapshot().pages.length) {
    reader.samples = true;
    await fill(library);
    await library.idle();
    reader.samples = false;
  }
  const handle = createApp({ library, stumble: ({ name, message }) => `Внутри страницы сбой: ${name}, ${message}.` });

  const answer = (address, { method = 'GET', headers, body } = {}) =>
    handle({
      method,
      url: new URL(address, HERE).href,
      headers: new Headers(headers),
      json: async () => JSON.parse(body),
      formData: async () => body,
    });
  const isOurs = (address) => typeof address === 'string' && address.startsWith('/api/');

  const fetchOutside = window.fetch.bind(window);
  window.fetch = (address, init) => (isOurs(address) ? answer(address, init) : fetchOutside(address, init));

  // Pictures of pages: an original never changes, so one address is one picture for good.
  const pictures = new Map();
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  const show = async (image, address) => {
    if (!pictures.has(address)) {
      const response = await answer(address);
      if (!response.ok) return image.dispatchEvent(new Event('error'));
      pictures.set(address, URL.createObjectURL(await response.blob()));
    }
    set.call(image, pictures.get(address));
  };
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: true,
    get,
    set(value) {
      if (isOurs(value)) show(this, value);
      else set.call(this, value);
    },
  });
  HTMLImageElement.prototype.setAttribute = function (name, value) {
    if (name === 'src') this.src = value;
    else Element.prototype.setAttribute.call(this, name, value);
  };

  await import('./js/app.js');
}

start();
