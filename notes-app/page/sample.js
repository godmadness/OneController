// Stands where the server has Anthropic's SDK: the same requests from server/ai/claude.js go to
// Claude through the claude.ai account of whoever has the page open. There is no key anywhere.

import { withParts } from './closer.js';

const MOST_PICTURES = 4; // in one request
const REST = 60_000; // ms without requests once the limit is used up

// Refused for good, by the person or by the place the page is shown in.
const NO = new Set(['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed', 'images_unavailable']);
const TROUBLE = {
  rate_limited: 'Лимит Claude на сейчас кончился. Попробуй позже.',
  session_expired: 'Войди в Claude заново и обнови страницу.',
  image_rejected: 'Эту картинку Claude не принял.',
  refused: 'Claude отказался это читать. Разбери сам.',
  invalid_json: 'Claude ответил непонятно. Попробуй ещё раз.',
};

export default class SampleClient {
  static CredentialsError = class extends Error {};
  static APIConnectionError = class extends Error {};

  #sample;
  #restUntil = 0;
  saidNo = false; // to the last request

  constructor(sample) {
    this.#sample = sample;
  }

  messages = {
    create: async ({ model, system, messages: [{ content }], output_config: { effort, format } }) => {
      const pictures = content.filter(({ type }) => type === 'image').map(({ source }) => blobOf(source));
      const { images, said } = pictures.length === 1 ? await withParts(pictures[0]) : { images: pictures.slice(0, MOST_PICTURES) };
      const texts = content.filter(({ type }) => type === 'text').map(({ text }) => text);
      const form = format && `Reply with only a JSON object that fits this JSON Schema:\n${JSON.stringify(format.schema)}`;
      const prompt = [system, said, ...texts, form].filter(Boolean).join('\n\n');
      try {
        if (Date.now() < this.#restUntil) throw { code: 'rate_limited', message: 'not asked again yet' };
        // Without the cache, because «Посмотреть ещё раз» has to look again.
        const options = { model, effort, cache: false, ...(images.length && { images }) };
        if (format) return answered(JSON.stringify(shaped(format.schema, await this.#sample.json(prompt, options))));
        const { text, truncated } = await this.#sample(prompt, options);
        return answered(text, truncated);
      } catch ({ code, message }) {
        if (code === 'rate_limited' && Date.now() >= this.#restUntil) this.#restUntil = Date.now() + REST;
        this.saidNo = NO.has(code);
        throw Object.assign(new Error(`${code}: ${message}`), { forPerson: TROUBLE[code] ?? 'Claude не ответил. Попробуй ещё раз.' });
      }
    },
  };
}

function answered(text, cut = false) {
  return { stop_reason: cut ? 'max_tokens' : 'end_turn', content: [{ type: 'text', text }] };
}

/** The API holds Claude to the schema. Here nothing does, so what comes back is put into its shape. */
function shaped(schema, value) {
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([name, inner]) => [name, shaped(inner, value?.[name])]));
  if (schema.type === 'array') return (Array.isArray(value) ? value : []).map((item) => shaped(schema.items, item));
  return schema.type === 'boolean' ? value === true : String(value ?? '');
}

function blobOf({ media_type: type, data }) {
  return new Blob([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], { type });
}
