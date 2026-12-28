// The map: a white dot with a title for every note, a line between similar ones. A coloured dot
// is a topic, its notes hang on it. A tap opens the original. Positions are remembered, so the
// map stays familiar.

import { calm, h, icon } from './dom.js';
import { place } from './layout.js';
import { isRead, library, titleOf } from './server.js';

const SVG = 'http://www.w3.org/2000/svg';
const DOT = 10; // px from the edge of a node to the middle of its dot
const LABEL = 22; // px from the middle of the dot to the first line of a label below it
const ABOVE = 13; // px from the last line of a label above the dot to its middle
const LINE = 16; // px per line
const LETTERS = 18; // per line, two lines at most
const ZOOM = { min: 0.2, max: 2.5, fit: 1.4, readable: 0.8 };
const EDGE = { side: 20, top: 52, bottom: 24 }; // px, the top one for «Разобрать»
const LOOSE = 'loose'; // the group of notes without a topic

export class Graph {
  #root;
  #svg = s('svg', { class: 'map', role: 'group', 'aria-label': 'Карта записей' });
  #lines = s('g', { class: 'links' });
  #dots = s('g');
  #whole = h('button', { class: 'tool whole-map', 'aria-label': 'Вся карта', onclick: () => this.#showAll() }, icon('whole'));
  #empty = h('p', { class: 'empty' }, 'Пока пусто. ', h('a', { href: '#/' }, 'Напиши первый лист'));

  #spots = new Map(readSpots()); // id → { x, y, topic, width, height }, on the map's own plane
  #shown = new Map(); // the same, as drawn right now: moves towards #spots
  #items = new Map(); // id → a node from #nodes() with its element
  #links = []; // [{ element, ends: [id, id] }]
  #view = { x: 0, y: 0, zoom: 1 };
  #moved = false; // the person has moved the map, so it no longer centres itself
  #motion = 0;

  constructor(root) {
    this.#root = root;
    this.#svg.append(this.#lines, this.#dots);
    root.append(this.#svg, this.#whole, this.#empty);
    this.#listen();
    new ResizeObserver(() => this.update()).observe(root);
  }

  /** Brings the map up to date with the notebook. */
  update() {
    this.#empty.hidden = !library.version || library.notes.length > 0;
    if (!this.#root.clientWidth) return; // on another screen; the next resize catches up
    this.#light();

    const links = similar();
    const nodes = this.#nodes(links);
    const inPlace = ({ id, topic, width, height }) => {
      const spot = this.#spots.get(id);
      return spot?.topic === topic && spot.width >= width && spot.height >= height; // a longer title needs more room
    };
    if (nodes.every(inPlace)) {
      for (const id of this.#spots.keys()) if (!nodes.some((node) => node.id === id)) this.#spots.delete(id);
    } else {
      this.#spots = place(nodes, links, this.#spots, this.#root.clientWidth / this.#root.clientHeight);
      for (const { id, width, height } of nodes) Object.assign(this.#spots.get(id), { width, height });
      localStorage.map = JSON.stringify([...this.#spots]);
    }
    this.#turnLabels(nodes);
    this.#sync(nodes, links);
    this.#go(this.#moved ? this.#view : this.#fitting(nodes, ZOOM.readable));
  }

  // ——— What is on the map ———

  #nodes(links) {
    const notes = library.notes.map((note) => {
      const count = links.filter((ends) => ends.includes(note.id)).length;
      return node({ id: note.id, topic: note.topic ?? LOOSE, note, lines: twoLines(titleOf(note)), radius: 4.5 + Math.min(4, count) });
    });
    const used = new Set(library.notes.map((note) => note.topic));
    const hubs = library.topics
      .filter((topic) => used.has(topic.id))
      .map(({ id, name, colour }) => node({ id: `hub-${id}`, topic: id, hub: true, colour, lines: [name], radius: 7 }));
    return [...hubs, ...notes];
  }

  /** A note above its topic has the label on top of the dot, so the line to the topic doesn't cross it. */
  #turnLabels(nodes) {
    const hubs = new Map(nodes.filter((each) => each.hub).map((each) => [each.topic, this.#spots.get(each.id).y - each.height / 2]));
    for (const each of nodes) {
      const bottom = this.#spots.get(each.id).y + each.height / 2;
      each.above = !each.hub && hubs.has(each.topic) && bottom <= hubs.get(each.topic) + DOT;
    }
  }

  #sync(nodes, links) {
    const kept = new Set(nodes.map((each) => each.id));
    for (const [id, item] of this.#items) {
      if (kept.has(id)) continue;
      item.element.remove();
      this.#items.delete(id);
      this.#shown.delete(id);
    }
    for (const each of nodes) {
      const element = this.#items.get(each.id)?.element ?? this.#newElement(each);
      this.#items.set(each.id, { ...each, element });
      element.querySelector('.point').setAttribute('r', each.radius);
      element.querySelector('text').replaceChildren(
        ...each.lines.map((line, i) => {
          const y = each.above ? -ABOVE - (each.lines.length - 1 - i) * LINE : LABEL + i * LINE;
          const span = s('tspan', { x: 0, y });
          span.textContent = line;
          return span;
        }),
      );
      if (each.hub) {
        element.style.setProperty('--topic', `var(--topic-${each.colour})`);
        continue;
      }
      element.classList.toggle('waiting', !isRead(each.note));
      element.classList.toggle('unsure', isRead(each.note) && !each.note.sure);
      element.setAttribute('aria-label', titleOf(each.note));
    }

    const spokes = nodes
      .filter((each) => each.note?.topic)
      .map(({ id, topic, note }) => {
        const { colour } = this.#items.get(`hub-${topic}`);
        return { ends: [`hub-${topic}`, id], class: note.sure ? 'spoke' : 'spoke guess', style: `--topic: var(--topic-${colour})` };
      });
    this.#links = [...spokes, ...links.map((ends) => ({ ends, class: 'similar' }))].map(({ ends, ...look }) => ({ ends, element: s('line', look) }));
    this.#lines.replaceChildren(...this.#links.map((link) => link.element));
  }

  #newElement({ id, hub, topic }) {
    const element = hub
      ? s('g', { class: 'node hub', role: 'button', tabindex: 0 })
      : s('a', { class: 'node', href: `#/note/${id}` });
    if (hub) {
      element.addEventListener('click', () => this.#visit(topic));
      element.addEventListener('keydown', (event) => event.key === 'Enter' && this.#visit(topic));
    }
    element.dataset.id = id;
    element.append(s('circle', { class: 'reach', r: 22 }), s('circle', { class: 'point' }), s('text'));
    this.#dots.append(element);
    return element;
  }

  // ——— Drawing ———

  #draw() {
    const { x, y, zoom } = this.#view;
    const size = sizeAt(zoom);
    for (const [id, item] of this.#items) {
      const spot = this.#shown.get(id);
      const across = spot.x * zoom + x;
      const side = item.above ? -1 : 1; // of the dot, for the label
      const down = spot.y * zoom + y - side * (item.height / 2 - DOT) * size; // the middle of the dot
      item.element.setAttribute('transform', `translate(${across.toFixed(1)} ${down.toFixed(1)}) scale(${size.toFixed(3)})`);
      item.at = [across, down];
      item.dot = [across - 10 * size, down - 10 * size, across + 10 * size, down + 10 * size];
      const half = (item.width / 2) * size;
      const [near, far] = [down + side * 10 * size, down + side * (item.height - DOT) * size];
      item.label = [across - half, Math.min(near, far), across + half, Math.max(near, far)];
    }
    for (const { element, ends } of this.#links) {
      const [[x1, y1], [x2, y2]] = ends.map((id) => this.#items.get(id).at);
      for (const [name, value] of Object.entries({ x1, y1, x2, y2 })) element.setAttribute(name, value.toFixed(1));
    }
    this.#hideCrowdedLabels();
  }

  /** Zoomed out, labels would run into each other. Some give way, the dots and the topics stay. */
  #hideCrowdedLabels() {
    const items = [...this.#items.values()];
    const taken = items.map((item) => ({ item, box: item.dot }));
    for (const item of items) {
      const quiet = !item.hub && taken.some((other) => other.item !== item && overlap(item.label, other.box));
      item.element.classList.toggle('quiet', quiet);
      if (!quiet) taken.push({ item, box: item.label });
    }
  }

  /** While a dot is under the pointer, only what it is linked to stays bright. */
  #light(id) {
    this.#svg.classList.toggle('lit', Boolean(id));
    const near = new Set([id]);
    for (const { element, ends } of this.#links) {
      element.classList.toggle('near', ends.includes(id));
      if (ends.includes(id)) for (const end of ends) near.add(end);
    }
    for (const [other, { element }] of this.#items) element.classList.toggle('near', near.has(other));
  }

  /** Moves the notes to their places and the view to `view`, together. */
  #go(view) {
    const from = { ...this.#view };
    const starts = new Map([...this.#spots].map(([id, spot]) => [id, this.#shown.get(id) ?? spot]));
    const first = !this.#shown.size;
    const motion = ++this.#motion;
    const begin = performance.now();
    const step = (now) => {
      if (motion !== this.#motion) return;
      const t = first || calm.matches ? 1 : Math.min(1, Math.max(0, now - begin) / 480);
      const mix = (a, b) => a + (b - a) * (1 - (1 - t) ** 3);
      this.#view = { x: mix(from.x, view.x), y: mix(from.y, view.y), zoom: mix(from.zoom, view.zoom) };
      this.#shown = new Map(
        [...this.#spots].map(([id, spot]) => {
          const start = starts.get(id);
          return [id, { x: mix(start.x, spot.x), y: mix(start.y, spot.y) }];
        }),
      );
      this.#draw();
      if (t < 1) requestAnimationFrame(step);
    };
    step(begin);
    this.#offerWhole();
  }

  /** The button is only there when some of the map is out of sight. */
  #offerWhole() {
    const items = [...this.#items.values()];
    this.#whole.hidden = !items.length || !(this.#moved || this.#fitting(items, ZOOM.min).zoom < ZOOM.readable);
  }

  // ——— Moving around ———

  /** The view that shows the given nodes with their labels, not smaller than `least`. */
  #fitting(nodes, least) {
    if (!nodes.length) return this.#view;
    const room = { x: this.#root.clientWidth - 2 * EDGE.side, y: this.#root.clientHeight - EDGE.top - EDGE.bottom };
    let zoom = ZOOM.fit;
    let box = this.#extent(nodes, zoom);
    for (let i = 0; i < 20 && zoom > least; i++) {
      const fit = Math.min(room.x / (box.right - box.left), room.y / (box.bottom - box.top));
      if (fit >= 1) break;
      zoom = Math.max(least, zoom * Math.max(0.8, fit)); // step by step: labels shrink less than distances
      box = this.#extent(nodes, zoom);
    }
    return {
      zoom,
      x: EDGE.side + room.x / 2 - (box.left + box.right) / 2,
      y: EDGE.top + room.y / 2 - (box.top + box.bottom) / 2,
    };
  }

  #extent(nodes, zoom) {
    const half = sizeAt(zoom) / 2;
    const edge = (pick, axis, length, sign) => {
      return pick(...nodes.map((each) => this.#spots.get(each.id)[axis] * zoom + sign * each[length] * half));
    };
    return {
      left: edge(Math.min, 'x', 'width', -1),
      right: edge(Math.max, 'x', 'width', 1),
      top: edge(Math.min, 'y', 'height', -1),
      bottom: edge(Math.max, 'y', 'height', 1),
    };
  }

  #showAll() {
    this.#moved = false;
    this.#go(this.#fitting([...this.#items.values()], ZOOM.min));
  }

  #visit(topic) {
    this.#moved = true;
    this.#go(this.#fitting([...this.#items.values()].filter((item) => item.topic === topic), ZOOM.readable));
  }

  #zoomAt(x, y, factor) {
    const zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, this.#view.zoom * factor));
    const real = zoom / this.#view.zoom;
    this.#view = { zoom, x: x - (x - this.#view.x) * real, y: y - (y - this.#view.y) * real };
  }

  #listen() {
    const svg = this.#svg;
    const down = new Map(); // pointer id → { x, y }
    let dragged = false;
    let frame = 0;
    const redraw = () => {
      this.#motion++; // the hand wins over any animation: notes jump to where they were going
      this.#shown = new Map(this.#spots);
      this.#moved = true;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        this.#draw();
        this.#offerWhole();
      });
    };
    const position = (event) => {
      const box = svg.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };

    svg.addEventListener('pointerover', (event) => this.#light(event.target.closest('.node')?.dataset.id));
    svg.addEventListener('pointerleave', () => this.#light());

    svg.addEventListener('pointerdown', (event) => {
      if (!down.size) dragged = false;
      down.set(event.pointerId, { ...position(event), start: position(event) });
    });
    svg.addEventListener('pointermove', (event) => {
      const last = down.get(event.pointerId);
      if (!last) return;
      const now = position(event);
      if (!dragged && Math.hypot(now.x - last.start.x, now.y - last.start.y) < 7) return;
      if (!dragged) svg.setPointerCapture(event.pointerId); // not on the first touch: it would take the tap from the note
      dragged = true;
      const other = [...down].find(([id]) => id !== event.pointerId)?.[1];
      if (other) {
        const before = Math.hypot(last.x - other.x, last.y - other.y) || 1;
        const middle = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
        this.#zoomAt(middle.x, middle.y, Math.hypot(now.x - other.x, now.y - other.y) / before);
        this.#view.x += (now.x - last.x) / 2;
        this.#view.y += (now.y - last.y) / 2;
      } else {
        this.#view.x += now.x - last.x;
        this.#view.y += now.y - last.y;
      }
      Object.assign(last, now);
      redraw();
    });
    for (const type of ['pointerup', 'pointercancel']) svg.addEventListener(type, (event) => down.delete(event.pointerId));
    svg.addEventListener('pointerleave', (event) => dragged || down.delete(event.pointerId));
    svg.addEventListener(
      'click',
      (event) => {
        if (!dragged) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    svg.addEventListener('dragstart', (event) => event.preventDefault());

    svg.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const { x, y } = position(event);
        if (event.ctrlKey || event.metaKey) this.#zoomAt(x, y, Math.exp(-event.deltaY / 150));
        else {
          this.#view.x -= event.deltaX;
          this.#view.y -= event.deltaY;
        }
        redraw();
      },
      { passive: false },
    );
  }
}

/** Adds the size of the dot and its label together. */
function node(each) {
  const widest = Math.max(...each.lines.map((line) => textWidth(line, each.hub ? 600 : 400, each.hub ? 15 : 13)));
  return { ...each, width: widest + 6, height: DOT + LABEL + (each.lines.length - 1) * LINE + 4 };
}

/** A title in two short lines, cut between words if it is longer. */
function twoLines(title) {
  const lines = [''];
  const glued = title.replace(/(^|\s)(\S{1,2})\s+/g, '$1$2\u00a0'); // «в», «и», "of" go with the next word
  for (const word of glued.split(/[^\S\u00a0]+/)) {
    const line = lines.at(-1);
    if (!line) lines[lines.length - 1] = word;
    else if (line.length + word.length < LETTERS) lines[lines.length - 1] = `${line} ${word}`;
    else if (lines.length < 2) lines.push(word);
    else {
      lines[1] += '…';
      break;
    }
  }
  return lines.map((line) => (line.length > LETTERS + 6 ? `${line.slice(0, LETTERS + 5)}…` : line)); // one very long word
}

/** Dots and labels shrink with the map, but stay readable. */
function sizeAt(zoom) {
  return Math.min(1.2, Math.max(ZOOM.readable, zoom));
}

function overlap(a, b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/** Pairs of linked notes, each pair once. */
function similar() {
  const ids = new Set(library.notes.map((note) => note.id));
  const pairs = library.notes.flatMap((note) => note.links.filter((id) => ids.has(id)).map((id) => [note.id, id].sort()));
  return [...new Map(pairs.map((pair) => [pair.join(), pair])).values()];
}

function readSpots() {
  try {
    return JSON.parse(localStorage.map ?? '[]');
  } catch {
    return [];
  }
}

const ruler = document.createElement('canvas').getContext('2d');

function textWidth(text, weight, size) {
  ruler.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`;
  return ruler.measureText(text).width;
}

function s(tag, attributes = {}) {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}
