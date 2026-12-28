// Places the notes on the map. Every topic is an island: first its notes settle into a tight
// group, then the islands settle around the middle. No two labels and no two islands overlap,
// and the same input always gives the same map.

const TICKS = 200;
const NOTES = { gap: 14, length: 90, wide: 1.5 }; // px between labels, px a link may have before it pulls
const ISLANDS = { gap: 58, length: 260 };

/**
 * `nodes`: [{ id, topic, width, height, heading }], sizes include the label. The `heading` is
 * the name of the topic and stands on top of its island.
 * `links`: [[id, id]]. `before`: Map id → { x, y, topic } from the last time, so that the map
 * stays familiar and only makes room for what is new.
 * Returns the same kind of Map, with the centres of the nodes.
 */
export function place(nodes, links, before = new Map(), wide = 1.4) {
  const topicOf = new Map(nodes.map((node) => [node.id, node.topic]));
  const islands = [];
  for (const topic of new Set(topicOf.values())) {
    islands.push(island(topic, nodes.filter((node) => node.topic === topic), links, before, islands.length));
  }

  const bridges = links.map((link) => link.map((id) => topicOf.get(id))).filter(([a, b]) => a !== b);
  if (before.size) settle(islands, bridges, { ...ISLANDS, wide, heat: 0.4 });
  else arrange(islands, bridges, { ...ISLANDS, wide });

  const placed = new Map();
  for (const { x, y, topic, spots } of islands) {
    for (const spot of spots) placed.set(spot.id, { x: Math.round(x + spot.x), y: Math.round(y + spot.y), topic });
  }
  return placed;
}

function island(topic, nodes, links, before, order) {
  const notes = nodes.filter((node) => !node.heading);
  const heading = nodes.find((node) => node.heading);
  const old = notes.map((note) => before.get(note.id)).map((spot) => (spot?.topic === topic ? spot : null));
  const known = old.filter(Boolean);
  const home = known.length ? { x: mean(known, 'x'), y: mean(known, 'y') } : spiral(order, 230);

  const spots = notes.map((note, i) => ({
    ...note,
    ...(old[i] ? { x: old[i].x - home.x, y: old[i].y - home.y } : spiral(i, 34)),
  }));
  if (!known.length) arrange(spots, links, NOTES);
  else if (known.length < notes.length) settle(spots, links, { ...NOTES, heat: 0.3 });

  let box = boxOf(spots);
  if (heading) {
    spots.push({ ...heading, x: (box.left + box.right) / 2, y: box.top - heading.height / 2 - 4 });
    box = boxOf(spots);
  }
  const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  for (const spot of spots) {
    spot.x -= middle.x;
    spot.y -= middle.y;
  }
  return {
    id: topic,
    topic,
    spots,
    width: box.right - box.left,
    height: box.bottom - box.top,
    x: home.x + middle.x,
    y: home.y + middle.y,
  };
}

/** With nothing to keep in place, tries several starting positions and keeps the most compact result. */
function arrange(boxes, links, options) {
  const step = mean(boxes, 'width') * 0.7;
  const starts = Math.max(2, Math.min(9, Math.round(300 / boxes.length)));
  let best = null;
  for (let turn = 0; turn < starts; turn++) {
    boxes.forEach((box, i) => Object.assign(box, spiral(i, step, turn)));
    settle(boxes, links, { ...options, heat: 1 });
    const { left, right, top, bottom } = boxOf(boxes);
    const size = Math.max((right - left) / options.wide, bottom - top);
    if (!best || size < best.size) best = { size, spots: boxes.map(({ x, y }) => ({ x, y })) };
  }
  boxes.forEach((box, i) => Object.assign(box, best.spots[i]));
}

/** Pulls boxes towards the middle and along their links, and keeps them from overlapping. */
function settle(boxes, links, { gap, length, wide, heat }) {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const pairs = links.map(([a, b]) => [byId.get(a), byId.get(b)]).filter(([a, b]) => a && b);
  for (let tick = 0; tick < TICKS; tick++) {
    const warm = heat * (1 - tick / TICKS);
    for (const [a, b] of pairs) {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const distance = Math.hypot(dx, dy) || 1;
      const pull = Math.max(0, (distance - length) / distance) * 0.05 * warm;
      a.x += dx * pull;
      a.y += dy * pull;
      b.x -= dx * pull;
      b.y -= dy * pull;
    }
    for (const box of boxes) {
      box.x -= box.x * 0.03 * warm;
      box.y -= box.y * 0.03 * wide * warm;
    }
    spread(boxes, gap, wide);
  }
  for (let i = 0; i < 200 && spread(boxes, gap, wide); i++);
}

/** Pushes overlapping boxes apart along the shorter way out, rather sideways if the map is wide. */
function spread(boxes, gap, wide) {
  let moved = false;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const overX = (a.width + b.width) / 2 + gap - Math.abs(dx);
      const overY = (a.height + b.height) / 2 + gap - Math.abs(dy);
      if (overX <= 0.5 || overY <= 0.5) continue;
      moved = true;
      const [axis, push] = overX < overY * wide ? ['x', (overX / 2) * (dx < 0 ? -1 : 1)] : ['y', (overY / 2) * (dy < 0 ? -1 : 1)];
      a[axis] -= push;
      b[axis] += push;
    }
  }
  return moved; // false once nothing overlaps any more
}

function boxOf(spots) {
  return {
    left: Math.min(...spots.map((spot) => spot.x - spot.width / 2)),
    right: Math.max(...spots.map((spot) => spot.x + spot.width / 2)),
    top: Math.min(...spots.map((spot) => spot.y - spot.height / 2)),
    bottom: Math.max(...spots.map((spot) => spot.y + spot.height / 2)),
  };
}

function spiral(i, step, turn = 0) {
  const angle = i * 2.4 + turn * 0.7;
  return { x: step * Math.sqrt(i) * Math.cos(angle), y: step * Math.sqrt(i) * Math.sin(angle) };
}

function mean(points, axis) {
  return points.reduce((sum, point) => sum + point[axis], 0) / points.length;
}

/** The convex outline around points [[x, y]]. */
export function outline(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const chain = [];
    for (const point of list) {
      while (chain.length > 1 && turn(chain.at(-2), chain.at(-1), point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

function turn(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
