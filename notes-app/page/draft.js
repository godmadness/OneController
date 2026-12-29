// The sheets that are not finished yet, kept on claude.ai too, each in a document of its own: what the sheet
// leaves of them in localStorage is gone when Safari is closed. They are written in the pauses, and at once
// when the page goes out of sight.

const PAUSE = 10_000; // ms between two writes
const AGAIN = 60_000; // ms to the next try when the storage does not answer
const MOST = 250_000; // characters, a document holds a little more
const FINE = 10; // steps in a unit of the page: nobody sees a smaller one

/** `notebook` is the copy of the finished pages. */
export async function guardDraft(rows, notebook) {
  const there = await patiently(() => read(rows)); // sheet → its text in the copy, the oldest first
  const ours = new Set(JSON.parse(localStorage.getItem('kept') ?? '[]')); // those that this browser answers for
  const answerFor = (sheet, yes = true) => {
    ours[yes ? 'add' : 'delete'](sheet);
    localStorage.setItem('kept', JSON.stringify([...ours]));
  };

  // Left by another device, or by this one before Safari forgot. They stay in the copy until they are wanted.
  const here = sheetsHere();
  const found = [...there].filter(([sheet]) => !here.has(sheet) && !ours.has(sheet) && sheet !== sessionStorage.tab);
  dispatchEvent(new CustomEvent('drafts-found', { detail: found.map(([, text]) => expand(JSON.parse(text))) }));

  let last = 0;
  const write = async () => {
    for (const [sheet, content] of sheetsHere()) {
      const text = JSON.stringify(compact(content));
      const finishedElsewhere = ours.has(sheet) && !there.has(sheet) && sheet !== sessionStorage.tab;
      if (there.get(sheet) === text || finishedElsewhere) continue;
      const packed = await pack(text);
      if (packed.length > MOST) continue; // a very long one stays as it was when it still fitted
      last = Date.now();
      await rows.doc(sheet).set({ packed, at: last });
      there.set(sheet, text);
      answerFor(sheet);
    }
  };
  const finished = () => {
    const here = sheetsHere();
    return [...ours].filter((sheet) => !here.has(sheet));
  };
  const remove = async () => {
    for (const sheet of finished()) {
      await rows.doc(sheet).delete();
      there.delete(sheet);
      answerFor(sheet, false);
    }
  };

  let timer;
  let queue = Promise.resolve();
  const inTurn = (work) => (queue = queue.then(() => patiently(work)));
  const evenOut = async () => {
    await inTurn(write);
    if (!finished().length) return;
    // The page made of the sheet has to be in the copy first: Safari may be closed right after «Готово».
    if (await notebook.settled()) inTurn(remove);
    else timer = setTimeout(evenOut, AGAIN);
  };
  const soon = () => {
    clearTimeout(timer);
    const hurry = document.hidden || !localStorage.getItem('draft'); // out of sight, or finished
    if (hurry) evenOut();
    else timer = setTimeout(evenOut, Math.max(0, last + PAUSE - Date.now()));
  };
  addEventListener('draft', soon);
  addEventListener('draft-gone', ({ detail }) => {
    answerFor(detail);
    soon();
  });
  soon();
}

function sheetsHere() {
  const sheets = ['unfinished', 'draft'].flatMap((name) => JSON.parse(localStorage.getItem(name) ?? '[]'));
  return new Map(sheets.map((sheet) => [sheet.tab, sheet]));
}

async function read(rows) {
  const { docs, metadata } = await rows.get();
  if (metadata.fromCache) throw new Error('no answer from the storage itself');
  const sheets = docs.map((doc) => [doc.id, doc.data()]).sort(([, one], [, other]) => one.at - other.at);
  return new Map(await Promise.all(sheets.map(async ([sheet, { packed }]) => [sheet, await unpack(packed)])));
}

async function patiently(work) {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      console.warn('No copy of the unfinished sheet yet:', error.code ?? error);
      await new Promise((resolve) => setTimeout(resolve, AGAIN));
    }
  }
}

// ——— A page full of ink has to fit: each point as a step from the one before, then gzip ———

const fine = (value = 0) => Math.round(value * FINE);

function compact(sheet) {
  return { ...sheet, ink: sheet.ink.map((flat) => flat.map((value, i) => fine(value) - fine(flat[i - 3]))) };
}

function expand(sheet) {
  const places = (steps) => {
    const flat = [];
    for (const step of steps) flat.push(step + (flat.at(-3) ?? 0));
    return flat.map((value) => value / FINE);
  };
  return { ...sheet, ink: sheet.ink.map(places) };
}

async function pack(text) {
  const bytes = new Uint8Array(await through(new CompressionStream('gzip'), text).arrayBuffer());
  let letters = '';
  for (let i = 0; i < bytes.length; i += 0x8000) letters += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(letters);
}

function unpack(packed) {
  const bytes = Uint8Array.from(atob(packed), (letter) => letter.charCodeAt(0));
  return through(new DecompressionStream('gzip'), bytes).text();
}

const through = (stream, content) => new Response(new Blob([content]).stream().pipeThrough(stream));
