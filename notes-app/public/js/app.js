// Screens and the way between them. The address says which one is open: #/ is the sheet,
// or on a phone the screen for throwing things in.

import { Ask } from './ask.js';
import { fill, h, hideToast, toast } from './dom.js';
import { Drop } from './drop.js';
import { Graph } from './graph.js';
import { NoteView } from './note.js';
import { Review } from './review.js';
import { library, onChange, refresh, titleOf, topicOf, unsure } from './server.js';
import { Sheet } from './sheet.js';

const $ = (selector) => document.querySelector(selector);

const phone = Math.min(screen.width, screen.height) < 600;
const home = phone ? 'drop' : 'sheet';
let opened = 0; // screens opened since the start, so «Назад» knows if there is a way back
let awaited = null; // the page just sent from the sheet

const tools = Object.fromEntries([...document.querySelectorAll('[data-tool]')].map((tool) => [tool.dataset.tool, tool]));
const map = h('div', { class: 'map-area' });
const panel = h('aside', { class: 'review', 'aria-label': 'Разобрать' });
const toReview = h('a', { class: 'to-review', href: '#/review' });
$('#graph').append(map, toReview, panel);

$(`#${home}`).hidden = false;
const drop = phone && new Drop($('#drop'));
const sheet = !phone && new Sheet({ root: $('#sheet'), tools, saved: announce });
const graph = new Graph(map);
const review = new Review(panel);
const ask = new Ask($('#ask'));
const note = new NoteView($('#note'), { back: () => (opened > 1 ? history.back() : (location.hash = '#/graph')) });

if (phone) $('#tab-sheet').textContent = $('#tab-sheet').dataset.name = 'Закинуть';

// ——— Which screen is open ———

function open() {
  const [name, id] = location.hash.replace(/^#\/?/, '').split('/');
  const screenName = { graph: 'graph', review: 'graph', ask: 'ask', note: 'note' }[name] ?? home;
  opened++;
  hideToast();
  for (const each of document.querySelectorAll('.screen')) each.hidden = each.id !== screenName;
  $('#tools').hidden = $('#done').hidden = screenName !== 'sheet';
  panel.hidden = name !== 'review';
  toReview.hidden = name === 'review' || !unsure().length;
  $('#graph').classList.toggle('reviewing', name === 'review');
  for (const tab of ['sheet', 'graph', 'ask']) {
    const current = tab === screenName || (tab === 'sheet' && screenName === home);
    if (current) $(`#tab-${tab}`).setAttribute('aria-current', 'page');
    else $(`#tab-${tab}`).removeAttribute('aria-current');
  }
  if (screenName === 'note') note.show(id);
  if (screenName === 'ask') ask.show();
}

addEventListener('hashchange', open);
open();

onChange(() => {
  graph.update();
  review.update();
  note.update();
  const count = unsure().length;
  toReview.hidden = !count || !panel.hidden;
  fill(toReview, 'Разобрать', h('span', { class: 'count' }, String(count)));
  tellWhereItWent();
});
refresh();

// ——— What became of the sheet ———

function announce(pageId) {
  awaited = pageId;
  toast('Лист на графе, читаю…');
  tellWhereItWent(); // it may have been read while it was flying away
}

function tellWhereItWent() {
  const page = library.pages.find((candidate) => candidate.id === awaited);
  if (!page || page.state === 'waiting') return;
  awaited = null;
  const notes = library.notes.filter((candidate) => candidate.page === page.id);
  if (notes.every((candidate) => candidate.sure)) {
    const places = notes.map((candidate) => `${topicOf(candidate).name}: ${titleOf(candidate)}`);
    toast(places.join(' · '), { href: `#/note/${notes[0].id}`, action: 'Открыть' });
  } else {
    toast(page.problem ?? 'Не уверен, куда это. Лежит в «Разобрать».', { href: '#/review', action: 'Разобрать' });
  }
}

// ——— The hand ———

if (sheet) {
  // A palm that lands on the bar while the pen is writing must not press anything.
  let palm = false;
  const bar = $('.bar');
  bar.addEventListener('pointerdown', (event) => (palm = event.pointerType === 'touch' && sheet.pencil.busy), true);
  bar.addEventListener(
    'click',
    (event) => {
      if (!palm) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

// Safari ignores touch-action for its own pinch: without this two fingers zoom the whole sheet.
document.addEventListener('gesturestart', (event) => $('#sheet').hidden || event.preventDefault());

// ——— The on-screen keyboard makes the app shorter instead of pushing it off the screen ———

const { visualViewport: view } = window;
view?.addEventListener('resize', () => {
  if (view.scale > 1.01) return; // zoomed in on an original
  document.documentElement.style.setProperty('--height', `${view.height}px`);
  scrollTo(0, 0);
});
