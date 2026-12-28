// The ink on the sheet: strokes in page units, drawn on two canvases the size of the screen.
// `ink` holds what is settled, `tip` the end of the current stroke, redrawn with every move.

import { Trace, pathsOf } from './trace.js';

export const INK = '#f0f0f0'; // light, on the grey sheet
export const BLACK = '#111'; // for the copy the model reads, on white
const ERASER = 11; // radius, screen px

export class Ink {
  strokes = [];
  #ink;
  #tip;
  #view = { scale: 1, top: 0, density: 1 };
  #history = [];
  #trace = null;
  #drawn = 0; // pieces of the current stroke already on the ink canvas
  #tipBox = null;
  #eraser = null; // { at, erased }

  constructor(inkCanvas, tipCanvas) {
    this.#ink = inkCanvas.getContext('2d');
    this.#tip = tipCanvas.getContext('2d');
  }

  get isEmpty() {
    return !this.strokes.length;
  }

  get canUndo() {
    return this.#history.length > 0;
  }

  /** The bottom of the lowest stroke, 0 for a blank sheet. */
  get bottom() {
    return this.strokes.reduce((bottom, stroke) => Math.max(bottom, stroke.box.bottom), 0);
  }

  // ——— View ———

  resize(width, height, density) {
    for (const { canvas } of [this.#ink, this.#tip]) {
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
    }
    this.#view.density = density;
    this.#tipBox = null;
  }

  /** `scale` is screen px per page unit, `top` the page position at the top of the screen. */
  look(scale, top) {
    Object.assign(this.#view, { scale, top });
    this.repaint();
  }

  repaint() {
    const context = this.#ink;
    const { width, height } = context.canvas;
    const { scale, top, density } = this.#view;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    this.#toPage(context);
    this.paintOn(context, INK, { left: -Infinity, right: Infinity, top, bottom: top + height / (density * scale) });
    if (this.#drawn) paint(context, pathsOf(this.#trace.points, 0, this.#drawn));
  }

  /** Draws the strokes on any canvas already set to page units. */
  paintOn(context, colour, within = null) {
    setPen(context, colour);
    for (const stroke of this.strokes) {
      if (within && !overlap(stroke.box, within)) continue;
      stroke.paths ??= pathsOf(stroke.points);
      paint(context, stroke.paths);
    }
  }

  // ——— Writing ———

  start(point) {
    this.#trace = new Trace();
    this.#drawn = 0;
    this.#trace.add(point);
    this.#drawTip([]);
  }

  extend(points, guesses) {
    for (const point of points) this.#trace.add(point);
    this.#drawSettled();
    this.#drawTip(guesses);
  }

  finish() {
    const trace = this.#trace;
    if (!trace) return;
    this.#trace = null;
    trace.finish();
    this.#clearTip();
    this.#toPage(this.#ink);
    setPen(this.#ink);
    paint(this.#ink, pathsOf(trace.points, this.#drawn));
    this.#drawn = 0;

    const stroke = { points: trace.points, box: boxOf(trace.points) };
    this.strokes.push(stroke);
    this.#history.push({ added: stroke });
  }

  #drawSettled() {
    const { points, settled } = this.#trace;
    const ready = Math.min(settled, points.length) - 1; // the last settled piece still needs its neighbour
    if (ready <= this.#drawn) return;
    this.#toPage(this.#ink);
    setPen(this.#ink);
    paint(this.#ink, pathsOf(points, this.#drawn, ready));
    this.#drawn = ready;
  }

  /** The rest of the stroke, and where the pen is about to be: it makes the ink feel closer to the tip. */
  #drawTip(guesses) {
    const { points } = this.#trace;
    const { width } = points.at(-1);
    const ahead = guesses.map(({ x, y }) => ({ x, y, width }));
    const line = [...points.slice(Math.max(0, this.#drawn - 1)), ...ahead];

    this.#clearTip();
    this.#toPage(this.#tip);
    setPen(this.#tip);
    paint(this.#tip, pathsOf(line, this.#drawn ? 1 : 0));
    this.#tipBox = boxOf(line);
  }

  #clearTip() {
    if (!this.#tipBox) return;
    const { left, top, right, bottom } = this.#tipBox;
    this.#toPage(this.#tip);
    this.#tip.clearRect(left, top, right - left, bottom - top);
    this.#tipBox = null;
  }

  // ——— Erasing whole strokes ———

  startErasing(point) {
    this.#eraser = { at: point, erased: [] };
    this.eraseTo([point]);
  }

  eraseTo(points) {
    const radius = ERASER / this.#view.scale;
    for (const point of points) {
      const hit = this.strokes.filter((stroke) => touches(stroke, this.#eraser.at, point, radius));
      this.#eraser.at = point;
      if (!hit.length) continue;
      this.#eraser.erased.push(...hit);
      this.strokes = this.strokes.filter((stroke) => !hit.includes(stroke));
      this.repaint();
    }
    this.#drawEraser(points.at(-1), radius);
  }

  finishErasing() {
    this.#clearTip();
    if (this.#eraser.erased.length) this.#history.push({ erased: this.#eraser.erased });
    this.#eraser = null;
  }

  #drawEraser({ x, y }, radius) {
    this.#clearTip();
    const context = this.#tip;
    this.#toPage(context);
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = 'rgb(255 255 255 / 18%)';
    context.fill();
    const edge = radius + 2;
    this.#tipBox = { left: x - edge, top: y - edge, right: x + edge, bottom: y + edge };
  }

  // ——— History ———

  undo() {
    const step = this.#history.pop();
    if (!step) return;
    if (step.added) this.strokes = this.strokes.filter((stroke) => stroke !== step.added);
    else this.strokes.push(...step.erased);
    this.repaint();
  }

  clear() {
    this.strokes = [];
    this.#history = [];
    this.#clearTip();
    this.repaint();
  }

  // ——— The draft: each stroke as a flat list of x, y, width ———

  pack() {
    const round = (value) => Math.round(value * 100) / 100;
    return this.strokes.map(({ points }) => points.flatMap(({ x, y, width }) => [round(x), round(y), width]));
  }

  unpack(packed) {
    this.clear();
    this.strokes = packed.map((flat) => {
      const points = [];
      for (let i = 0; i < flat.length; i += 3) points.push({ x: flat[i], y: flat[i + 1], width: flat[i + 2] });
      return { points, box: boxOf(points) };
    });
    this.#history = this.strokes.map((added) => ({ added }));
    this.repaint();
  }

  // ——— Coordinates ———

  #toPage(context) {
    const { scale, top, density } = this.#view;
    const zoom = scale * density;
    context.setTransform(zoom, 0, 0, zoom, 0, -top * zoom);
  }
}

function setPen(context, colour = INK) {
  context.strokeStyle = colour;
  context.lineCap = 'round';
  context.lineJoin = 'round';
}

function paint(context, paths) {
  for (const { width, path } of paths) {
    context.lineWidth = width;
    context.stroke(path);
  }
}

function boxOf(points) {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x - 4);
    box.top = Math.min(box.top, y - 4);
    box.right = Math.max(box.right, x + 4);
    box.bottom = Math.max(box.bottom, y + 4);
  }
  return box;
}

function overlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Whether the eraser, moving from a to b, comes within `radius` of the stroke. */
function touches(stroke, a, b, radius) {
  const swept = {
    left: Math.min(a.x, b.x) - radius,
    right: Math.max(a.x, b.x) + radius,
    top: Math.min(a.y, b.y) - radius,
    bottom: Math.max(a.y, b.y) + radius,
  };
  if (!overlap(stroke.box, swept)) return false;
  const { points } = stroke;
  return points.some((point, i) => gap(point, points[i + 1] ?? point, a, b) < radius);
}

/** Distance between the segments pq and ab. */
function gap(p, q, a, b) {
  if (side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0) return 0;
  return Math.min(toSegment(p, a, b), toSegment(q, a, b), toSegment(a, p, q), toSegment(b, p, q));
}

function side(a, b, point) {
  return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
}

function toSegment(point, a, b) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}
