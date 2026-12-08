// Saves captures to disk and reads them back, so a session survives a
// restart and can be viewed again later.
//
// Each capture is one JSON file in the capture directory. Captures hold your
// prompts and code, so the directory and files are readable only by you.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_CAPTURE_DIR = path.join(homedir(), '.session-xray', 'captures');
export const CAPTURE_FORMAT = 'session-xray-capture';

// Capture names are plain file names: no directories, no leading dot.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
export const isCaptureName = (name) => typeof name === 'string' && NAME_RE.test(name) && name.length <= 200;

export function createCaptureDir(dir = DEFAULT_CAPTURE_DIR) {
  return {
    dir,

    // Writes a snapshot to a new file named after the current time. Never
    // overwrites an existing file. Returns { name, path, exchangeCount }.
    async save({ startedAt, exchanges }) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const savedAt = new Date();
      const content = JSON.stringify({ format: CAPTURE_FORMAT, version: 1, savedAt: savedAt.toISOString(), startedAt, exchanges });
      const base = savedAt.toISOString().slice(0, 19).replace(/:/g, '-');
      for (let n = 1; ; n++) {
        const name = n === 1 ? `${base}.json` : `${base}-${n}.json`;
        try {
          await writeFile(path.join(dir, name), content, { flag: 'wx', mode: 0o600 });
          return { name, path: path.join(dir, name), exchangeCount: exchanges.length };
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
        }
      }
    },

    // Lists saved captures, newest first.
    async list() {
      let names;
      try {
        names = await readdir(dir);
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
      const captures = [];
      for (const name of names.filter(isCaptureName)) {
        try {
          const info = await stat(path.join(dir, name));
          if (info.isFile()) captures.push({ name, size: info.size, modified: info.mtime.toISOString() });
        } catch {}
      }
      return captures.sort((a, b) => b.modified.localeCompare(a.modified) || b.name.localeCompare(a.name));
    },

    // Reads a saved capture. Throws an error with `code` set to
    // 'EBADNAME', 'ENOENT', or 'EBADCAPTURE' when it can't.
    async load(name) {
      if (!isCaptureName(name)) throw Object.assign(new Error(`Not a capture name: ${name}`), { code: 'EBADNAME' });
      const text = await readFile(path.join(dir, name), 'utf8');
      let capture;
      try {
        capture = JSON.parse(text);
      } catch {
        capture = null;
      }
      if (!Array.isArray(capture?.exchanges)) {
        throw Object.assign(new Error(`${name} isn't a session-xray capture`), { code: 'EBADCAPTURE' });
      }
      return capture;
    },
  };
}
