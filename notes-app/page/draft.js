// The sheet that is not finished yet, kept on claude.ai too: the draft that the sheet leaves in localStorage
// is gone when Safari is closed. It is written in the pauses, and at once when the page goes out of sight.

const PAUSE = 10_000; // ms between two writes
const MOST = 240_000; // characters, a document holds a little more
const NAMES = ['draft', 'unfinished']; // of this tab, and of an earlier visit, as in sheet.js

export async function guardDraft(rows) {
  const there = {}; // name → the text that is there
  for (const name of NAMES) {
    const found = await rows.doc(name).get();
    if (found.exists) there[name] = await unpack(found.data().packed);
  }
  const forgotten = there.draft ?? there.unfinished;
  if (forgotten && !NAMES.some((name) => localStorage.getItem(name))) {
    localStorage.setItem('unfinished', forgotten);
    dispatchEvent(new StorageEvent('storage', { key: 'unfinished' })); // the sheet offers to return to it
  }

  let timer;
  let last = 0;
  let writing = Promise.resolve();
  const write = async () => {
    for (const name of NAMES) {
      const text = localStorage.getItem(name) ?? undefined;
      if (text === there[name]) continue;
      last = Date.now();
      const packed = text && (await pack(text));
      if (packed?.length > MOST) continue; // a very long one stays in this browser only
      await (packed ? rows.doc(name).set({ packed }) : rows.doc(name).delete());
      there[name] = text;
    }
  };
  const soon = () => {
    clearTimeout(timer);
    const wait = document.hidden ? 0 : Math.max(0, last + PAUSE - Date.now());
    timer = setTimeout(() => {
      writing = writing.then(write).catch((error) => {
        console.warn('No copy of the draft:', error.code ?? error);
        timer = setTimeout(soon, 6 * PAUSE);
      });
    }, wait);
  };
  addEventListener('draft', soon);
  soon();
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
