// Writes on the sheet the way a hand does, with the palm lying on the screen, and looks at what
// is left. Pen and touches go through the browser's own input, not through made-up events:
//
//   npm run test:pencil
//
// Needs Playwright with Chromium: npm install --no-save playwright && npx playwright install chromium

import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3999;

const { chromium } = findPlaywright();
const data = await mkdtemp(path.join(tmpdir(), 'notes-pencil-'));
const app = spawn(process.execPath, ['server/index.js'], { cwd: HOME, env: { ...process.env, ANTHROPIC_API_KEY: '', PORT, DATA_DIR: data } });
await new Promise((resolve, reject) => {
  app.stdout.on('data', (text) => String(text).includes('localhost') && resolve());
  app.on('exit', () => reject(new Error(`The app did not start. Is port ${PORT} taken?`)));
});
const browser = await chromium.launch();

// ——— The words, and different hands that write them ———

const loops = (x, y, count) =>
  Array.from({ length: count * 18 }, (_, i) => [x + i * 2.4 - 9 * Math.sin(i * 0.35), y - 12 * Math.cos(i * 0.35), 0.25 + 0.3 * Math.abs(Math.sin(i * 0.2))]);
const WORDS = [loops(120, 160, 5), loops(420, 200, 4), [[300, 260, 0.4]], [[320, 300, 0.4], [380, 302, 0.4], [440, 300, 0.4]]];

const HANDS = {
  'the pen alone': ({ write }) => write(),
  'the palm rests first and shifts': async ({ write, touch }) => {
    let palm = [[620, 520, 60], [700, 560, 45], [760, 640, 30]];
    await touch('touchStart', palm);
    await write(async (i) => {
      if (i % 3) return;
      palm = palm.map(([x, y, radius]) => [x + Math.sin(i), y - 1, radius]);
      await touch('touchMove', palm);
    });
    await touch('touchEnd', []);
  },
  'the palm lands and lifts in the middle of a word': ({ write, touch }) =>
    write(async (i) => {
      if (i % 20 === 5) await touch('touchStart', [[600, 500, 60]]);
      if (i % 20 === 10) await touch('touchMove', [[500, 400, 60]]);
      if (i % 20 === 15) await touch('touchEnd', []);
    }),
  'the palm presses «Готово», «Граф» and the eraser while the pen is down': async ({ write, touch, page }) => {
    const buttons = await Promise.all(['#done', '#tab-graph', '[data-tool=eraser]'].map((name) => page.locator(name).evaluate(middle)));
    await write(async (i) => {
      const [x, y] = buttons[Math.floor(i / 20) % 3];
      if (i % 20 === 5) await touch('touchStart', [[x, y, 40]]);
      if (i % 20 === 7) await touch('touchEnd', []);
    });
  },
};

const NOT_A_PEN = {
  'the palm rests, slides and lifts': async ({ touch }) => {
    await touch('touchStart', [[600, 600, 60], [660, 640, 40]]);
    for (let i = 0; i < 20; i++) await touch('touchMove', [[600, 600 - i * 12, 60], [660 + i * 4, 640 - i * 8, 40]]);
    await touch('touchEnd', []);
  },
  'two fingers pinch': async ({ touch }) => {
    await touch('touchStart', [[500, 400, 20], [600, 400, 20]]);
    for (let i = 0; i < 15; i++) await touch('touchMove', [[500 - i * 9, 400, 20], [600 + i * 9, 400, 20]]);
    await touch('touchEnd', []);
  },
  'a finger draws': async ({ touch, page }) => {
    await touch('touchStart', [[500, 600, 20]]);
    for (let i = 0; i < 15; i++) await touch('touchMove', [[500, 600 - i * 12, 20]]);
    await touch('touchEnd', []);
    assert.match(await page.locator('#toasts').innerText(), /Пальцем лист не пишет/);
  },
};

let failed = 0;
const check = async (name, run) => {
  try {
    console.log(`✓ ${name}${(await run()) ?? ''}`);
  } catch (error) {
    failed++;
    console.log(`✗ ${name}\n  ${error.message}`);
  }
};

try {
  const alone = await sheetAfter(HANDS['the pen alone']);
  assert.equal(alone.strokes.length, WORDS.length);
  await Promise.all([
    ...Object.entries(HANDS).map(([name, hand]) =>
      check(name, async () => {
        const sheet = await sheetAfter(hand);
        assert.deepEqual(sheet.strokes, alone.strokes, 'the strokes differ from those of the pen alone');
        assert.equal(sheet.ink, alone.ink, 'the picture differs from that of the pen alone');
        assert.deepEqual([sheet.address, sheet.moved], ['', 0]);
        return `: ${sheet.strokes.length} strokes, the same picture`;
      }),
    ),
    ...Object.entries(NOT_A_PEN).map(([name, hand]) =>
      check(name, async () => {
        const [sheet, blank] = await Promise.all([sheetAfter(hand), sheetAfter(() => {})]);
        assert.deepEqual([sheet.strokes.length, sheet.moved], [0, 0]);
        assert.equal(sheet.ink, blank.ink, 'something is left on the sheet');
        return ': nothing on the sheet, nothing moved';
      }),
    ),
    check('an iPad over plain http, where the pen also comes as a touch', async () => {
      const { strokes } = await sheetAfter(likeSafari, () => delete PointerEvent.prototype.getCoalescedEvents);
      assert.deepEqual(strokes.map((stroke) => stroke.length / 3), [41, 41]);
      return ': every point once';
    }),
  ]);
} finally {
  await browser.close();
  app.removeAllListeners('exit');
  app.kill();
  await rm(data, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;

// ——— Tools ———

async function sheetAfter(hand, prepare) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await context.newPage();
  if (prepare) await page.addInitScript(prepare);
  await page.goto(`http://localhost:${PORT}`);
  await page.locator('.desk canvas').first().waitFor();
  const input = await context.newCDPSession(page);
  const pen = (type, [x, y, force = 0]) =>
    input.send('Input.dispatchMouseEvent', { type, x, y, force, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
  const touch = (type, points) =>
    input.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, radius], id) => ({ x, y, id, radiusX: radius, radiusY: radius, force: 0.6 })) });
  const write = async (meanwhile) => {
    let count = 0;
    for (const word of WORDS) {
      await pen('mousePressed', word[0]);
      for (const point of word.slice(1)) {
        await pen('mouseMoved', point);
        await meanwhile?.(++count);
      }
      await pen('mouseReleased', word.at(-1));
    }
  };
  await hand({ page, touch, write });
  await page.waitForTimeout(150);
  const sheet = await page.evaluate(() => {
    dispatchEvent(new Event('pagehide')); // the draft is saved now
    return {
      strokes: JSON.parse(localStorage.draft ?? '{"ink":[]}').ink,
      ink: [...document.querySelectorAll('.desk canvas')].map((canvas) => canvas.toDataURL()).join(),
      address: location.hash,
      moved: scrollX + scrollY + document.querySelector('.scroller').scrollTop + visualViewport.offsetTop + visualViewport.scale - 1,
    };
  });
  await context.close();
  return sheet;
}

/**
 * What Safari sends without https: whole pixels, no positions in between the frames, and beside
 * the pointer events touches, which come more often.
 */
async function likeSafari({ page }) {
  await page.evaluate(async () => {
    const desk = document.querySelector('.desk');
    const pointer = (type, x, y, pressure) =>
      desk.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', isPrimary: true, clientX: x, clientY: y, pressure }));
    const touch = (type, x, y, force) => {
      const pen = new Touch({ identifier: 7, target: desk, clientX: x, clientY: y, force });
      Object.defineProperty(pen, 'touchType', { value: 'stylus' });
      desk.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, changedTouches: [pen], touches: [pen] }));
    };
    for (const y of [200, 300]) {
      pointer('pointerdown', 200, y, 0.4);
      touch('touchstart', 200, y, 0.4);
      for (let i = 1; i <= 40; i++) {
        if (i % 2) pointer('pointermove', 200 + i * 3, y + 1, 0.4);
        touch('touchmove', 200 + i * 3, y + (i % 2), 0.4);
      }
      pointer('pointerup', 320, y, 0);
      touch('touchend', 320, y, 0);
    }
  });
}

function middle(element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return [left + width / 2, top + height / 2];
}

/** In this project, or among the global packages. */
function findPlaywright() {
  for (const place of [() => import.meta.url, () => `${execSync('npm root -g', { encoding: 'utf8' }).trim()}/`]) {
    try {
      return createRequire(place())('playwright');
    } catch {
      // Look in the next place.
    }
  }
  console.error('Playwright is missing: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
