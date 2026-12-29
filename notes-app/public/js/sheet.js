// The sheet. It opens blank and ready: the Pencil writes, the keyboard types, «Готово» sends it off.

import { calm, h, hideToast, toast } from './dom.js';
import { Ink } from './ink.js';
import { PAPERS, paperCss } from './paper.js';
import { Pencil } from './pencil.js';
import { picture, spreadFor } from './picture.js';
import { addPage } from './server.js';

const MARGIN = 48; // left of typed text
const MEASURE = 760; // widest line of typed text
const SCROLL = 0.6; // of the screen, per press of an arrow

export class Sheet {
  #root;
  #desk = h('div', { class: 'desk' });
  #scroller = h('div', { class: 'scroller' });
  #paper = h('div', { class: 'paper' });
  #canvases = [h('canvas', { class: 'ink' }), h('canvas', { class: 'tip' })];
  #ink = new Ink(...this.#canvases);
  #tools;
  #saved;

  #page = { width: 0, height: 0, screen: 0 }; // page units; grows, never shrinks while in use
  #scale = 1;
  #ruling = localStorage.paper in PAPERS ? localStorage.paper : 'blank';
  #text = { value: '', top: 0, width: 0 };
  #field = null; // the textarea, only while typing: with no field around, Scribble stays away
  #block = null; // the same text the rest of the time
  #tool = 'pen';
  #saving = false;
  #draftTimer;
  #found = []; // unfinished sheets that are only in the copy on claude.ai

  /** `tools` are the buttons in the bar, by name. `saved(pageId)` is called after «Готово». */
  constructor({ root, tools, saved }) {
    const desk = this.#desk;
    this.#root = root;
    this.#tools = tools;
    this.#saved = saved;
    this.#scroller.append(this.#paper);
    desk.append(this.#scroller, ...this.#canvases);
    root.append(desk);

    this.pencil = new Pencil(desk, {
      typing: () => Boolean(this.#field),
      start: (point) => this.#penDown(this.#toPage(point)),
      move: (points, guesses) => this.#penMove(points.map(this.#toPage), guesses.map(this.#toPage)),
      end: () => this.#penUp(),
      finger: () => toast('Пальцем лист не пишет, чтобы ладонь не оставляла следов. Возьми Pencil или нажми «Аа».'),
    });
    for (const event of ['contextmenu', 'selectstart']) {
      desk.addEventListener(event, (e) => this.#field || e.preventDefault());
    }

    tools.paper.onclick = () => this.#nextPaper();
    tools.type.onclick = () => (this.#field ? this.#stopTyping() : this.#startTyping());
    tools.eraser.onclick = () => this.#setTool(this.#tool === 'eraser' ? 'pen' : 'eraser');
    tools.undo.onclick = () => this.#undo();
    tools.up.onclick = () => this.#turn(-1);
    tools.down.onclick = () => this.#turn(1);
    tools.done.onclick = () => this.#done();

    this.#scroller.addEventListener('scroll', () => this.#look());
    document.addEventListener('keydown', (event) => this.#keyDown(event));
    addEventListener('pagehide', () => this.#keepDraft());
    document.addEventListener('visibilitychange', () => document.hidden && this.#keepDraft());
    addEventListener('drafts-found', ({ detail }) => {
      this.#found = detail;
      this.#offerDraft();
    });
    new ResizeObserver(() => this.fit()).observe(desk);

    this.#setPaper(this.#ruling);
    this.fit();
    this.#findDraft();
  }

  get isBlank() {
    return this.#ink.isEmpty && !this.#typed.trim();
  }

  get #typed() {
    return this.#field?.value ?? this.#text.value;
  }

  // ——— Geometry ———

  /** A blank sheet takes the size of the screen. One in use keeps its size and is shown whole in width. */
  fit() {
    const { clientWidth: width, clientHeight: height } = this.#desk;
    if (!width || !height) return; // another screen is open
    if (this.isBlank && !this.#field) this.#page = { width, height, screen: height };
    this.#page.width = Math.max(this.#page.width, width);
    this.#scale = width / this.#page.width;
    this.#ink.resize(width, height, devicePixelRatio || 1);
    if (this.#field) this.#growField();
    else this.#layOut();
  }

  #layOut() {
    const page = this.#page;
    page.height = Math.max(page.height, this.#desk.clientHeight / this.#scale, this.#textBottom);
    this.#scroller.style.setProperty('--length', `${page.height * this.#scale}px`);
    Object.assign(this.#paper.style, {
      width: `${page.width}px`,
      height: `${page.height}px`,
      transform: this.#scale === 1 ? 'none' : `scale(${this.#scale})`,
    });
    this.#look();
    this.#refreshTools();
  }

  #look() {
    this.#ink.look(this.#scale, this.#scroller.scrollTop / this.#scale);
  }

  #toPage = ({ x, y, pressure, slack }) => {
    const desk = this.#desk.getBoundingClientRect();
    return {
      x: (x - desk.left) / this.#scale,
      y: (y - desk.top + this.#scroller.scrollTop) / this.#scale,
      pressure,
      slack: slack / this.#scale,
    };
  };

  /** Longer than this and the picture would be too small for the model to read. */
  get #longest() {
    return Math.max(this.#page.screen, this.#page.width * 2);
  }

  #turn(direction) {
    const screen = this.#desk.clientHeight;
    const from = this.#scroller.scrollTop;
    const wanted = from + direction * screen * SCROLL;
    if (direction > 0) {
      this.#page.height = Math.max(this.#page.height, Math.min(this.#longest, (wanted + screen) / this.#scale));
      this.#layOut();
    }
    const to = Math.max(0, Math.min(wanted, this.#page.height * this.#scale - screen));
    if (Math.abs(to - from) < 1) {
      if (direction > 0) toast('Лист кончился. Нажми «Готово» и продолжай на новом.');
      return;
    }
    const start = performance.now();
    const step = (now) => {
      const t = calm.matches ? 1 : Math.min(1, Math.max(0, now - start) / 220);
      this.#scroller.scrollTop = from + (to - from) * (1 - (1 - t) ** 3);
      this.#look();
      if (t < 1) requestAnimationFrame(step);
      else this.#refreshTools();
    };
    requestAnimationFrame(step);
  }

  // ——— Pencil ———

  #penDown(point) {
    hideToast();
    this.#field?.blur(); // the Pencil always writes, even over the text field
    if (this.#tool === 'eraser') this.#ink.startErasing(point);
    else this.#ink.start(point);
  }

  #penMove(points, guesses) {
    if (this.#tool === 'eraser') this.#ink.eraseTo(points);
    else this.#ink.extend(points, guesses);
  }

  #penUp() {
    if (this.#tool === 'eraser') this.#ink.finishErasing();
    else this.#ink.finish();
    // Not earlier: Safari sends the rest of a touch to the element where it began.
    if (this.#field) this.#stopTyping();
    this.#edited();
  }

  #setTool(tool) {
    if (this.#field) this.#stopTyping();
    this.#tool = tool;
    this.#refreshTools();
  }

  #undo() {
    this.#ink.undo();
    this.#edited();
  }

  // ——— Keyboard ———

  #startTyping(first = '') {
    if (this.#field) return;
    const text = this.#text;
    const { step } = PAPERS[this.#ruling];
    if (!text.value) {
      text.top = Math.ceil((this.#ink.bottom + 1) / step) * step;
      text.width = Math.min(MEASURE, this.#page.width - 2 * MARGIN);
    }
    text.value += first;
    this.#field = h('textarea', { class: 'typed', 'aria-label': 'Текст листа', value: text.value });
    this.#field.addEventListener('input', () => {
      this.#growField();
      this.#edited();
    });
    this.#showText();
    this.#desk.classList.add('typing');
    this.#tool = 'pen';
    this.#growField();
    this.#field.focus();
    this.#field.setSelectionRange(text.value.length, text.value.length);
    this.#refreshTools();
  }

  #stopTyping() {
    this.#text.value = this.#field.value;
    this.#field.blur();
    this.#field = null;
    this.#desk.classList.remove('typing');
    this.#showText();
    this.#layOut();
  }

  /** Puts the text on the paper: as a field while typing, as plain text otherwise. */
  #showText() {
    const { value, top, width } = this.#text;
    this.#block?.remove();
    this.#block = this.#field ?? (value.trim() ? h('div', { class: 'typed' }, value) : null);
    if (!this.#block) return;
    Object.assign(this.#block.style, { left: `${MARGIN}px`, top: `${top}px`, width: `${width}px` });
    this.#paper.append(this.#block);
  }

  #growField() {
    const field = this.#field;
    field.style.height = '0';
    const needed = field.scrollHeight;
    field.style.height = `${Math.max(needed, this.#page.height - this.#text.top)}px`;
    this.#layOut();
    if (field.selectionEnd < field.value.length) return;
    // Keep the line being typed above the edge of the screen, or of the on-screen keyboard.
    const end = (this.#text.top + needed) * this.#scale;
    this.#scroller.scrollTop = Math.max(this.#scroller.scrollTop, end - this.#desk.clientHeight);
  }

  get #textBottom() {
    return this.#block ? this.#text.top + this.#block.scrollHeight : 0;
  }

  /** A hardware keyboard needs no button: just start typing. */
  #keyDown(event) {
    if (!this.#desk.clientWidth || this.#saving) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key === 'Enter') {
      event.preventDefault();
      this.#done();
    } else if (this.#field) {
      if (event.key === 'Escape') this.#stopTyping();
    } else if (command && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      this.#undo();
    } else if (event.key.length === 1 && !command && !event.altKey) {
      if (event.key === ' ' && event.target.closest('a, button')) return; // presses the button
      event.preventDefault();
      this.#startTyping(event.key);
      this.#edited();
    }
  }

  // ——— Bar ———

  #nextPaper() {
    const papers = Object.keys(PAPERS);
    this.#setPaper(papers[(papers.indexOf(this.#ruling) + 1) % papers.length]);
  }

  #setPaper(paper) {
    this.#ruling = paper;
    localStorage.paper = paper;
    this.#tools.paper.querySelector('use').setAttribute('href', `#i-${paper}`);
    this.#tools.paper.setAttribute('aria-label', `Фон: ${PAPERS[paper].name}`);
    this.#paper.style.background = paperCss(paper);
    this.#paper.dataset.paper = paper;
    this.#paper.style.setProperty('--step', `${PAPERS[paper].step}px`);
    if (this.#field) this.#growField();
    this.#refreshTools();
  }

  #refreshTools() {
    const { up, down, undo, eraser, type, done } = this.#tools;
    const untouched = this.isBlank && !this.#ink.canUndo && this.#tool === 'pen';
    for (const tool of [undo, eraser, up, down]) tool.hidden = untouched;
    type.setAttribute('aria-pressed', Boolean(this.#field));
    eraser.setAttribute('aria-pressed', this.#tool === 'eraser');
    eraser.disabled = this.#ink.isEmpty && this.#tool !== 'eraser';
    undo.disabled = !this.#ink.canUndo;
    up.disabled = this.#scroller.scrollTop < 1;
    done.disabled = this.#saving || this.isBlank;
    done.textContent = this.#saving ? 'Сохраняю…' : 'Готово';
    this.#desk.classList.toggle('erasing', this.#tool === 'eraser');
    this.#root.classList.toggle('used', !this.isBlank || Boolean(this.#field));
  }

  // ——— «Готово» ———

  async #done() {
    if (this.#saving) return;
    if (this.#field) this.#stopTyping();
    if (this.isBlank) return;

    this.#saving = true;
    this.#desk.inert = true;
    this.#refreshTools();
    try {
      const id = await addPage({ from: 'sheet', paper: this.#ruling, typed: this.#text.value, ...(await this.#pictures()) });
      await this.#flyAway();
      this.#reset();
      this.#saved(id);
    } catch (error) {
      toast(`${error.message} Лист на месте, попробуй ещё раз.`);
    } finally {
      this.#saving = false;
      this.#desk.inert = false;
      this.#refreshTools();
    }
  }

  /** The original as it looks, and a tight white copy for the model. Typed sheets need neither. */
  async #pictures() {
    if (this.#ink.isEmpty) return {};
    const content = { page: this.#page, ink: this.#ink, text: this.#block };
    const bottom = Math.max(this.#ink.bottom, this.#textBottom);
    const whole = { left: 0, top: 0, right: this.#page.width, bottom: Math.max(this.#page.screen, bottom + 40) };
    return {
      original: await picture({ ...content, area: whole, paper: this.#ruling }),
      reading: await picture({ ...content, area: spreadFor(content), forModel: true }),
    };
  }

  async #flyAway() {
    if (calm.matches) return;
    const layers = [this.#scroller, ...this.#canvases];
    const away = [{}, { transform: 'translateY(-12%) scale(0.3)', opacity: 0 }];
    await Promise.all(layers.map((layer) => layer.animate(away, { duration: 260, easing: 'ease-in' }).finished));
  }

  #reset() {
    this.#text.value = '';
    this.#showText();
    this.#ink.clear();
    this.#tool = 'pen';
    this.#scroller.scrollTop = 0;
    this.fit();
    clearTimeout(this.#draftTimer);
    sessionStorage.removeItem('tab'); // the next one is another sheet
    keep('draft', null);
    this.#offerDraft();
  }

  // ——— Draft: Safari may drop a tab in the background, the sheet must not go with it ———

  #edited() {
    this.#refreshTools();
    clearTimeout(this.#draftTimer);
    this.#draftTimer = setTimeout(() => this.#keepDraft(), 1500); // not while the pen is moving
  }

  #keepDraft() {
    if (this.#saving) return;
    const text = { ...this.#text, value: this.#typed };
    const draft = { tab: tabId(), page: this.#page, paper: this.#ruling, text, ink: this.#ink.pack() };
    keep('draft', this.isBlank ? null : draft);
  }

  /** The same tab gets its sheet back. A new visit starts blank, with an offer to return to what was left. */
  #findDraft() {
    const draft = readJson('draft');
    if (draft?.tab === tabId()) {
      this.#open(draft);
      keep('unfinished', left(draft)); // another window may have counted it among those that were left
    } else if (draft && keep('unfinished', [...left(draft), draft])) {
      keep('draft', null);
    }
    this.#offerDraft();
  }

  /** The last one first, and when that is done with, the one before it. */
  #offerDraft() {
    this.#root.querySelector('.offer')?.remove();
    const draft = left().at(-1) ?? this.#found.at(-1);
    if (!draft) return;
    const drop = () => {
      keep('unfinished', left(draft));
      this.#found = this.#found.filter(({ tab }) => tab !== draft.tab);
      dispatchEvent(new CustomEvent('draft-gone', { detail: draft.tab }));
      this.#offerDraft();
    };
    const take = () => {
      sessionStorage.tab = draft.tab;
      this.#open(draft);
      this.#keepDraft();
      drop();
    };
    const offer = h(
      'div',
      { class: 'offer' },
      h('button', { onclick: take }, 'Вернуть незаконченный лист'),
      h('button', { onclick: drop, 'aria-label': 'Не нужно' }, '×'),
    );
    this.#root.append(offer);
  }

  #open({ page, paper, text, ink }) {
    this.#page = page;
    this.#text = text;
    this.#ink.unpack(ink);
    this.#showText();
    this.#setPaper(paper);
    this.fit();
    this.#edited();
  }
}

function tabId() {
  return (sessionStorage.tab ??= Math.random().toString(36).slice(2));
}

/** Takes one sheet, several or none. False when there is no room: the sheet itself is still on the screen then. */
function keep(key, sheets) {
  try {
    if (sheets && sheets.length !== 0) localStorage.setItem(key, JSON.stringify(sheets));
    else localStorage.removeItem(key);
  } catch {
    return false;
  }
  dispatchEvent(new Event('draft')); // page/draft.js keeps a copy
  return true;
}

/** The unfinished sheets of earlier visits, without `one`. The version before this kept a single one. */
function left(one) {
  return [].concat(readJson('unfinished') ?? []).filter(({ tab }) => tab !== one?.tab);
}

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
