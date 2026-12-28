// Small helpers for building the page.

/** h('button', { class: 'chip', onclick }, 'Text') */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'value') element.value = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  fill(element, ...children);
  return element;
}

/** Replaces what is inside. Empty values are left out, so `condition && h(…)` works. */
export function fill(element, ...children) {
  element.replaceChildren(...children.flat(Infinity).filter(Boolean));
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

let showing;

/** One short message at a time, under the bar: the bottom of the screen belongs to the palm. */
export function toast(text, { href, action, stay = 4500 } = {}) {
  hideToast();
  const link = href && h('a', { href, onclick: () => hideToast() }, action);
  const box = h('div', { class: 'toast' }, h('span', {}, text), link);
  document.querySelector('#toasts').append(box);
  showing = { box, timer: setTimeout(hideToast, stay) };
}

export function hideToast() {
  if (!showing) return;
  clearTimeout(showing.timer);
  showing.box.remove();
  showing = null;
}

export const calm = matchMedia('(prefers-reduced-motion: reduce)');
