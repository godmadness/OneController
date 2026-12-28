// The two parts of the browser code that are plain arithmetic: the smoothing of ink and the map.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { place } from '../public/js/layout.js';
import { Trace } from '../public/js/trace.js';

describe('a pen stroke', () => {
  /** A slow curve as the hand draws it, and the same points rounded to whole pixels as older Safari reports them. */
  const hand = Array.from({ length: 160 }, (_, i) => ({ x: 100 + i * 0.6, y: 200 + 18 * Math.sin(i / 14) }));
  const draw = (points, slack) => {
    const trace = new Trace();
    for (const { x, y } of points) trace.add({ x, y, pressure: 0.4, slack });
    trace.finish();
    return trace.points;
  };
  /** The mean turn between neighbouring pieces, in degrees: a staircase turns a lot. */
  const wobble = (points) => {
    const turns = points.slice(1, -1).map((point, i) => {
      const before = Math.atan2(point.y - points[i].y, point.x - points[i].x);
      const after = Math.atan2(points[i + 2].y - point.y, points[i + 2].x - point.x);
      return Math.abs(Math.atan2(Math.sin(after - before), Math.cos(after - before)));
    });
    return (turns.reduce((sum, turn) => sum + turn, 0) / turns.length) * (180 / Math.PI);
  };
  const whole = hand.map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }));

  test('loses the staircase of whole pixels', () => {
    const [stairs, line] = [wobble(whole.filter((point, i) => !i || point.x !== whole[i - 1].x || point.y !== whole[i - 1].y)), wobble(draw(whole, 0.5))];
    assert.ok(line < stairs / 2, `${line.toFixed(1)}° against ${stairs.toFixed(1)}°`);
  });

  test('never leaves the pixel the pen was seen in', () => {
    for (const { x, y } of draw(whole, 0.5)) {
      assert.ok(whole.some((point) => Math.abs(point.x - x) <= 0.501 && Math.abs(point.y - y) <= 0.501));
    }
  });

  test('is kept as it is when the browser reports exact positions', () => {
    const drawn = draw(hand, 0);
    assert.equal(drawn.length, hand.length);
    drawn.forEach(({ x, y }, i) => assert.ok(Math.hypot(x - hand[i].x, y - hand[i].y) < 1e-9));
  });

  test('may be a single dot', () => {
    assert.equal(draw([{ x: 5, y: 5 }], 0.5).length, 1);
  });
});

describe('the map', () => {
  function notebook(count, topics) {
    const nodes = Array.from({ length: topics }, (_, t) => ({ id: `hub-${t}`, topic: `t${t}`, hub: true, width: 110, height: 36 }));
    const links = [];
    for (let i = 0; i < count; i++) {
      nodes.push({ id: `n${i}`, topic: `t${(i * i + i) % topics}`, width: 80 + ((i * 37) % 90), height: 36 + (i % 3 ? 16 : 0) });
      if (i > topics && i % 2 === 0) links.push([`n${i}`, `n${i - topics}`]);
    }
    return { nodes, links };
  }
  function overlaps(nodes, spots) {
    let count = 0;
    nodes.forEach((a, i) => {
      for (const b of nodes.slice(i + 1)) {
        const [p, q] = [spots.get(a.id), spots.get(b.id)];
        if (Math.abs(p.x - q.x) < (a.width + b.width) / 2 && Math.abs(p.y - q.y) < (a.height + b.height) / 2) count++;
      }
    });
    return count;
  }

  for (const [count, topics] of [[1, 1], [6, 3], [40, 7], [150, 9]]) {
    test(`${count} notes: no two labels overlap`, () => {
      const { nodes, links } = notebook(count, topics);
      assert.equal(overlaps(nodes, place(nodes, links)), 0);
    });
  }

  test('is the same every time', () => {
    const { nodes, links } = notebook(25, 5);
    assert.deepEqual(place(nodes, links), place(nodes, links));
  });

  test('stays familiar when a note is added', () => {
    const { nodes, links } = notebook(30, 5);
    const before = place(nodes, links);
    const more = [...nodes, { id: 'new', topic: 't0', width: 120, height: 52 }];
    const now = place(more, links, before);
    const shifts = nodes.map(({ id }) => Math.hypot(now.get(id).x - before.get(id).x, now.get(id).y - before.get(id).y)).sort((a, b) => a - b);
    assert.equal(overlaps(more, now), 0);
    assert.ok(shifts[Math.floor(shifts.length / 2)] < 60, `half of the notes moved by ${shifts[Math.floor(shifts.length / 2)].toFixed(0)} px or more`);
  });
});
