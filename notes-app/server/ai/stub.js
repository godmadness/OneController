// Stands in for the model when there is no key, so the whole app works without one.
// It sorts typed text by word overlap. It can't read handwriting and says so.

import { rank, stems } from '../text.js';

const SUBJECTS = {
  Физика:
    'ньютон сила ускорение скорость масса энергия импульс заряд напряжение волна частота магнит трение инерция гравитация ток force velocity acceleration newton energy momentum gravity friction',
  Математика:
    'уравнение функция производная интеграл теорема треугольник вектор матрица логарифм дробь корень предел доказательство equation derivative integral theorem triangle matrix logarithm proof',
  История:
    'война революция империя король битва договор век реформа восстание республика царь war empire revolution treaty king century battle republic',
  Биология:
    'клетка днк белок ген фотосинтез митохондрия организм эволюция фермент хлорофилл cell dna protein gene photosynthesis evolution enzyme chlorophyll',
  Химия:
    'реакция кислота щелочь молекула атом раствор валентность окисление reaction acid molecule atom oxidation solution',
  Литература:
    'роман поэма герой автор глава стих сюжет повесть novel poem character author chapter plot',
  Информатика:
    'алгоритм массив цикл код программа рекурсия сортировка граф вершина algorithm array loop code recursion sorting',
  Еда: 'рецепт мука яйцо сахар масло духовка варить жарить тесто соль recipe flour egg sugar butter oven bake dough',
  Дела: 'купить позвонить записаться забрать оплатить отправить buy call pay pick send',
};

const SUBJECT_STEMS = Object.entries(SUBJECTS).map(([name, words]) => [name, new Set(stems(words))]);

export function createStub() {
  return { name: 'stub', read, ask, relate };
}

async function read({ typed, topics, examples, known, parts }) {
  const text = typed.trim();
  if (!text) return { notes: Array.from({ length: parts ?? 1 }, unreadable) };

  const pieces = divide(text, parts, (piece) => guessTopic(piece, { topics, examples, known }));
  return {
    notes: pieces.map((piece) => {
      const guess = guessTopic(piece, { topics, examples, known });
      return {
        text: piece,
        title: titleFrom(piece),
        topic: guess.topic,
        related: relate({ text: piece }, known),
        sure: guess.sure,
        doubt: guess.sure ? '' : guess.topic ? `Похоже на тему «${guess.topic}», но слов мало.` : 'Не понял, к какой теме это отнести.',
      };
    }),
  };
}

function unreadable() {
  return {
    text: '',
    title: '',
    topic: '',
    related: [],
    sure: false,
    doubt: 'Заглушка не читает почерк и фото. Подпиши сам или подключи ключ Claude.',
  };
}

function relate(note, known) {
  return rank(`${note.title ?? ''} ${note.text}`, known.map((other) => ({ ...other, text: `${other.title} ${other.text}` })))
    .filter((match) => match.alike >= 0.17)
    .sort((a, b) => b.alike - a.alike)
    .slice(0, 3)
    .map((match) => match.document.id);
}

/** What the person has sorted by hand counts most, then sorted notes, then the word list. */
function guessTopic(text, { topics, examples, known }) {
  const scores = new Map();
  const vote = (topic, score) => scores.set(topic, Math.max(scores.get(topic) ?? 0, score));

  const found = new Set(stems(text));
  for (const [subject, words] of SUBJECT_STEMS) {
    const hits = [...found].filter((stem) => words.has(stem)).length;
    if (hits) vote(sameName(topics, subject) ?? subject, Math.min(0.9, 0.15 + hits * 0.2));
  }
  for (const { document, alike } of rank(text, known.filter((note) => note.topic && note.sure))) {
    if (alike >= 0.1) vote(document.topic, Math.min(0.9, alike * 1.6));
  }
  for (const { document, alike } of rank(text, examples.filter((example) => example.text && example.topic))) {
    if (alike >= 0.15) vote(document.topic, 0.5 + alike);
  }

  const [best, second] = [...scores].sort((a, b) => b[1] - a[1]);
  if (!best) return { topic: '', sure: false };
  return { topic: best[0], sure: best[1] >= 0.5 && best[1] - (second?.[1] ?? 0) >= 0.1 };
}

function sameName(topics, name) {
  return topics.find((topic) => topic.toLowerCase() === name.toLowerCase());
}

/** One page is one note, unless its paragraphs clearly fall into two topics. */
function divide(text, parts, guess) {
  if (parts === 1) return [text];
  const blocks = text.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);

  const groups = [];
  for (const block of blocks) {
    const { topic, sure } = guess(block);
    const last = groups.at(-1);
    if (last && (!sure || !last.topic || last.topic === topic)) {
      last.blocks.push(block);
      last.topic ||= sure ? topic : '';
    } else {
      groups.push({ topic: sure ? topic : '', blocks: [block] });
    }
  }
  if (groups.length === 2) return groups.map((group) => group.blocks.join('\n\n'));
  if (parts !== 2) return [text];

  const units = blocks.length > 1 ? blocks : text.split('\n').filter((line) => line.trim());
  if (units.length < 2) return [text];
  const half = Math.ceil(units.length / 2);
  const glue = blocks.length > 1 ? '\n\n' : '\n';
  return [units.slice(0, half).join(glue), units.slice(half).join(glue)];
}

function titleFrom(text) {
  const line = text.split('\n').find((candidate) => candidate.trim()).trim().replace(/[.:;,\s]+$/, '');
  if (line.length <= 44) return line;
  return `${line.slice(0, 44).replace(/\s+\S*$/, '').replace(/[.:;,\s]+$/, '')}…`;
}

async function ask({ question, notes }) {
  const matches = rank(question, notes.map((note) => ({ ...note, text: `${note.title}\n${note.text}` })))
    .filter((match) => match.covered >= 0.3)
    .slice(0, 3);
  if (!matches.length) return { parts: [{ text: 'В записях этого не нашлось.', notes: [] }], sources: [] };

  const sources = matches.map(({ document }) => {
    const note = notes.find((candidate) => candidate.id === document.id);
    return { note: note.id, quote: closestLine(question, note.text) };
  });
  return { parts: [{ text: 'Без ключа я не отвечаю, а ищу по словам. Ближе всего вот это:', notes: [] }], sources };
}

/** The line that shares most words with the question, or the one after it if that is the heading. */
function closestLine(question, text) {
  const lines = text.replace(/([.!?])\s+/g, '$1\n').split('\n').map((line) => line.trim()).filter(Boolean);
  const [best] = rank(question, lines.map((line, i) => ({ text: line, i })));
  return lines[best.document.i || 1] ?? lines[0];
}
