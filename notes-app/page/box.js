// The browser's storage for the single page: the notebook and the pictures, by name.
//
// Safari drops the connection to it while the iPad sleeps or another app is in front, and from then on
// refuses every step, or doesn't answer at all. So a step that fails is tried again over a new connection.
// What still can't be written waits in memory, is read from there, and is written once the storage is back.

const PATIENCE = [1500, 4000]; // ms for the first try and for the second
const AGAIN = 4000; // ms until the next attempt to write what waits

export class Box {
  #database = null; // a promise of the connection
  #waiting = new Map(); // name → { value, once }
  #writing = null;
  #timer;
  #trouble = null;
  #tell;

  /** `tell(error)` when the browser stops keeping things, `tell(null)` when it keeps them again. */
  constructor(tell = () => {}) {
    this.#tell = tell;
    // The connection may have died in the background without a word, so a new one is made on return.
    document.addEventListener('visibilitychange', () => document.hidden || this.#disconnect());
  }

  async get(name) {
    return this.#waiting.has(name) ? this.#waiting.get(name).value : this.#step('readonly', (files) => files.get(name));
  }

  /** Replaces what was there. Resolves when it is written, or safe in memory if it can't be. */
  put(name, value) {
    return this.#write(name, { value: structuredClone(value), once: false });
  }

  /** For originals: never replaces anything. */
  add(name, value) {
    return this.#write(name, { value, once: true });
  }

  #write(name, entry) {
    this.#waiting.set(name, entry);
    return this.#flush();
  }

  #flush() {
    clearTimeout(this.#timer);
    return (this.#writing ??= this.#writeAll().finally(() => (this.#writing = null)));
  }

  async #writeAll() {
    try {
      while (this.#waiting.size) {
        const entries = [...this.#waiting];
        await this.#step('readwrite', (files) => entries.forEach((entry) => writeOne(files, entry)));
        for (const [name, entry] of entries) if (this.#waiting.get(name) === entry) this.#waiting.delete(name);
      }
      this.#report(null);
    } catch (error) {
      this.#timer = setTimeout(() => this.#flush(), AGAIN);
      this.#report(error);
    }
  }

  #report(error) {
    if (Boolean(error) !== Boolean(this.#trouble)) this.#tell(error);
    this.#trouble = error;
  }

  async #step(mode, act) {
    let failure;
    for (const patience of PATIENCE) {
      try {
        return await answerWithin(patience, this.#attempt(mode, act));
      } catch (error) {
        failure = error;
        this.#disconnect();
      }
    }
    throw failure;
  }

  async #attempt(mode, act) {
    const database = await (this.#database ??= connect());
    return new Promise((resolve, reject) => {
      const work = database.transaction('files', mode);
      const request = act(work.objectStore('files'));
      work.oncomplete = () => resolve(request?.result);
      work.onabort = () => reject(work.error ?? new DOMException('The storage gave up', 'AbortError'));
    });
  }

  #disconnect() {
    this.#database?.then((database) => database.close(), () => {});
    this.#database = null;
  }
}

function writeOne(files, [name, { value, once }]) {
  if (!once) return files.put(value, name);
  const request = files.add(value, name);
  request.onerror = (event) => {
    if (request.error.name !== 'ConstraintError') return;
    event.preventDefault(); // It is there: an attempt that looked lost had gone through. The rest is still written.
    event.stopPropagation();
  };
}

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('notes', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function answerWithin(patience, work) {
  let timer;
  const silence = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('The storage does not answer', 'TimeoutError')), patience);
  });
  return Promise.race([work, silence]).finally(() => clearTimeout(timer));
}

/** For a browser that has no storage for this page at all: the notes live until it is closed. */
export class MemoryBox {
  #files = new Map();

  async get(name) {
    return this.#files.get(name);
  }

  async put(name, value) {
    this.#files.set(name, structuredClone(value));
  }

  async add(name, value) {
    if (!this.#files.has(name)) this.#files.set(name, value);
  }
}
