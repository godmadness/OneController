// Rough word matching: enough to compare notes without a model, in any alphabet.
// Endings are cut for Russian and English so that "закон", "законы" and "закона" meet.

const ENDINGS =
  /(иями|ями|ами|ого|его|ому|ему|ыми|ими|ах|ях|ов|ев|ей|ой|ий|ый|ам|ям|ом|ем|ую|юю|ая|яя|ое|ее|ые|ие|ия|ию|ии|а|я|о|е|ы|и|у|ю|ь|й|ing|ed|s)$/;

const COMMON = new Set(
  `и в во не на я с со как а то все она так его но да ты к у же вы за бы по ее мне было вот от
   о из ему для мы при это этот эта эти что чтобы или если есть где когда кто чем над под без
   который которая которые был была были быть их им нет до про мой моя мои какой какая какие
   потом сначала почему зачем тоже еще уже только очень сколько какое такое такой такая
   the a an of to in on for and or is are was were be it its this that these with as at by from
   not you we they what how why when where which who do does did about my your`.split(/\s+/),
);

export function stems(text) {
  const words = text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
  const result = [];
  for (const word of words) {
    if (word.length < 3 || COMMON.has(word)) continue;
    const root = word.endsWith('ss') ? word : word.replace(ENDINGS, '');
    result.push((root.length >= 3 ? root : word).slice(0, 7));
  }
  return result;
}

/**
 * Compares a text with documents, best match first. Rare words weigh more.
 * `alike` is symmetric (note against note), `covered` is the share of the text
 * found in the document (question against note).
 */
export function rank(text, documents) {
  const query = new Set(stems(text));
  const bags = documents.map((document) => new Set(stems(document.text)));

  const seenIn = new Map();
  for (const bag of bags) for (const stem of bag) seenIn.set(stem, (seenIn.get(stem) ?? 0) + 1);
  const weight = (stem) => Math.log(1 + documents.length / (seenIn.get(stem) ?? 1));
  const total = (bag) => [...bag].reduce((sum, stem) => sum + weight(stem), 0);

  const all = total(query);
  return documents
    .map((document, i) => {
      const shared = total([...query].filter((stem) => bags[i].has(stem)));
      return {
        document,
        alike: shared / Math.sqrt(all * total(bags[i])) || 0,
        covered: shared / all || 0,
      };
    })
    .sort((a, b) => b.covered - a.covered);
}
