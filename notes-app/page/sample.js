// Stands where the server has Anthropic's SDK: the same requests from server/ai/claude.js go to
// Claude through the claude.ai account of whoever has the page open. There is no key anywhere.

const MODEL = 'claude-haiku-5-5';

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
  saidNo = false; // to the last request

  constructor(sample) {
    this.#sample = sample;
  }

  messages = {
    create: async (request) => {
      const [{ content }] = request.messages;
      try {
        const blocks = await (request.output_config.format ? this.#read(request, content) : this.#answer(request, content));
        return { stop_reason: 'end_turn', content: blocks };
      } catch ({ code, message }) {
        this.saidNo = NO.has(code);
        throw Object.assign(new Error(`${code}: ${message}`), { forPerson: TROUBLE[code] ?? 'Claude не ответил. Попробуй ещё раз.' });
      }
    },
  };

  async #read({ system, output_config: { format, effort } }, content) {
    const picture = content.find((block) => block.type === 'image');
    const prompt = [system, content.at(-1).text, `Reply with only a JSON object that fits this JSON Schema:\n${JSON.stringify(format.schema)}`];
    const value = await this.#sample.json(prompt.join('\n\n'), {
      model: MODEL,
      effort,
      cache: false, // «прочитать ещё раз» has to read again
      ...(picture && { images: [blobOf(picture.source)] }),
    });
    return [{ type: 'text', text: JSON.stringify(checked(value)) }];
  }

  /** The API cites documents by itself. Here the answer comes as JSON with the same facts. */
  async #answer({ system, output_config: { effort } }, content) {
    const documents = content.filter((block) => block.type === 'document');
    const prompt = [
      system,
      ...documents.map(({ title, context, source }, i) => JSON.stringify({ document: i, title, context, text: source.data })),
      content.at(-1).text,
      'Reply with only a JSON array of the parts of your answer in order, each {"text": string, "cites": [{"document": number, "quote": string}]}. The texts are shown one after another, so keep the spaces between them. "quote" is copied word for word from the document. Leave "cites" empty if a part has no source.',
    ];
    const parts = await this.#sample.json(prompt.join('\n\n'), { model: MODEL, effort, cache: false });
    return (Array.isArray(parts) ? parts : []).map(({ text, cites }) => ({
      type: 'text',
      text: String(text ?? ''),
      citations: (Array.isArray(cites) ? cites : [])
        .filter(({ document }) => documents[document])
        .map(({ document, quote }) => ({ document_index: document, cited_text: String(quote ?? '') })),
    }));
  }
}

/** The API holds the model to the schema. Here nothing does, so the page looks for itself. */
function checked(value) {
  const notes = Array.isArray(value?.notes) ? value.notes : [];
  return {
    notes: notes.map((note) => ({
      text: String(note?.text ?? ''),
      title: String(note?.title ?? ''),
      topic: String(note?.topic ?? ''),
      related: Array.isArray(note?.related) ? note.related.map(String) : [],
      doubt: String(note?.doubt ?? ''),
      sure: note?.sure === true,
    })),
  };
}

function blobOf({ media_type: type, data }) {
  return new Blob([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], { type });
}
