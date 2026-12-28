// HTTP on top of the notebook, written against the standard Request and Response,
// so it runs the same under Node, in tests and in any other host.

import { Refused } from './library.js';

const PICTURES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']);
const READABLE = new Set(['image/png', 'image/jpeg', 'image/webp']); // what the model accepts
const PAPERS = new Set(['blank', 'lines', 'grid']);

const STUMBLE = () => 'Сервер споткнулся. Подробности в его консоли.';

/** `stumble(error)` is what the person sees when something breaks that nobody expected. */
export function createApp({ library, asset, stumble = STUMBLE }) {
  const routes = [
    ['GET', /^\/api\/library$/, getLibrary],
    ['POST', /^\/api\/pages$/, addPage],
    ['GET', /^\/api\/pages\/(p\d+)\/original$/, (request, id) => picture(library.openOriginal(id))],
    ['GET', /^\/api\/pages\/(p\d+)\/reading$/, (request, id) => picture(library.openReading(id))],
    ['POST', /^\/api\/pages\/(p\d+)\/retry$/, (request, id) => done(library.retry(id))],
    ['POST', /^\/api\/pages\/(p\d+)\/split$/, (request, id) => done(library.split(id))],
    ['POST', /^\/api\/pages\/(p\d+)\/join$/, async (request, id) => done(library.join(id, (await fields(request)).note))],
    ['POST', /^\/api\/notes\/(n\d+)\/label$/, async (request, id) => done(library.label(id, await fields(request)))],
    ['POST', /^\/api\/ask$/, async (request) => json(await library.ask((await fields(request)).question))],
  ];

  return async function handle(request) {
    const url = new URL(request.url);
    try {
      if (!url.pathname.startsWith('/api/')) {
        return request.method === 'GET' ? await asset(url.pathname) : json({ error: 'Не туда.' }, 405);
      }
      if (request.method !== 'GET' && !sameSite(request, url)) return json({ error: 'Чужой сайт.' }, 403);
      for (const [method, pattern, run] of routes) {
        const match = request.method === method && pattern.exec(url.pathname);
        if (match) return await run(request, match[1]);
      }
      return json({ error: 'Такого адреса нет.' }, 404);
    } catch (error) {
      if (error instanceof Refused) return json({ error: error.message }, error.status);
      if (error.forPerson) {
        console.error(error.message);
        return json({ error: error.forPerson }, 502);
      }
      console.error(error);
      return json({ error: stumble(error) }, 500);
    }
  };

  function getLibrary(request) {
    const have = new URL(request.url).searchParams.get('have');
    return have === library.version ? new Response(null, { status: 204 }) : json(library.snapshot());
  }

  async function addPage(request) {
    const form = await request.formData().catch(() => {
      throw new Refused('Непонятный запрос.');
    });
    const paper = form.get('paper');
    const id = await library.addPage({
      from: form.get('from') === 'phone' ? 'phone' : 'sheet',
      paper: PAPERS.has(paper) ? paper : 'blank',
      typed: String(form.get('typed') ?? '').replaceAll('\r\n', '\n'), // forms send every line break as \r\n
      original: await file(form.get('original'), PICTURES),
      reading: await file(form.get('reading'), READABLE),
    });
    return json({ id }, 201);
  }

  async function done(work) {
    await work;
    return json(library.snapshot());
  }
}

async function fields(request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') throw new Refused('Непонятный запрос.');
  return body;
}

async function file(value, allowed) {
  if (!value || typeof value === 'string' || !value.size) return null;
  const type = value.type.split(';')[0].toLowerCase();
  if (!allowed.has(type)) throw new Refused('Такой файл не подходит, нужно фото или картинка.', 415);
  return { type, bytes: new Uint8Array(await value.arrayBuffer()) };
}

async function picture(opening) {
  const { type, bytes } = await opening;
  return new Response(bytes, {
    headers: {
      'content-type': type === 'text/plain' ? 'text/plain; charset=utf-8' : type,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** Keeps other websites open in the same browser from posting here. */
function sameSite(request, url) {
  const site = request.headers.get('sec-fetch-site'); // over https browsers say it themselves, also behind a proxy
  if (site) return site === 'same-origin';
  const origin = request.headers.get('origin');
  if (!origin) return true;
  return URL.canParse(origin) && new URL(origin).host === (request.headers.get('host') ?? url.host);
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
