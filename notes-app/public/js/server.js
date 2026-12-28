// Talks to the server and keeps the latest copy of the notebook.

const QUIET = 2500; // ms between checks
const READING = 800; // the same while a page is being read

export let library = { version: '', reader: '', learned: 0, topics: [], pages: [], notes: [] };

const listeners = new Set();
let timer;

/** Calls back whenever the notebook changes. */
export function onChange(listener) {
  listeners.add(listener);
}

/** An answer from the server, or an Error with text that can be shown as is. */
export async function call(path, body) {
  let response;
  try {
    response = await fetch(path, request(body));
  } catch {
    throw new Error('Нет связи с сервером.');
  }
  if (response.status === 204) return null;
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error ?? 'Сервер ответил непонятно.');
  return answer;
}

function request(body) {
  if (body === undefined) return {};
  if (body instanceof FormData) return { method: 'POST', body };
  return { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
}

/** A correction or a retry. The server answers with the whole notebook. */
export async function change(path, body = {}) {
  accept(await call(path, body));
}

/** Sends one page. `original` and `reading` are Blobs, absent for typed text. */
export async function addPage({ from, paper = 'blank', typed = '', original, reading }) {
  const form = new FormData();
  form.set('from', from);
  form.set('paper', paper);
  form.set('typed', typed);
  if (original) form.set('original', original);
  if (reading) form.set('reading', reading);
  const { id } = await call('/api/pages', form);
  refresh();
  return id;
}

export async function refresh() {
  clearTimeout(timer);
  try {
    const answer = await call(`/api/library?have=${library.version}`);
    if (answer) accept(answer);
  } catch {
    // The next check may do better. Anything the person does reports its own errors.
  }
  clearTimeout(timer);
  const reading = library.pages.some((page) => page.state === 'waiting');
  if (!document.hidden) timer = setTimeout(refresh, reading ? READING : QUIET);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

function accept(fresh) {
  if (fresh.version === library.version) return;
  library = fresh;
  for (const listener of listeners) listener();
}

// ——— Looking things up ———

export const topicOf = (note) => library.topics.find((topic) => topic.id === note.topic) ?? null;
export const pageOf = (note) => library.pages.find((page) => page.id === note.page);
export const noteById = (id) => library.notes.find((note) => note.id === id);
export const isRead = (note) => pageOf(note).state !== 'waiting';
export const unsure = () => library.notes.filter((note) => !note.sure && isRead(note));

export function titleOf(note) {
  if (note.title) return note.title;
  if (!isRead(note)) return 'Читаю…';
  return { ink: 'Рукописный лист', photo: 'Фото страницы', text: 'Без названия' }[pageOf(note).kind];
}
