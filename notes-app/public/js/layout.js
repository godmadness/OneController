// Places the notes on the map. A topic is a hub with its notes around it: first every group
// settles around its hub, then the groups settle around the middle. No two labels overlap,
// and the same input always gives the same map.

const TICKS = 200;
const NOTES = { gap: 14, length: 90, wide: 1.1 }; // px between labels, px a link may have before it pulls
const GROUPS = { gap: 40, length: 240 };

/**
 * `nodes`: [{ id, topic, width, height, hub }], sizes include the label. The `hub` stands for
 * the topic itself. `links`: [[id, id]]. `before`: Map id → { x, y, topic } from the last time,
 * so that the map stays familiar and only makes room for what is new.
 * Returns the same kind of Map, with the centres of the nodes.
 */
export function place(nodes, links, before = new Map(), wide = 1.4) {
  const topicOf = new Map(nodes.map((node) => [node.id, node.topic]));
  const groups = [];
  for (const topic of new Set(topicOf.values())) {
    groups.push(group(topic, nodes.filter((node) => node.topic === topic), links, before, groups.length));
  }

  const bridges = links.map((link) => link.map((id) => topicOf.get(id))).filter(([a, b]) => a !== b);
  if (before.size) settle(groups, bridges, { ...GROUPS, wide, heat: 0.4 });
  else arrange(groups, bridges, { ...GROUPS, wide });

  const placed = new Map();
  for (const { x, y, topic, spots } of groups) {
    for (const spot of spots) placed.set(spot.id, { x: Math.round(x + spot.x), y: Math.round(y + spot.y), topic });
  }
  return placed;
}

function group(topic, nodes, links, before, order) {
  const members = [...nodes].sort((a, b) => Boolean(b.hub) - Boolean(a.hub)); // the hub takes the middle
  const old = members.map((node) => before.get(node.id)).map((spot) => (spot?.topic === topic ? spot : null));
  const known = old.filter(Boolean);
  const home = known.length ? (members[0].hub && old[0]) || { x: mean(known, 'x'), y: mean(known, 'y') } : spiral(order, 230);

  const spots = members.map((node, i) => ({
    ...node,
    ...(old[i] ? { x: old[i].x - home.x, y: old[i].y - home.y } : spiral(i, 60)),
  }));
  if (!known.length) arrange(spots, links, NOTES);
  else if (known.length < members.length) settle(spots, links, { ...NOTES, heat: 0.3 });

  const box = boxOf(spots);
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
  const step = mean(boxes, 'width') * 0.8;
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
      move(a, dx * pull, dy * pull);
      move(b, -dx * pull, -dy * pull);
    }
    for (const box of boxes) move(box, -box.x * 0.03 * warm, -box.y * 0.03 * wide * warm);
    pushRound(boxes, gap);
  }
  for (let i = 0; i < 300 && pushApart(boxes, gap, wide); i++);
}

/** A hub stays where it is. */
function move(box, dx, dy) {
  if (box.hub) return;
  box.x += dx;
  box.y += dy;
}

/** Pushes boxes apart as if they were ellipses. Labels then stand around the hub, not in rows like a table. */
function pushRound(boxes, gap) {
  eachPair(boxes, gap, (a, b, reach) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const near = Math.hypot(dx / reach.x, dy / reach.y) || 0.01;
    if (near < 1) push(a, b, dx * (1 / near - 1), dy * (1 / near - 1));
  });
}

/** Pushes overlapping boxes apart along the shorter way out, rather sideways if the map is wide. */
function pushApart(boxes, gap, wide) {
  let moved = false;
  eachPair(boxes, gap, (a, b, reach) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const [overX, overY] = [reach.x - Math.abs(dx), reach.y - Math.abs(dy)];
    if (overX <= 0.5 || overY <= 0.5) return;
    moved = true;
    if (overX < overY * wide) push(a, b, dx < 0 ? -overX : overX, 0);
    else push(a, b, 0, dy < 0 ? -overY : overY);
  });
  return moved; // false once nothing overlaps any more
}

function eachPair(boxes, gap, visit) {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      visit(a, b, { x: (a.width + b.width) / 2 + gap, y: (a.height + b.height) / 2 + gap });
    }
  }
}

function push(a, b, dx, dy) {
  const share = a.hub || b.hub ? 1 : 0.5;
  move(a, -dx * share, -dy * share);
  move(b, dx * share, dy * share);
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
