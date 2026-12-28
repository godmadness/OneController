// The notebook as a single page without a server, for trying it out: `npm run page` builds it.
// The server's own code runs inside the page, and the notes stay in this browser.
// Loaded before the app, which talks to /api as usual.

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

function openBox() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('notes', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).then((database) => {
    const run = (mode, act) =>
      new Promise((resolve, reject) => {
        const work = database.transaction('files', mode);
        const request = act(work.objectStore('files'));
        work.oncomplete = () => resolve(request.result);
        work.onabort = () => reject(work.error ?? request.error);
      });
    return {
      get: (name) => run('readonly', (files) => files.get(name)),
      put: (name, value) => run('readwrite', (files) => files.put(value, name)),
      add: (name, value) => run('readwrite', (files) => files.add(value, name)), // refuses to replace
    };
  });
}

function memoryBox() {
  const files = new Map();
  return {
    get: async (name) => files.get(name),
    put: async (name, value) => void files.set(name, structuredClone(value)),
    add: async (name, value) => void files.set(name, value),
  };
}

class PageStore {
  constructor(box) {
    this.box = box;
  }

  async load() {
    const data = (await this.box.get('notes.json')) ?? null;
    // The first version of this page had only the stub. Handwriting gets another reading, typed notes are fine.
    for (const page of data?.pages ?? []) if (page.reader === 'stub' && page.kind === 'text') page.reader = 'page';
    return data;
  }

  save(data) {
    return this.box.put('notes.json', data);
  }

  async keepOriginal(id, { type, bytes }) {
    const file = `originals/${id}`;
    try {
      await this.box.add(file, { type, bytes });
    } catch (error) {
      throw error?.name === 'ConstraintError' ? Object.assign(new Error('taken'), { code: 'EEXIST' }) : error;
    }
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
    name: 'page',
    samples: false, // while the sample notes come in, the stub sorts them without asking anyone
    read(page) {
      return this.samples ? stub.read(page) : either((claude) => claude.read(page), () => readWithoutClaude(page));
    },
    ask: (question) => either((claude) => claude.ask(question), () => stub.ask(question)),
  };
}

// ——— /api, answered here ———

async function start() {
  const box = await openBox().catch(memoryBox);
  const reader = chooseReader();
  const library = await Library.open({ store: new PageStore(box), reader });
  if (!library.snapshot().pages.length) {
    reader.samples = true;
    await fill(library);
    await library.idle();
    reader.samples = false;
  }
  const handle = createApp({ library });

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
