// A page on its way to Claude through claude.use('sample'). Every picture is shrunk there to 1568 squares
// of 28 px, too few for a full page of small handwriting, but four pictures are allowed. So the page goes
// in as a whole, and where that shows more, once again in two or three parts.

const SIDE = 1568; // px, the longest one
const PIXELS = (1568 - 56) * 28 ** 2; // less the squares that stay half empty along the edges
const WORTH_IT = 1.2; // times larger than on the whole page, or the parts are not sent
const OVERLAP = 0.05; // of the page, so that a line under the cut is whole on one of the parts

const WAYS = [
  { count: 2, across: false, said: 'its upper and its lower half' },
  { count: 3, across: false, said: 'its upper, middle and lower part' },
  { count: 2, across: true, said: 'its left and its right half' },
];

/** The pictures to send, and what to say about them. */
export async function withParts(blob) {
  try {
    const page = await createImageBitmap(blob);
    const whole = scaleOf(page.width, page.height);
    const ways = WAYS.map((way) => ({ ...way, gain: gainOf(way, page) / whole }));
    // Rows keep lines of text in one piece, so columns have to show clearly more to be chosen.
    const best = ways.reduce((a, b) => (b.gain > a.gain * (b.across ? 1.15 : 1.05) ? b : a));
    if (best.gain < WORTH_IT) return { images: [blob], said: '' };

    const parts = await Promise.all(cut(page, best).map((part) => pictureOf(page, part, blob.type)));
    const said = `Picture 1 is the whole page. The ${parts.length} pictures after it show ${best.said} again, closer and overlapping a little, so that small handwriting can be read. Nothing on them is new: don't count it twice.`;
    return { images: [blob, ...parts], said };
  } catch (error) {
    console.warn('The page goes in one piece:', error.message);
    return { images: [blob], said: '' };
  }
}

function scaleOf(width, height) {
  return Math.min(1, SIDE / Math.max(width, height), Math.sqrt(PIXELS / (width * height)));
}

function gainOf({ count, across }, { width, height }) {
  const share = 1 / count + OVERLAP;
  return across ? scaleOf(width * share, height) : scaleOf(width, height * share);
}

function cut(page, { count, across }) {
  const { width, height } = page;
  const length = across ? width : height;
  const cuts = [0, ...quietPlaces(page, count, across).map((place) => place * length), length];
  const more = (OVERLAP / 2) * length;
  return cuts.slice(1).map((end, i) => {
    const from = Math.max(0, cuts[i] - more);
    const to = Math.min(length, end + more);
    return across ? { x: from, y: 0, width: to - from, height } : { x: 0, y: from, width, height: to - from };
  });
}

/** Where to cut, 0 to 1: close to equal shares, but between lines or columns rather than through them. */
function quietPlaces(page, count, across) {
  const STRIPS = 240;
  const DEPTH = 160;
  const canvas = canvasOf(across ? STRIPS : DEPTH, across ? DEPTH : STRIPS);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(page, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const grey = (strip, i) => data[4 * (across ? i * STRIPS + strip : strip * DEPTH + i) + 1];
  const busy = Array.from({ length: STRIPS }, (_, strip) => {
    let changes = 0;
    for (let i = 1; i < DEPTH; i++) changes += Math.abs(grey(strip, i) - grey(strip, i - 1));
    return changes;
  });
  const around = (strip) => busy[strip - 1] + busy[strip] + busy[strip + 1];
  return Array.from({ length: count - 1 }, (_, i) => {
    const middle = Math.round((STRIPS * (i + 1)) / count);
    let best = middle;
    for (let away = 1; away <= STRIPS * 0.08; away++) {
      for (const strip of [middle - away, middle + away]) if (around(strip) < around(best)) best = strip;
    }
    return (best + 0.5) / STRIPS;
  });
}

function pictureOf(page, { x, y, width, height }, type) {
  const scale = scaleOf(width, height);
  const canvas = canvasOf(Math.round(width * scale), Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(page, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), type, 0.9);
  });
}

function canvasOf(width, height) {
  return Object.assign(document.createElement('canvas'), { width, height });
}
