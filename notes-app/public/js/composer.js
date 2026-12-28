// The field at the heart of «Вопрос» and of the phone's screen: grows with the text, one round
// button sends it.

import { h, icon } from './dom.js';

/** Returns { form, field, refresh }. `send(text)` may return a promise: until then the field is locked. */
export function composer({ placeholder, label, action, send, before }) {
  const field = h('textarea', { rows: 1, placeholder, 'aria-label': label, enterkeyhint: 'send' });
  const button = h('button', { class: 'send', 'aria-label': action }, icon('up'));
  const form = h('form', { class: 'composer' }, before, field, button);
  let busy = false;

  const refresh = () => {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
    button.disabled = busy || !field.value.trim();
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !field.value.trim()) return;
    busy = field.readOnly = true;
    refresh();
    try {
      await send(field.value);
    } finally {
      busy = field.readOnly = false;
      refresh();
    }
  });
  field.addEventListener('input', refresh);
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !matchMedia('(hover: hover)').matches) return;
    event.preventDefault();
    form.requestSubmit();
  });
  new ResizeObserver(refresh).observe(form); // lines break differently, or the screen has just opened
  return { form, field, refresh };
}
