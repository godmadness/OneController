// The map: a dot with a title for every note, a line between similar ones, an island for every
// topic. A tap opens the original. Positions are remembered, so the map stays familiar.

import { calm, fill, h } from './dom.js';
import { outline, place } from './layout.js';
import { isRead, library, titleOf } from './server.js';

const SVG = 'http://www.w3.org/2000/svg';
const NOTE = 54; // px, dot and label together
const DOT = -13; // the dot above the middle of the note, the label below it
const LABEL = 17;
const HEADING = 34;
const LONGEST = 27; // characters in a label
const ZOOM = { min: 0.2, max: 2.5, fit: 1.1, readable: 0.7 };
const SMALLEST = 0.8; // of the usual size, for dots and labels when zoomed out
const EDGE = { side: 30, top: 76, bottom: 96 }; // px for «Разобрать» and the legend
const LOOSE = 'loose'; // the island of notes without a topic

export class Graph {
  #root;
  #svg = s('svg', { class: 'map', role: 'group', 'aria-label': 'Карта записей' });
  #layers = Object.fromEntries(['islands', 'links', 'headings', 'notes'].map((name) => [name, s('g', { class: name })]));
  #legend = h('div', { class: 'legend' });
  #empty = h(
    'p',
    { class: 'empty' },
    'Записей пока нет. Напиши первый ',
    h('a', { href: '#/' }, 'лист'),
    ', и здесь появится точка.',
  );

  #spots = new Map(readSpots()); // id → { x, y, topic }, on the map's own plane
  #shown = new Map(); // the same, as drawn right now: moves towards #spots
  #items = new Map(); // id → a node from #nodes() with its element and, once drawn, where its dot and label are
  #links = []; // [{ element, ends: [id, id] }]
  #islands = new Map(); // topic → path
  #view = { x: 0, y: 0, zoom: 1 };
  #moved = false; // the person has moved the map, so it no longer centres itself
  #motion = 0;

  constructor(root) {
    this.#root = root;
    this.#svg.append(...Object.values(this.#layers));
    root.append(this.#svg, this.#legend, this.#empty);
    this.#listen();
    new ResizeObserver(() => this.#resized()).observe(root);
  }

  /** Brings the map up to date with the notebook. */
  update() {
    this.#empty.hidden = library.notes.length > 0;
    this.#legend.hidden = !this.#topics().length;
    if (!this.#root.clientWidth) return; // on another screen; the next resize catches up

    const nodes = this.#nodes();
    const links = similar();
    const settled = nodes.every((node) => this.#spots.get(node.id)?.topic === node.topic);
    if (settled) {
      for (const id of this.#spots.keys()) if (!nodes.some((node) => node.id === id)) this.#spots.delete(id);
    } else {
      this.#spots = place(nodes, links, this.#spots, this.#root.clientWidth / this.#root.clientHeight);
      localStorage.map = JSON.stringify([...this.#spots]);
    }
    this.#sync(nodes, links);
    this.#drawLegend();
    this.#go(this.#moved ? this.#view : this.#fitting(nodes, ZOOM.readable));
  }

  // ——— What is on the map ———

  #topics() {
    const count = (id) => library.notes.filter((note) => note.topic === id).length;
    const topics = library.topics.map((topic) => ({ ...topic, count: count(topic.id) }));
    const loose = count(null);
    if (loose) topics.push({ id: LOOSE, name: 'Без темы', colour: 8, count: loose });
    return topics;
  }

  #nodes() {
    const notes = library.notes.map((note) => {
      const title = titleOf(note);
      const text = title.length > LONGEST ? `${title.slice(0, LONGEST - 1).trimEnd()}…` : title;
      const colour = library.topics.find((topic) => topic.id === note.topic)?.colour ?? 8;
      return { id: note.id, topic: note.topic ?? LOOSE, note, title, text, colour, width: textWidth(text, 15, 500) + 12, height: NOTE };
    });
    const headings = this.#topics().map(({ id, name, colour }) => {
      return { id: `heading-${id}`, topic: id, heading: true, text: name, colour, width: textWidth(name, 20, 650), height: HEADING };
    });
    return [...notes, ...headings];
  }

  #sync(nodes, links) {
    const kept = new Set(nodes.map((node) => node.id));
    for (const [id, item] of this.#items) {
      if (kept.has(id)) continue;
      item.element.remove();
      this.#items.delete(id);
      this.#shown.delete(id);
    }
    for (const node of nodes) {
      let element = this.#items.get(node.id)?.element;
      if (!element) {
        element = node.heading ? s('text', { class: 'heading' }) : noteElement(node.id);
        this.#layers[node.heading ? 'headings' : 'notes'].append(element);
      }
      this.#items.set(node.id, { ...node, element });
      if (node.heading) {
        element.textContent = node.text;
        continue;
      }
      element.style.setProperty('--topic', `var(--topic-${node.colour})`);
      element.classList.toggle('waiting', !isRead(node.note));
      element.classList.toggle('unsure', isRead(node.note) && !node.note.sure);
      element.setAttribute('aria-label', node.title);
      element.querySelector('.title').textContent = node.text;
    }

    this.#layers.links.replaceChildren();
    this.#links = links.map((ends) => ({ ends, element: s('line') }));
    this.#layers.links.append(...this.#links.map((link) => link.element));

    this.#layers.islands.replaceChildren();
    this.#islands = new Map(
      this.#topics().map(({ id, colour }) => [id, s('path', { style: `--topic: var(--topic-${colour})` })]),
    );
    this.#layers.islands.append(...this.#islands.values());
  }

  #drawLegend() {
    const topics = this.#topics();
    const all = h('button', { class: 'chip', onclick: () => this.#showAll() }, 'Вся карта');
    const chips = topics.map(({ id, name, colour, count }) => {
      const dot = h('i', { class: 'dot', style: `--topic: var(--topic-${colour})` });
      return h('button', { class: 'chip', onclick: () => this.#visit(id) }, dot, name, h('span', { class: 'count' }, String(count)));
    });
    fill(this.#legend, topics.length > 1 && all, chips);
  }

  // ——— Drawing ———

  #draw() {
    const { x, y, zoom } = this.#view;
    const size = sizeAt(zoom);
    const at = (id) => {
      const spot = this.#shown.get(id);
      return [spot.x * zoom + x, spot.y * zoom + y];
    };
    for (const [id, item] of this.#items) {
      const [middle, centre] = at(id);
      item.element.setAttribute('transform', `translate(${middle.toFixed(1)} ${centre.toFixed(1)}) scale(${size.toFixed(3)})`);
      const box = (width, top, bottom) => [middle - (width / 2) * size, centre + top * size, middle + (width / 2) * size, centre + bottom * size];
      item.label = item.heading ? box(item.width, -HEADING / 2, HEADING / 2) : box(item.width, 3, NOTE / 2);
      item.dot = item.heading ? item.label : box(26, -NOTE / 2, 0);
    }
    for (const { element, ends } of this.#links) {
      const [[x1, y1], [x2, y2]] = ends.map(at);
      const lift = DOT * size;
      for (const [name, value] of Object.entries({ x1, y1: y1 + lift, x2, y2: y2 + lift })) element.setAttribute(name, value.toFixed(1));
    }
    this.#hideCrowdedLabels();
    for (const [topic, path] of this.#islands) {
      const corners = [...this.#items.values()]
        .filter((item) => item.topic === topic)
        .flatMap((item) => (item.quiet ? [item.dot] : [item.dot, item.label]))
        .flatMap(([left, top, right, bottom]) => [[left, top], [right, top], [right, bottom], [left, bottom]]);
      path.setAttribute('d', `M${outline(corners).map((corner) => corner.map(Math.round).join(' ')).join('L')}Z`);
    }
  }

  /** Zoomed out, labels would run into each other. Some give way, the dots stay. */
  #hideCrowdedLabels() {
    const items = [...this.#items.values()];
    const taken = items.map((item) => ({ item, box: item.dot }));
    for (const item of items) {
      if (item.heading) continue;
      item.quiet = taken.some((other) => other.item !== item && overlap(item.label, other.box));
      item.element.classList.toggle('quiet', item.quiet);
      if (!item.quiet) taken.push({ item, box: item.label });
    }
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
    const size = sizeAt(zoom) / 2;
    const edge = (pick, axis, length, sign) => {
      return pick(...nodes.map((node) => this.#spots.get(node.id)[axis] * zoom + sign * node[length] * size));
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

  #resized() {
    if (!this.#root.clientWidth) return;
    this.update();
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
      });
    };
    const position = (event) => {
      const box = svg.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };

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
    svg.addEventListener('click', (event) => dragged && event.preventDefault(), true);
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

function noteElement(id) {
  const link = s('a', { class: 'note', href: `#/note/${id}` });
  const doubt = s('text', { class: 'question', y: DOT + 4.5 });
  doubt.textContent = '?';
  link.append(
    s('circle', { class: 'reach', cy: DOT, r: 24 }),
    s('circle', { class: 'point', cy: DOT, r: 9 }),
    doubt,
    s('text', { class: 'title', y: LABEL }),
  );
  return link;
}

function sizeAt(zoom) {
  return Math.min(1, Math.max(SMALLEST, zoom));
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

function textWidth(text, size, weight) {
  ruler.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`;
  return ruler.measureText(text).width;
}

function s(tag, attributes = {}) {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}
