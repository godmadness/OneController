// Input for the sheet. Only the Pencil draws (and a mouse, on a desktop). Fingers and the
// palm are swallowed here: they leave no ink, don't scroll and don't end a stroke.

// Every position between two frames. Safari has this from 18.2 and only over https.
// Without it the stylus is followed through touchmove, which Safari fires more often
// than pointermove.
const COALESCED = 'getCoalescedEvents' in PointerEvent.prototype;

const PALM_LINGERS = 300; // ms after the pen lifts while a touch is still taken for the palm

export class Pencil {
  #surface;
  #on;
  #stroke = null; // { pointer, touch }
  #lifted = -Infinity;
  #finger = null;

  /**
   * `on.start(sample)`, `on.move(samples, guesses)`, `on.end()` follow the pen.
   * `on.finger()` reports a finger that clearly tries to draw.
   * `on.typing()` is true while fingers and the mouse belong to the text field.
   */
  constructor(surface, on) {
    this.#surface = surface;
    this.#on = on;

    surface.addEventListener('pointerdown', (event) => this.#down(event));
    surface.addEventListener('pointermove', (event) => this.#move(event));
    surface.addEventListener('pointerup', (event) => this.#up(event));
    surface.addEventListener('pointercancel', (event) => this.#up(event));

    // Must be able to call preventDefault: this is also what keeps Scribble from
    // taking the first strokes for itself.
    const active = { passive: false };
    surface.addEventListener('touchstart', (event) => this.#touchStart(event), active);
    surface.addEventListener('touchmove', (event) => this.#touchMove(event), active);
    surface.addEventListener('touchend', (event) => this.#touchEnd(event), active);
    surface.addEventListener('touchcancel', (event) => this.#touchEnd(event), active);
  }

  /** True while the hand is most likely resting on the screen. */
  get busy() {
    return Boolean(this.#stroke) || performance.now() - this.#lifted < PALM_LINGERS;
  }

  // ——— Pointer events ———

  #down(event) {
    if (event.pointerType === 'touch') return this.#fingerDown(event);
    if (event.pointerType === 'mouse' && (event.button !== 0 || this.#on.typing())) return;
    event.preventDefault();
    if (this.#stroke && this.#stroke.pointer === undefined) {
      this.#stroke.pointer = event.pointerId; // this stroke was started by its touchstart
      return;
    }
    this.#begin({ pointer: event.pointerId }, event, event.pressure);
    try {
      this.#surface.setPointerCapture(event.pointerId);
    } catch {
      // The pen may already be up again. The stroke is a dot then.
    }
  }

  #move(event) {
    if (event.pointerType === 'touch') return this.#fingerMove(event);
    if (event.pointerId !== this.#stroke?.pointer) return;
    if (!COALESCED && this.#stroke.touch !== undefined) return; // touchmove follows this one
    const events = event.getCoalescedEvents?.() ?? [];
    this.#on.move(
      (events.length ? events : [event]).map((each) => sample(each, each.pressure)),
      (event.getPredictedEvents?.() ?? []).map((each) => sample(each, each.pressure)),
    );
  }

  #up(event) {
    if (event.pointerType === 'touch') this.#finger = null;
    else if (event.pointerId === this.#stroke?.pointer) this.#finish();
  }

  // ——— Touch events ———

  #touchStart(event) {
    const pen = stylusIn(event.changedTouches);
    if (pen || !this.#on.typing()) event.preventDefault();
    if (!pen) return;
    if (this.#stroke) this.#stroke.touch = pen.identifier;
    else this.#begin({ touch: pen.identifier }, pen, pen.force); // Safari dropped the pointerdown
  }

  #touchMove(event) {
    const pen = stylusIn(event.changedTouches);
    if (pen || !this.#on.typing()) event.preventDefault();
    if (!pen || pen.identifier !== this.#stroke?.touch) return;
    if (COALESCED && this.#stroke.pointer !== undefined) return;
    this.#on.move([sample(pen, pen.force)], []);
  }

  #touchEnd(event) {
    const pen = stylusIn(event.changedTouches);
    if (pen && pen.identifier === this.#stroke?.touch) this.#finish(); // no pointerup came
  }

  // ——— The stroke ———

  #begin(stroke, point, pressure) {
    if (this.#stroke) this.#finish();
    this.#stroke = stroke;
    this.#finger = null;
    this.#on.start(sample(point, pressure));
  }

  #finish() {
    this.#stroke = null;
    this.#lifted = performance.now();
    this.#on.end();
  }

  // ——— A finger that tries to draw gets an explanation, a resting palm doesn't ———

  #fingerDown(event) {
    const alone = event.isPrimary && !this.busy && !this.#on.typing();
    this.#finger = alone ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }

  #fingerMove(event) {
    const finger = this.#finger;
    if (finger?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - finger.x, event.clientY - finger.y) < 60) return;
    this.#finger = null;
    this.#on.finger();
  }
}

function sample({ clientX, clientY }, pressure) {
  const whole = Number.isInteger(clientX) && Number.isInteger(clientY);
  return { x: clientX, y: clientY, pressure: pressure || 0.15, slack: whole ? 0.5 : 0 };
}

function stylusIn(touches) {
  return [...touches].find((touch) => touch.touchType === 'stylus');
}
