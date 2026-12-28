// One pen stroke while it is being drawn: points in page units, with a width each.
//
// Safari before 26.2 reports the pen in whole pixels, which turns slow handwriting into
// a staircase. The true position is within half a pixel of the reported one, so the last
// few points stay loose and are pulled into the smoothest line that still fits.

const LOOSE = 10;
const PASSES = 6;
const NEAR = 0.3; // points closer than this add nothing

export class Trace {
  points = [];
  /** Points before this index have their final place. */
  settled = 0;
  #raw = [];
  #pressure = null;

  /** `slack` is how far the true position can be from (x, y). */
  add({ x, y, pressure, slack }) {
    const last = this.#raw.at(-1);
    if (last && Math.hypot(x - last.x, y - last.y) < NEAR) return;

    this.#pressure = this.#pressure === null ? pressure : this.#pressure + (pressure - this.#pressure) * 0.4;
    this.#raw.push({ x, y, slack });
    this.points.push({ x, y, width: widthFor(this.#pressure) });
    this.#relax();
    this.#settle();
  }

  finish() {
    this.settled = this.points.length;
  }

  #relax() {
    const { points } = this;
    const end = points.length - 1;
    for (let pass = 0; pass < PASSES; pass++) {
      for (let i = Math.max(1, this.settled); i < end; i++) {
        const { x, y, slack } = this.#raw[i];
        points[i].x = clamp(smoothest(points, i, 'x'), x - slack, x + slack);
        points[i].y = clamp(smoothest(points, i, 'y'), y - slack, y + slack);
      }
    }
  }

  #settle() {
    while (this.settled < this.points.length) {
      const old = this.points.length - this.settled > LOOSE;
      if (!old && this.#raw[this.settled].slack) return;
      this.settled++;
    }
  }
}

/** Where a point would sit if the line bent as little as possible around it. */
function smoothest(points, i, axis) {
  const near = points[i - 1][axis] + points[i + 1][axis];
  if (i < 2 || i + 2 >= points.length) return near / 2;
  return (4 * near - points[i - 2][axis] - points[i + 2][axis]) / 6;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Rounded to eighths so that neighbouring pieces can share one path. */
function widthFor(pressure) {
  return Math.round((1.1 + 2.6 * pressure) * 8) / 8;
}

/**
 * The curve through the points: quadratics between midpoints, one path per width.
 * Piece k runs around point k, so pieces from..to-1 can be drawn while the rest still moves.
 */
export function pathsOf(points, from = 0, to = points.length) {
  if (points.length === 1) return [dot(points[0])];
  const paths = [];
  for (let k = from; k < to; k++) {
    const { x, y, width } = points[k];
    if (paths.at(-1)?.width !== width) {
      const path = new Path2D();
      path.moveTo(...knot(points, k));
      paths.push({ width, path });
    }
    paths.at(-1).path.quadraticCurveTo(x, y, ...knot(points, k + 1));
  }
  return paths;
}

function knot(points, k) {
  const after = points[Math.min(k, points.length - 1)];
  if (k === 0 || k === points.length) return [after.x, after.y];
  return [(points[k - 1].x + after.x) / 2, (points[k - 1].y + after.y) / 2];
}

/** A tap: the dot over an "i", a full stop. */
function dot({ x, y, width }) {
  const path = new Path2D();
  path.moveTo(x, y);
  path.lineTo(x + 0.01, y);
  return { width: Math.max(2.5, width * 1.25), path };
}
