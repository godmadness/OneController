// Title and topic of a note, to confirm or to correct. What is set here by hand is remembered
// on the server and shown to the reader as an example next time.

import { h, toast } from './dom.js';
import { change, library, noteById, topicOf } from './server.js';

let forms = 0;

export function labelForm(noteId, { saved } = {}) {
  const note = noteById(noteId);
  const was = { title: note.title, topic: topicOf(note)?.name ?? '' };
  const group = `topic-${++forms}`;

  const title = h('input', { class: 'field', value: was.title, placeholder: 'Заголовок', 'aria-label': 'Заголовок', maxlength: 90, enterkeyhint: 'done' });
  const fresh = h('input', { class: 'field', placeholder: 'Название новой темы', 'aria-label': 'Название новой темы', maxlength: 40, enterkeyhint: 'done' });
  const save = h('button', { class: 'primary' });

  const names = library.topics.map((topic) => topic.name);
  const choices = names.map((name) => {
    const { colour } = library.topics.find((topic) => topic.name === name);
    return choice(name, h('i', { class: 'dot', style: `--topic: var(--topic-${colour})` }), name);
  });
  const other = choice('', '＋ Новая');
  const form = h(
    'form',
    { class: 'label-form', onsubmit: submit, oninput: refresh },
    title,
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Тема' }, choices, other),
    fresh,
    save,
  );
  if (!names.length) other.querySelector('input').checked = true;
  refresh();
  return form;

  function choice(value, ...content) {
    const input = h('input', { type: 'radio', name: group, value, checked: value !== '' && value === was.topic });
    return h('label', { class: 'chip' }, input, content);
  }

  function chosen() {
    const picked = form.querySelector('input[type=radio]:checked');
    if (!picked) return '';
    return other.contains(picked) ? fresh.value.trim() : picked.value;
  }

  function refresh(event) {
    const isNew = other.querySelector('input').checked;
    fresh.hidden = !isNew;
    if (isNew && event?.target.type === 'radio') fresh.focus();
    const same = title.value.trim() === was.title && chosen() === was.topic;
    save.textContent = same && was.topic ? 'Всё верно' : 'Запомнить';
    save.disabled = !chosen();
  }

  async function submit(event) {
    event.preventDefault();
    const label = { title: title.value, topic: chosen() };
    save.disabled = true;
    try {
      await change(`/api/notes/${noteId}/label`, label);
      toast(`Запомнил: «${label.topic}». Похожее пойдёт туда же.`);
      saved?.();
    } catch (error) {
      toast(error.message);
      save.disabled = false;
    }
  }
}
