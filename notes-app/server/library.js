// The notebook: pages, the notes read from them, topics, links and remembered corrections.
// It knows nothing about HTTP, files, or which reader it was given (the stub or Claude).

const COLOURS = 8; // distinct topic colours the graph has; later topics share a neutral one
const EXAMPLES_FOR_READER = 40;

/** An answer meant for the person, not a fault. */
export class Refused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export class Library {
  #store;
  #reader;
  #now;
  #data;
  #queue = [];
  #secondLook = new Set(); // pages in the queue that have been read before
  #work = null;
  #boot = Math.random().toString(36).slice(2, 8);
  #revision = 0;

  static async open({ store, reader, now = () => new Date() }) {
    const library = new Library();
    library.#store = store;
    library.#reader = reader;
    library.#now = now;
    library.#data = (await store.load()) ?? { next: 1, pages: [], notes: [], topics: [], examples: [] };

    for (const page of library.#data.pages) library.#revisit(page);
    return library;
  }

  get version() {
    return `${this.#boot}-${this.#revision}`;
  }

  /** Everything the browser needs to draw the graph and the review list. */
  snapshot() {
    const { pages, notes, topics, examples } = this.#data;
    return {
      version: this.version,
      reader: this.#reader.name,
      learned: examples.length,
      topics,
      pages: pages.map(({ id, at, from, kind, paper, typed, state, problem }) => ({
        id,
        at,
        from,
        kind,
        paper,
        typed,
        state,
        problem,
      })),
      notes: notes.map(({ id, page, title, topic, text, sure, doubt, links }) => ({
        id,
        page,
        title,
        topic,
        text,
        sure,
        doubt,
        links,
      })),
    };
  }

  /** Resolves when every page in the queue has been read. */
  async idle() {
    while (this.#work) await this.#work;
  }

  // ——— Pages ———

  async addPage({ from, paper, typed = '', original = null, reading = null }) {
    if (!original && !typed.trim()) throw new Refused('Лист пустой: сохранять нечего.');
    const kind = !original ? 'text' : from === 'phone' ? 'photo' : 'ink';
    const kept = await this.#keepOriginal(original ?? { type: 'text/plain', bytes: new TextEncoder().encode(typed) });

    const page = {
      id: kept.id,
      at: this.#now().toISOString(),
      from,
      kind,
      paper,
      typed,
      original: kept.file,
      reading: reading && (await this.#store.putReading(kept.id, reading)),
      state: 'waiting',
    };
    this.#data.pages.push(page);
    this.#addNote(page); // on the graph at once, labelled as soon as the page is read
    await this.#changed();
    this.#enqueue(page);
    return page.id;
  }

  openOriginal(pageId) {
    return this.#store.open(this.#page(pageId).original);
  }

  openReading(pageId) {
    const page = this.#page(pageId);
    return this.#store.open(page.reading ?? page.original);
  }

  async retry(pageId) {
    const page = this.#page(pageId);
    this.#secondLook.delete(page); // the person is waiting for it, so a failure has to be seen
    this.#enqueue(page);
    await this.#changed();
  }

  // ——— Corrections. Each one is remembered and shown to the reader as an example ———

  async label(noteId, { title, topic }) {
    const note = this.#note(noteId);
    const topicName = tidy(topic, 40);
    if (!topicName) throw new Refused('Выбери тему.');

    const was = { title: note.title, topic: this.#topicName(note) };
    note.title = tidy(title, 90);
    note.topic = this.#topicFor(topicName).id;
    Object.assign(note, { sure: true, doubt: '', byHand: true });

    const now = { title: note.title, topic: this.#topicName(note) };
    this.#remember('label', note, { was, ...now });
    if (this.#reader.relate) note.links = this.#reader.relate(note, this.#others(note.page));
    await this.#changed();
  }

  /** "There are two topics here": the page is read again and has to be divided. */
  async split(pageId) {
    const page = this.#page(pageId);
    const [note] = this.#notesOf(page);
    this.#remember('split', note, { title: note.title, topic: this.#topicName(note) });
    for (const each of this.#notesOf(page)) each.byHand = false;
    page.parts = 2;
    this.#enqueue(page);
    await this.#changed();
  }

  /** "This is one note": everything on the page goes into the note being looked at. */
  async join(pageId, noteId) {
    const page = this.#page(pageId);
    const notes = this.#notesOf(page);
    const kept = notes.find((note) => note.id === noteId) ?? notes[0];
    const rest = notes.filter((note) => note !== kept);
    if (!rest.length) return;

    kept.text = notes.map((note) => note.text).filter(Boolean).join('\n\n');
    kept.links = [...new Set(notes.flatMap((note) => note.links))].filter((id) => !notes.some((note) => note.id === id));
    Object.assign(kept, { sure: true, doubt: '', byHand: true });
    page.parts = 1;
    this.#remember('join', kept, {
      was: { titles: notes.map((note) => note.title), topics: notes.map((note) => this.#topicName(note)) },
      title: kept.title,
      topic: this.#topicName(kept),
    });
    this.#removeNotes(rest, kept.id);
    await this.#changed();
  }

  // ——— The same notebook on another device ———

  /** Every page with all that belongs to it. Topics go by name, because each device numbers its own. */
  leaves() {
    const { pages, topics, examples } = this.#data;
    return pages.map((page) => {
      const notes = this.#notesOf(page).map((note) => {
        const topic = topics.find(({ id }) => id === note.topic);
        return { ...note, topic: topic ? { name: topic.name, colour: topic.colour } : null };
      });
      return { page, notes, examples: examples.filter((example) => notes.some(({ id }) => id === example.note)) };
    });
  }

  /**
   * Pages as another device left them. Each takes the place of the one with its id here. With `revisit` they get
   * the chance that `open` gives. Only at the start: two devices that kept doing it would answer each other for ever.
   */
  async take(leaves, { revisit = false } = {}) {
    for (const { page, notes, examples } of leaves) {
      let here = this.#data.pages.find(({ id }) => id === page.id);
      if (!here) this.#data.pages.push((here = {}));
      this.#queue = this.#queue.filter((waiting) => waiting !== here); // the other device has it in hand
      for (const name of Object.keys(here)) delete here[name];
      Object.assign(here, page);

      const old = this.#notesOf(page);
      this.#removeNotes(old.filter(({ id }) => !notes.some((note) => note.id === id)), notes[0].id);
      this.#data.notes = this.#data.notes.filter((note) => note.page !== page.id);
      for (const note of notes) this.#data.notes.push({ ...note, topic: note.topic && this.#topicFor(note.topic.name, note.topic.colour).id });
      const about = new Set([...old, ...notes].map(({ id }) => id));
      this.#data.examples = [...this.#data.examples.filter((example) => !about.has(example.note)), ...examples];
      if (revisit && here.state !== 'waiting') this.#revisit(here);
    }
    for (const list of [this.#data.pages, this.#data.examples]) list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    await this.#changed();
  }

  // ——— Questions ———

  async ask(question) {
    const text = tidy(question, 500);
    if (!text) throw new Refused('Напиши вопрос.');
    const notes = this.#data.notes.filter((note) => note.text.trim());
    if (!notes.length) {
      return { parts: [{ text: 'Искать пока негде: ни одной прочитанной записи.', notes: [] }], sources: [] };
    }
    const answer = await this.#reader.ask({ question: text, notes: notes.map((note) => this.#withPage(note)) });

    const known = new Set(notes.map((note) => note.id));
    return {
      parts: answer.parts.map((part) => ({ text: part.text, notes: part.notes.filter((id) => known.has(id)) })),
      sources: answer.sources.filter((source) => known.has(source.note)),
    };
  }

  // ——— Reading pages, one at a time ———

  /**
   * Every start gives another chance to pages that were not read. What the stub sorted, and pictures
   * that another reader has seen, are read again too. If that fails, the old reading simply stays.
   */
  #revisit(page) {
    const { name } = this.#reader;
    const outgrown = name !== 'stub' && page.reader !== name && (page.reader === 'stub' || page.kind !== 'text');
    if (page.state === 'done' && outgrown) this.#secondLook.add(page);
    if (page.state !== 'done' || outgrown) this.#enqueue(page);
  }

  #enqueue(page) {
    page.state = 'waiting';
    delete page.problem;
    if (!this.#queue.includes(page)) this.#queue.push(page);
    this.#work ??= this.#readAll();
  }

  async #readAll() {
    // Yield first, so the request that queued the page can finish saving it.
    await null;
    while (this.#queue.length) {
      await this.#read(this.#queue.shift()).catch((error) => console.error('Could not save a page:', error));
    }
    this.#work = null;
  }

  async #read(page) {
    let problem = null;
    try {
      const labels = this.#labelsByHand(page);
      const { notes } = await this.#reader.read({
        typed: page.typed,
        image: page.reading && (await this.#store.open(page.reading)),
        topics: this.#data.topics.map((topic) => topic.name),
        examples: this.#data.examples.slice(-EXAMPLES_FOR_READER),
        known: this.#others(page.id),
        labels,
        parts: labels?.length ?? page.parts ?? null,
      });
      // The person may have corrected the page while it was being read, so ask again how many notes it has.
      this.#place(page, fitTo(notes, this.#labelsByHand(page)?.length ?? page.parts));
      page.reader = this.#reader.name;
    } catch (error) {
      console.error(`Page ${page.id} was not read:`, error.message);
      problem = error.forPerson ?? 'Лист сохранён, но прочитать его не вышло.';
    }
    if (this.#queue.includes(page)) return; // asked for again in the meantime
    if (this.#secondLook.delete(page)) problem = null;
    page.state = problem ? 'failed' : 'done';
    if (problem) page.problem = problem;
    await this.#changed();
  }

  /** Titles and topics of the page's notes, if the person has set any of them. */
  #labelsByHand(page) {
    const notes = this.#notesOf(page);
    if (!notes.some((note) => note.byHand)) return null;
    return notes.map((note) => ({ title: note.title, topic: this.#topicName(note) }));
  }

  /** Puts what was read into the page's notes. Labels set by hand stay as they are. */
  #place(page, found) {
    const old = this.#notesOf(page);
    const valid = new Set(this.#data.notes.filter((note) => note.page !== page.id).map((note) => note.id));
    found.forEach((reading, i) => {
      const note = old[i] ?? this.#addNote(page);
      note.text = reading.text.trim();
      note.links = [...new Set(reading.related)].filter((id) => valid.has(id));
      if (note.byHand) return;
      // An empty answer never wipes a title or a topic that is already there.
      const topic = tidy(reading.topic, 40);
      note.title = tidy(reading.title, 90) || note.title;
      note.topic = topic ? this.#topicFor(topic).id : note.topic;
      note.sure = Boolean(reading.sure && note.topic && note.title);
      note.doubt = note.sure ? '' : tidy(reading.doubt, 200);
    });
    this.#removeNotes(old.slice(found.length), old[0]?.id);
  }

  // ——— Small pieces ———

  async #keepOriginal(file) {
    for (;;) {
      const id = `p${this.#data.next++}`;
      try {
        return { id, file: await this.#store.keepOriginal(id, file) };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error; // taken: never overwrite, try the next id
      }
    }
  }

  #addNote(page) {
    const note = {
      id: `n${this.#data.next++}`,
      page: page.id,
      title: '',
      topic: null,
      text: page.typed.trim(),
      sure: false,
      doubt: '',
      links: [],
    };
    this.#data.notes.push(note);
    return note;
  }

  #removeNotes(gone, heirId) {
    if (!gone.length) return;
    const ids = new Set(gone.map((note) => note.id));
    this.#data.notes = this.#data.notes.filter((note) => !ids.has(note.id));
    for (const note of this.#data.notes) {
      const links = note.links.map((id) => (ids.has(id) ? heirId : id));
      note.links = [...new Set(links)].filter((id) => id !== note.id);
    }
  }

  #remember(kind, note, lesson) {
    const same = (example) => example.note === note.id && example.kind === kind;
    this.#data.examples = this.#data.examples.filter((example) => !same(example));
    this.#data.examples.push({ kind, note: note.id, at: this.#now().toISOString(), text: note.text.slice(0, 400), ...lesson });
  }

  #topicFor(name, wish) {
    const { topics } = this.#data;
    const found = topics.find((topic) => plain(topic.name) === plain(name));
    if (found) return found;
    const taken = new Set(this.#livingTopics().map((topic) => topic.colour));
    const free = Array.from({ length: COLOURS }, (_, i) => i).find((colour) => !taken.has(colour));
    const colour = wish === undefined || taken.has(wish) ? (free ?? COLOURS) : wish;
    const topic = { id: `t${this.#data.next++}`, name: name[0].toUpperCase() + name.slice(1), colour };
    topics.push(topic);
    return topic;
  }

  #topicName(note) {
    return this.#data.topics.find((topic) => topic.id === note.topic)?.name ?? '';
  }

  #livingTopics() {
    const used = new Set(this.#data.notes.map((note) => note.topic));
    return this.#data.topics.filter((topic) => used.has(topic.id));
  }

  #forReader(note) {
    return { id: note.id, title: note.title, topic: this.#topicName(note), text: note.text, sure: note.sure };
  }

  /** For a question the reader can also look at the page itself. */
  #withPage(note) {
    const { id, at, kind, reading } = this.#page(note.page);
    return { ...this.#forReader(note), page: id, at, typed: kind === 'text', picture: reading && (() => this.#store.open(reading)) };
  }

  #others(pageId) {
    return this.#data.notes
      .filter((note) => note.page !== pageId && (note.title || note.text))
      .map((note) => this.#forReader(note));
  }

  #page(id) {
    const page = this.#data.pages.find((candidate) => candidate.id === id);
    if (!page) throw new Refused('Такого листа нет.', 404);
    return page;
  }

  #note(id) {
    const note = this.#data.notes.find((candidate) => candidate.id === id);
    if (!note) throw new Refused('Такой записи нет.', 404);
    return note;
  }

  #notesOf(page) {
    return this.#data.notes.filter((note) => note.page === page.id);
  }

  async #changed() {
    this.#data.topics = this.#livingTopics();
    this.#revision++;
    await this.#store.save(this.#data);
  }
}

/** Makes the reader's notes match the number the person has already decided on. */
function fitTo(found, parts) {
  if (!found.length) found = [{ text: '', title: '', topic: '', related: [], sure: false, doubt: 'Не смог прочитать этот лист.' }];
  if (!parts || found.length === parts) return found;
  if (found.length > parts) {
    const kept = found.slice(0, parts);
    const extra = found.slice(parts - 1);
    kept[parts - 1] = { ...extra[0], text: extra.map((note) => note.text).join('\n\n') };
    return kept;
  }
  const missing = Array.from({ length: parts - found.length }, () => ({
    text: '',
    title: '',
    topic: '',
    related: [],
    sure: false,
    doubt: 'Вторую тему сам не нашёл. Подпиши её.',
  }));
  return [...found, ...missing];
}

function tidy(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function plain(name) {
  return name.toLowerCase().replaceAll('ё', 'е').trim();
}
