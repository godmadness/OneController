// Turns the sheet into pictures: the original, and a copy the model can read well.

import { BLACK, INK } from './ink.js';
import { drawPaper } from './paper.js';

const LARGEST = 16e6; // pixels; Safari on iPad gives up on bigger canvases

// What Claude sees without shrinking the picture any further.
const LONG_EDGE = 2576;
const TOKENS = 4784;
const PATCH = 28; // px, one token

/** The largest scale at which a picture of this size still reaches the model untouched. */
export function scaleForModel(width, height, most = 2) {
  const byArea = Math.sqrt(((TOKENS - 150) * PATCH ** 2) / (width * height)); // 150 for partial patches at the edges
  return Math.min(most, LONG_EDGE / Math.max(width, height), byArea);
}

/** `area` is in page units. The picture looks like the sheet, or is black on white `forModel`. */
export function picture({ page, ink, text, area, paper, forModel }) {
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  const scale = forModel ? scaleForModel(width, height) : Math.min(2, Math.sqrt(LARGEST / (width * height)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.setTransform(scale, 0, 0, scale, -area.left * scale, -area.top * scale);
  if (forModel) {
    context.fillStyle = '#fff';
    context.fillRect(area.left, area.top, width, height);
  } else {
    drawPaper(context, paper, page.width, area.bottom);
  }
  const colour = forModel ? BLACK : INK;
  if (text) drawText(context, text, colour);
  ink.paintOn(context, colour);
  return toBlob(canvas, 'image/png');
}

/** The part of the page that has something on it, with some air around. */
export function spreadFor({ page, ink, text }) {
  const boxes = ink.strokes.map((stroke) => stroke.box);
  if (text) {
    const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = text;
    boxes.push({ left, top, right: left + offsetWidth, bottom: top + offsetHeight });
  }
  const air = 24;
  return {
    left: Math.max(0, Math.min(...boxes.map((box) => box.left)) - air),
    top: Math.max(0, Math.min(...boxes.map((box) => box.top)) - air),
    right: Math.min(page.width, Math.max(...boxes.map((box) => box.right)) + air),
    bottom: Math.max(...boxes.map((box) => box.bottom)) + air,
  };
}

export function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Не вышло сделать картинку листа.'))), type, quality);
  });
}

/** Draws typed text line by line, broken exactly where the browser broke it. */
function drawText(context, element, colour) {
  const style = getComputedStyle(element);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = colour;
  context.textBaseline = 'alphabetic';
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = context.measureText('Щg');
  const padding = parseFloat(style.paddingTop);
  const step = parseFloat(style.lineHeight);
  const baseline = padding + (step - ascent - descent) / 2 + ascent;
  linesOf(element).forEach((line, i) => {
    context.fillText(line, element.offsetLeft, element.offsetTop + baseline + i * step);
  });
}

function linesOf(element) {
  const node = element.firstChild;
  const range = document.createRange();
  const lines = [''];
  let top = null;
  let at = 0;
  for (const character of node.data) {
    range.setStart(node, at);
    range.setEnd(node, (at += character.length));
    const rect = range.getClientRects()[0];
    const wrapped = rect && top !== null && rect.top - top > rect.height / 2;
    if (character === '\n' || wrapped) lines.push('');
    if (character === '\n') top = null;
    else {
      top = rect?.top ?? top;
      lines[lines.length - 1] += character;
    }
  }
  return lines;
}

/** A photo turned upright and brought to the size the model reads. The photo itself is sent unchanged. */
export async function photoForModel(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
  } catch {
    throw new Error('Это фото не открылось. Подойдёт JPEG или PNG.');
  }
  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = scaleForModel(width, height, 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  URL.revokeObjectURL(image.src);
  return toBlob(canvas, 'image/jpeg', 0.92);
}
