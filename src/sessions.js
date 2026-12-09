// Records every finished exchange to disk and reads them back, grouped by
// Claude Code session.
//
// Each session has its own directory, and each finished exchange is one JSON
// file in it. Files are never deleted or overwritten. They hold your prompts
// and code, so the directories and files are readable only by you.

import { randomBytes } from 'node:crypto';
import { link, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { blocksOf, classify, decodeResponse, msgKind, sessionIdOf, stripReminders } from './ui/analysis.js';

export const DEFAULT_SESSIONS_DIR = path.join(homedir(), '.session-xray', 'sessions');
export const EXCHANGE_FORMAT = 'session-xray-exchange';
export const EXCHANGE_VERSION = 1;
export const NO_SESSION = '_no-session';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const API_ID_RE = /^(msg|req)_[A-Za-z0-9]+$/;
const FILE_TIME_RE = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d(?:\.\d+)?Z)_/;
const PROMPT_MAX = 120;

export const isSessionDirName = (name) => typeof name === 'string' && (name === NO_SESSION || UUID_RE.test(name));

// The session ID comes from the request body, so any client can put anything
// there. Only a UUID is safe to use as a directory name.
export const sessionDirName = (sessionId) =>
  typeof sessionId === 'string' && UUID_RE.test(sessionId) ? sessionId : NO_SESSION;

// Claude Code checks that it can reach the API, with a request to
// /api/hello, every time it starts. A check tells you nothing about a
// session, so it isn't recorded or shown.
export const isRecorded = (exchange) => String(exchange?.path ?? '').split('?')[0] !== '/api/hello';

export function sessionIdOfExchange(exchange) {
  try {
    return sessionIdOf(JSON.parse(exchange.requestBody));
  } catch {
    return null;
  }
}

// The ID that Anthropic gave the exchange: the message ID if the response got
// as far as starting, else the request ID. Null if neither is usable.
export function apiIdOf(exchange) {
  const candidates = [decodeResponse(exchange.responseBody).message?.id, exchange.requestId];
  return candidates.find((id) => typeof id === 'string' && API_ID_RE.test(id)) ?? null;
}

export function fileNameFor(exchange, apiId) {
  const id = apiId ?? `local-${randomBytes(4).toString('hex')}`;
  return `${exchange.timestamp.replace(/:/g, '-')}_${id}.json`;
}

export function timestampFromFileName(name) {
  const m = FILE_TIME_RE.exec(name);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}` : null;
}

// The first thing the user typed in a main conversation request, shortened
// for a list. Null for other requests.
export function firstPromptOf(exchange) {
  let request;
  try {
    request = JSON.parse(exchange.requestBody);
  } catch {
    return null;
  }
  if (classify(exchange, request).kind !== 'main') return null;
  // Skip messages that are only a local command, such as /clear.
  const text = request.messages
    .filter((m) => msgKind(m) === 'u')
    .map((m) =>
      stripReminders(
        blocksOf(m.content)
          .filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join('\n'),
      )
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .find(Boolean);
  if (!text) return null;
  return text.length > PROMPT_MAX ? `${text.slice(0, PROMPT_MAX)}…` : text;
}

// Exchange files start with their time, so other files a person leaves in a
// session directory, such as notes.json, are ignored. So are temporary files,
// which start with a dot.
const isExchangeFile = (name) => name.endsWith('.json') && FILE_TIME_RE.test(name);

// Reads one exchange file. Returns null if it can't be read or isn't a valid
// exchange file of a version we understand.
async function readExchangeFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
  const ok =
    parsed?.format === EXCHANGE_FORMAT &&
    Number.isInteger(parsed.version) &&
    parsed.version >= 1 &&
    parsed.version <= EXCHANGE_VERSION &&
    parsed.exchange !== null &&
    typeof parsed.exchange === 'object';
  return ok ? parsed : null;
}

// Names of a session's exchange files, in time order.
async function exchangeFiles(sessionDir) {
  return (await readdir(sessionDir)).filter(isExchangeFile).sort();
}

export function createSessionsDir(dir = DEFAULT_SESSIONS_DIR) {
  return {
    dir,

    // Writes a finished exchange to a new file in its session's directory.
    // Never overwrites an existing file. Returns { session, name, path }.
    async write(exchange) {
      // Build the content first: the caller may change the exchange later.
      const sessionId = sessionIdOfExchange(exchange);
      const apiId = apiIdOf(exchange);
      const { method, path: urlPath, timestamp, status, durationMs, state, error, requestId, requestBody, responseBody } = exchange;
      const content = JSON.stringify({
        format: EXCHANGE_FORMAT,
        version: EXCHANGE_VERSION,
        sessionId,
        apiId,
        exchange: { method, path: urlPath, timestamp, status, durationMs, state, error, requestId, requestBody, responseBody },
      });
      const session = sessionDirName(sessionId);
      const sessionDir = path.join(dir, session);
      const name = fileNameFor(exchange, apiId);
      const base = name.slice(0, -'.json'.length);

      await mkdir(sessionDir, { recursive: true, mode: 0o700 });
      // Write to a hidden temporary file, then link it into place. Unlike a
      // rename, link fails if the target exists, so nothing is overwritten.
      // A crash can't leave a half-written exchange file.
      const tmp = path.join(sessionDir, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
      try {
        await writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
        for (let n = 1; ; n++) {
          const finalName = n === 1 ? name : `${base}-${n}.json`;
          const finalPath = path.join(sessionDir, finalName);
          try {
            await link(tmp, finalPath);
            return { session, name: finalName, path: finalPath };
          } catch (err) {
            if (err.code !== 'EEXIST') throw err;
          }
        }
      } finally {
        await unlink(tmp).catch(() => {});
      }
    },

    // Lists sessions, newest activity first.
    async list() {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
      const sessions = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !isSessionDirName(entry.name)) continue;
        const sessionDir = path.join(dir, entry.name);
        let files;
        try {
          files = await exchangeFiles(sessionDir);
        } catch {
          continue;
        }
        if (files.length === 0) continue;
        let firstPrompt = null;
        for (const file of files) {
          const parsed = await readExchangeFile(path.join(sessionDir, file));
          firstPrompt = parsed && firstPromptOf(parsed.exchange);
          if (firstPrompt) break;
        }
        sessions.push({
          id: entry.name,
          exchangeCount: files.length,
          firstSeen: timestampFromFileName(files[0]),
          lastSeen: timestampFromFileName(files[files.length - 1]),
          firstPrompt: firstPrompt ?? null,
        });
      }
      return sessions.sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || a.id.localeCompare(b.id));
    },

    // Reads a session's exchanges, oldest first. Throws an error with `code`
    // set to 'EBADSESSION' for an invalid ID, or 'ENOENT' if there's no such
    // session.
    async read(sessionId) {
      if (!isSessionDirName(sessionId)) {
        throw Object.assign(new Error(`Not a session id: ${sessionId}`), { code: 'EBADSESSION' });
      }
      const sessionDir = path.join(dir, sessionId);
      const files = await exchangeFiles(sessionDir);
      const exchanges = [];
      let skipped = 0;
      for (const file of files) {
        const parsed = await readExchangeFile(path.join(sessionDir, file));
        if (!parsed) {
          skipped++;
          continue;
        }
        exchanges.push({ ...parsed.exchange, key: file.slice(0, -'.json'.length), id: exchanges.length + 1 });
      }
      return { startedAt: exchanges[0]?.timestamp ?? null, exchanges, skipped };
    },
  };
}

// Returns a function to call with each recording failure. A failing disk
// fails every write, so it logs the first failure in full, then only when
// the total reaches 10, 100, 1000, and so on.
export function createFailureReporter(log = console.error) {
  let count = 0;
  let nextReport = 10;
  return (err) => {
    count++;
    if (count === 1) {
      log(`session-xray: couldn't record an exchange: ${err.message}\nsession-xray: recording continues; further failures are counted, not shown.`);
    } else if (count === nextReport) {
      log(`session-xray: ${count} exchanges couldn't be recorded so far.`);
      nextReport *= 10;
    }
  };
}
