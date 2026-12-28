// Files on disk. Originals are write-once: the file is created with the exclusive
// flag and made read-only, and nothing in the app can overwrite or delete one.

import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'text/plain': 'txt',
};

export class FileStore {
  #root;
  #saving = Promise.resolve();

  constructor(root) {
    this.#root = root;
  }

  async load() {
    await mkdir(path.join(this.#root, 'originals'), { recursive: true });
    await mkdir(path.join(this.#root, 'reading'), { recursive: true });
    try {
      return JSON.parse(await readFile(path.join(this.#root, 'notes.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Saves in turn, through a temporary file, so a crash never leaves half a file. */
  save(data) {
    const target = path.join(this.#root, 'notes.json');
    const text = JSON.stringify(data, null, 1);
    this.#saving = this.#saving.catch(() => {}).then(async () => {
      await writeFile(`${target}.tmp`, text);
      await rename(`${target}.tmp`, target);
    });
    return this.#saving;
  }

  /** Stores an original once. Throws EEXIST if there is already one with this id. */
  async keepOriginal(id, { type, bytes }) {
    const file = `originals/${id}.${extension(type)}`;
    const target = path.join(this.#root, file);
    await writeFile(target, bytes, { flag: 'wx' });
    await chmod(target, 0o444);
    return { file, type, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  /** Stores the smaller copy that is sent to the model. */
  async putReading(id, { type, bytes }) {
    const file = `reading/${id}.${extension(type)}`;
    await writeFile(path.join(this.#root, file), bytes);
    return { file, type };
  }

  async open({ file, type }) {
    return { type, bytes: await readFile(path.join(this.#root, file)) };
  }
}

function extension(type) {
  const found = EXTENSIONS[type];
  if (!found) throw new Error(`Unsupported file type: ${type}`);
  return found;
}
