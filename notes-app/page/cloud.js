// The notebook's copy in the private storage that claude.ai keeps for this page. Safari forgets what an
// embedded page has stored once Safari is closed, and every device has a browser of its own. The notebook still
// opens from this browser at once, and the copy brings in what was written elsewhere or forgotten here.
//
// Each page is one document with its notes. For every page the book remembers how it looked on both sides when
// they last agreed, so it is always clear which side has changed since.

import { isSample } from './server/demo.js';

const TURN = 4 * 60_000; // ms the device a page came in on has for reading it, before another one does
const AGAIN = 10_000; // ms until the next try, and longer every time it fails
const SELDOM = 5 * 60_000;
const LOST = new Set(['revoked', 'not_granted', 'invalid_argument', 'capability_disabled', 'capability_removed']);
const NO_ROOM = new Set(['quota_exceeded', 'quota_or_state', 'invalid_argument']); // for a page
const NOT_THIS = new Set(['unsupported_type', 'too_large']); // for a picture

/** The storage, or null where this view has none. */
export async function reachStorage() {
  const use = async (name) => window.claude?.use(name);
  const [db, assets, user] = await Promise.all(['db', 'assets', 'user'].map((name) => use(name).catch(() => null)));
  const person = await user?.id();
  if (!db || !assets || !person) return null;
  return { rows: db.collection(`data/users/${person}`), drafts: db.collection(`data/users/${person}/sheets/unfinished`), assets };
}

/** What the notebook in this browser knows about its copy: page id → [mark here, mark there], file → its id there. */
export function newBook(data) {
  // Every notebook used to count from 1. What the person has added gets numbers that no other device has.
  const far = Math.floor(Math.random() * 1e10);
  const own = new Set(data.pages.filter((page) => !isSample(page)).map(({ id }) => id));
  for (const note of data.notes) if (own.has(note.page)) own.add(note.id);
  const renamed = (id) => (own.has(id) ? id[0] + (far + Number(id.slice(1))) : id);
  for (const page of data.pages) page.id = renamed(page.id);
  for (const note of data.notes) Object.assign(note, { id: renamed(note.id), page: renamed(note.page), links: note.links.map(renamed) });
  for (const example of data.examples) example.note = renamed(example.note);
  data.next += far;
  return { pages: {}, files: {} };
}

export class Cloud {
  #rows;
  #assets;
  #library;
  #store;
  #tell;
  #there = null; // Map page id → { leaf, files, sent, mark }, null until the storage has answered
  #started = false;
  #refused = new Map(); // page id or file → { mark, error }: what the storage would not take
  #wanted = false;
  #work = null;
  #even = false; // after the last round
  #timer;
  #pause = AGAIN;
  #unsubscribe = () => {};
  #over = false;

  /** `tell({ level, problem })`: whether the copy has everything, and what stands in the way. */
  constructor({ rows, assets }, { library, store, tell }) {
    this.#rows = rows;
    this.#assets = assets;
    this.#library = library;
    this.#store = store;
    this.#tell = tell;
    // The samples are the same on every device. They only travel once the person has changed them.
    for (const leaf of library.leaves()) {
      const untouched = isSample(leaf.page) && !leaf.notes.some((note) => note.byHand);
      if (untouched) store.book.pages[leaf.page.id] ??= [mark(leaf)];
    }
    this.#listen();
    setTimeout(() => this.#there || this.#over || this.#tell({ level: false, problem: { code: 'silent' } }), AGAIN);
  }

  stop() {
    this.#over = true;
    this.#unsubscribe();
    clearTimeout(this.#timer);
  }

  /** Evens both sides out: soon, and never twice at once. */
  level() {
    if (!this.#there || this.#over) return;
    this.#wanted = true;
    this.#work ??= this.#run().finally(() => {
      this.#work = null;
      if (this.#wanted) this.level();
    });
  }

  /** Resolves when the copy has everything, or with false when it doesn't take it for now. */
  async settled() {
    this.level();
    while (this.#work) await this.#work;
    return this.#even && !this.#over;
  }

  /** A picture that this browser doesn't have. */
  async open({ file, type }) {
    const id = this.#store.book.files[file];
    const answer = id && (await fetch(`/_blob/${id}`));
    if (!answer?.ok) throw new Error(`There is no copy of ${file}`);
    return { type, bytes: new Uint8Array(await answer.arrayBuffer()) };
  }

  #listen() {
    if (this.#over) return;
    this.#unsubscribe = this.#rows.onSnapshot(
      ({ docs, metadata }) => {
        if (metadata.fromCache || metadata.hasPendingWrites) return; // the storage's own answer is still to come
        this.#there = new Map();
        for (const doc of docs) {
          const { files = {}, sent = 0, ...leaf } = structuredClone(doc.data());
          if (leaf.page && leaf.notes?.length) this.#there.set(doc.id, { leaf, files, sent, mark: mark(leaf) });
        }
        this.level();
      },
      (error) => {
        this.#tell({ level: false, problem: error });
        if (!LOST.has(error.code)) setTimeout(() => this.#listen(), AGAIN);
      },
    );
  }

  async #run() {
    clearTimeout(this.#timer);
    while (this.#wanted && !this.#over) {
      this.#wanted = false;
      try {
        while (!this.#over && (await this.#step()));
        const [refusal] = this.#refused.values();
        this.#even = !refusal;
        this.#tell({ level: this.#even, problem: refusal?.error ?? null });
        this.#pause = AGAIN;
      } catch (error) {
        this.#even = false;
        this.#tell({ level: false, problem: error });
        this.#timer = setTimeout(() => this.level(), this.#pause);
        this.#pause = Math.min(2 * this.#pause, SELDOM);
      }
    }
  }

  /** Takes everything that has arrived, or sends one page. False when there is nothing left to do. */
  async #step() {
    const { pages } = this.#store.book;
    const here = this.#here();
    const arrived = [];
    const changed = [];
    for (const id of new Set([...here.keys(), ...this.#there.keys()])) {
      const ours = here.get(id);
      const theirs = this.#there.get(id);
      const [oursThen, theirsThen] = pages[id] ?? [];
      const theyChanged = theirs && theirs.mark !== theirsThen;
      const weChanged = ours && ours.mark !== oursThen;
      if (ours?.mark === theirs?.mark) pages[id] = [ours.mark, theirs.mark];
      else if (theyChanged && (!weChanged || ours.leaf.page.state !== 'done')) arrived.push(theirs);
      else if (weChanged && this.#refused.get(id)?.mark !== ours.mark) changed.push(ours);
    }
    const revisit = !this.#started; // as when the notebook is opened
    this.#started = true;
    if (arrived.length) await this.#take(arrived, revisit);
    else if (changed.length) await this.#send(changed[0]);
    return arrived.length + changed.length > 0;
  }

  #here() {
    return new Map(this.#library.leaves().map((leaf) => [leaf.page.id, { leaf, mark: mark(leaf) }]));
  }

  async #take(arrived, revisit) {
    const { pages, files } = this.#store.book;
    for (const each of arrived) Object.assign(files, each.files);
    const saving = this.#library.take(arrived.map(({ leaf }) => leaf), { revisit });
    // The notebook has changed by now, only saving it takes time. What the person does meanwhile is a new change.
    const here = this.#here();
    for (const { leaf, mark: theirs, sent } of arrived) {
      const { id, state } = leaf.page;
      pages[id] = [here.get(id).mark, theirs];
      if (state === 'waiting') setTimeout(() => this.#readInstead(id), Math.max(0, sent + TURN - Date.now()));
    }
    await saving;
  }

  /** The device a page came in on may have been closed before the page was read. */
  #readInstead(id) {
    if (!this.#over && this.#here().get(id).leaf.page.state === 'waiting') this.#library.retry(id);
  }

  async #send({ leaf, mark: now }) {
    const { id, original, reading } = leaf.page;
    const before = this.#there.get(id);
    const content = JSON.parse(JSON.stringify(leaf)); // as it is at this moment
    this.#tell({ level: false, problem: null });
    try {
      const pictures = [original, reading].filter((file) => file?.type.startsWith('image/')); // typed text is in the page
      const files = Object.fromEntries(await Promise.all(pictures.map(async (file) => [file.file, await this.#upload(file)])));
      await this.#rows.doc(id).set(JSON.parse(JSON.stringify({ ...content, files, sent: Date.now() })));
    } catch (error) {
      if (!NO_ROOM.has(error.code)) throw error;
      this.#refused.set(id, { mark: now, error }); // this one stays in the browser, the others go on
      return;
    }
    this.#refused.delete(id);
    this.#store.book.pages[id] = [now, now];
    // If the storage has said something new in the meantime, that is how it is now.
    if (this.#there.get(id) === before) this.#there.set(id, { leaf: content, mark: now });
    await this.#store.keep();
  }

  async #upload({ file, type }) {
    const { files } = this.#store.book;
    const picture = files[file] ? null : await this.#store.box.get(file);
    if (!picture) return files[file];
    try {
      files[file] = (await this.#assets.upload(new Blob([picture.bytes], { type }))).id;
    } catch (error) {
      if (!NOT_THIS.has(error.code)) throw error;
      this.#refused.set(file, { error }); // the page goes without it
    }
    return files[file];
  }
}

/** The same for the same content, whatever order its fields come back in. */
function mark(leaf) {
  const inOrder = (key, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
  const text = JSON.stringify(leaf, inOrder);
  let [a, b] = [0x9e3779b9, 0x41c6ce57];
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ text.charCodeAt(i), 1597334677);
    b ^= b >>> 15;
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length}`;
}
