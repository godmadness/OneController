// The notebook as a single page without a server, for trying it out: `npm run page` builds it.
// The server's own code runs inside the page. The notes are kept in this browser and, on claude.ai,
// also in the page's private storage. Loaded before the app, which talks to /api as usual.

import { Box, MemoryBox } from './box.js';
import { Cloud, newBook, reachStorage } from './cloud.js';
import { guardDraft } from './draft.js';
import { h, toast } from './js/dom.js';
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
  #data;
  book; // what is known about the copy in the cloud
  cloud = Promise.resolve(null);

  constructor(box) {
    this.box = box;
  }

  async load() {
    const { copy, ...data } = (await this.box.get('notes.json')) ?? {};
    if (!data.pages) return null;
    // The stub sorts typed notes well enough. Handwriting that only it has seen gets a proper look.
    for (const page of data.pages) if (page.reader === 'stub' && page.kind === 'text') page.reader = 'page';
    this.#data = data;
    this.book = copy ?? newBook(data);
    if (!copy) await this.keep();
    return data;
  }

  async save(data) {
    this.#data = data;
    await this.keep();
    this.cloud.then((cloud) => cloud?.level()); // nobody waits for the copy: it may take a minute to be there at all
  }

  async keep() {
    if (!steppedAside) await this.box.put('notes.json', { ...this.#data, copy: this.book });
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

  async open({ file, type }) {
    const kept = await this.box.get(file);
    if (kept) return kept;
    // The page came from another device. Typed text is in the page itself, pictures come from the copy.
    const typed = this.#data.pages.find((page) => page.kind === 'text' && page.original.file === file)?.typed;
    if (typed) return { type, bytes: new TextEncoder().encode(typed) };
    const picture = await (await this.cloud)?.open({ file, type });
    if (!picture) throw new Error(`${file} is not in this browser`);
    await this.box.add(file, picture);
    return picture;
  }
}

// Not today: the samples come anew when Safari has forgotten the notebook, and «что я записал сегодня?» is not about them.
const SAMPLES_DATE = new Date('2026-09-01T12:00:00Z');

/** The notebook of this browser. If it can't be read now, it is left alone and a new one lives in memory. */
async function openNotebook(reader) {
  const open = async (box) => {
    const store = new PageStore(box);
    if (!(await store.load())) {
      const samples = await Library.open({ store, reader: createStub(), now: () => SAMPLES_DATE });
      await fill(samples);
      await samples.idle();
    }
    return { store, library: await Library.open({ store, reader }) };
  };
  try {
    return await open(new Box(storageChanged));
  } catch (error) {
    trouble.browser = `Safari не открыл сохранённые записи (${error.name}). Обнови страницу: новые пока живут, только пока она открыта.`;
    warn();
    return open(new MemoryBox());
  }
}

/** Keeps a copy on claude.ai, where the view allows it, and brings in what is only there. */
async function keepCopy({ store, library }) {
  try {
    const storage = await reachStorage();
    if (storage) {
      cloud = new Cloud(storage, { library, store, tell: copyChanged });
      const hasSheet = document.querySelector('#sheet .paper'); // a phone has none
      if (hasSheet) guardDraft(storage.drafts, cloud).catch((error) => console.warn('No copy of the draft:', error));
      return cloud;
    }
    if (window.claude) toast('Копии на claude.ai нет: записи живут только в этом браузере.');
  } catch (error) {
    copyChanged({ level: false, problem: error }); // the notebook goes on without a copy
  }
  return null;
}

// ——— What stands between the notes and a safe place. One of the two is enough: this browser or the copy ———

const trouble = { browser: null, copy: null };
let copied = false;

function storageChanged(error) {
  if (!error) trouble.browser = null;
  else if (error.name === 'QuotaExceededError') trouble.browser = 'В Safari кончилось место. Новые записи живут, пока страница открыта.';
  else trouble.browser = `Safari пока не даёт сохранить (${error.name}). Не закрывай страницу, я пробую ещё.`;
  warn();
}

function copyChanged({ level, problem }) {
  copied = level;
  trouble.copy = problem && `Копия на claude.ai отстаёт (${problem.code ?? problem.message}): новое пока только в этом браузере.`;
  warn();
}

/** Unlike a toast it stays until the trouble is over. */
function warn() {
  const text = copied ? null : (trouble.browser ?? trouble.copy);
  const shown = document.querySelector('.toast.warning');
  if (text === (shown?.textContent ?? null)) return;
  shown?.remove();
  if (!text) return;
  console.warn(text);
  document.querySelector('#toasts').append(h('div', { class: 'toast warning' }, text));
}

// ——— Two windows with one notebook would write over each other: the newest has it, the older one steps aside ———

const COVER = `display: grid; place-content: center; justify-items: center; gap: 20px; box-sizing: border-box;
  width: 100%; height: 100%; max-width: none; max-height: none; border: 0; color: var(--ink); background: var(--desk)`;
let steppedAside = false;
let cloud = null;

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
  cloud?.stop();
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
    read: (page) => either((claude) => claude.read(page), () => readWithoutClaude(page)),
    ask: (question) => either((claude) => claude.ask(question), () => stub.ask(question)),
  };
}

// ——— /api, answered here ———

async function start() {
  await takeNotebook();
  const { store, library } = await openNotebook(chooseReader());
  const handle = createApp({ library, stumble: ({ name, message }) => `Внутри страницы сбой: ${name}, ${message}.` });

  const answer = async (address, { method = 'GET', headers, body } = {}) => {
    const response = await handle({
      method,
      url: new URL(address, HERE).href,
      headers: new Headers(headers),
      json: async () => JSON.parse(body),
      formData: async () => body,
    });
    // A phone is put away as soon as it says that the page is there, so it says so when the page has left it.
    if (body instanceof FormData && body.get('from') === 'phone') await cloud?.settled();
    return response;
  };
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
  store.cloud = keepCopy({ store, library });
}

start();
