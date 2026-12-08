// The UI server: serves the web page and the captured exchanges as JSON.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createCaptureDir } from './captures.js';
import { createSessionsDir, firstPromptOf, isSessionDirName, sessionDirName, sessionIdOfExchange } from './sessions.js';

// The UI is plain files with no build step. Only these paths are served.
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/views.js': ['views.js', 'text/javascript; charset=utf-8'],
  '/analysis.js': ['analysis.js', 'text/javascript; charset=utf-8'],
  '/tokens.js': ['tokens.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

// Only these Host values are accepted. A web page on another site can't read
// responses from this server anyway, but a DNS rebinding attack could make
// the browser treat this server as the attacker's origin. Checking the Host
// header blocks that, which matters because captures hold your prompts and
// code.
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// `proxyPort` is only shown in the UI, so it can be left out.
export function createUiServer({ store, proxyPort = null, captures = createCaptureDir(), sessions = createSessionsDir() }) {
  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      return send(res, 400, 'text/plain', 'Bad request\n');
    }
    if (!LOCAL_HOSTNAMES.has(url.hostname)) {
      return send(res, 403, 'text/plain', 'Forbidden: use http://localhost\n');
    }

    const file = req.method === 'GET' && Object.hasOwn(STATIC_FILES, url.pathname) && STATIC_FILES[url.pathname];
    if (file) {
      const [name, contentType] = file;
      try {
        return send(res, 200, contentType, await readFile(new URL(`./ui/${name}`, import.meta.url)));
      } catch (err) {
        return send(res, 500, 'text/plain', `Couldn't read ${name}: ${err.message}\n`);
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/capture') {
      return send(res, 200, 'application/json', JSON.stringify({ ...store.snapshot(), live: { proxyPort } }));
    }

    if (url.pathname === '/api/captures' && req.method === 'GET') {
      try {
        return sendJson(res, 200, { dir: captures.dir, captures: await captures.list() });
      } catch (err) {
        return sendJson(res, 500, { error: `Couldn't list saved captures: ${err.message}` });
      }
    }

    if (url.pathname === '/api/captures' && req.method === 'POST') {
      // A page on another site can send a POST here even though it can't
      // read the response. Browsers always send Origin with a POST, so only
      // accept one from this UI.
      if (!isLocalOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'Forbidden: cross-site request' });
      try {
        return sendJson(res, 201, await captures.save(store.snapshot()));
      } catch (err) {
        return sendJson(res, 500, { error: `Couldn't save the capture: ${err.message}` });
      }
    }

    const match = url.pathname.match(/^\/api\/captures\/([^/]+)$/);
    if (match && req.method === 'GET') {
      let name;
      try {
        name = decodeURIComponent(match[1]);
      } catch {
        return sendJson(res, 400, { error: 'Bad capture name' });
      }
      try {
        return sendJson(res, 200, await captures.load(name));
      } catch (err) {
        const status = { EBADNAME: 400, ENOENT: 404, EBADCAPTURE: 422 }[err.code] ?? 500;
        const message = err.code === 'ENOENT' ? `No saved capture named ${name}` : err.message;
        return sendJson(res, status, { error: message });
      }
    }

    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      try {
        const listed = mergePendingIntoList(await sessions.list(), store.pending());
        return sendJson(res, 200, { dir: sessions.dir, proxyPort, sessions: listed });
      } catch (err) {
        return sendJson(res, 500, { error: `Couldn't list sessions: ${err.message}` });
      }
    }

    const sessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch && req.method === 'GET') {
      let id;
      try {
        id = decodeURIComponent(sessionMatch[1]);
      } catch {
        return sendJson(res, 400, { error: 'Bad session id' });
      }
      if (!isSessionDirName(id)) return sendJson(res, 400, { error: 'Bad session id' });
      let onDisk = true;
      let read;
      try {
        read = await sessions.read(id);
      } catch (err) {
        if (err.code !== 'ENOENT') return sendJson(res, 500, { error: `Couldn't read session ${id}: ${err.message}` });
        onDisk = false;
        read = { exchanges: [], skipped: 0 };
      }
      const pending = pendingForSession(store.pending(), id);
      if (!onDisk && pending.length === 0) return sendJson(res, 404, { error: `No session with id ${id}` });
      const exchanges = numberExchanges(sortExchanges([...read.exchanges, ...pending]));
      return sendJson(res, 200, { id, proxyPort, startedAt: exchanges[0]?.timestamp ?? null, exchanges, skipped: read.skipped });
    }

    return send(res, 404, 'text/plain', 'Not found\n');
  });
}

// Adds in-progress exchanges to the on-disk session list, then sorts it.
function mergePendingIntoList(listed, pending) {
  const byId = new Map(listed.map((entry) => [entry.id, { ...entry }]));
  for (const [id, group] of groupBySession(pending)) {
    const entry = byId.get(id);
    const times = group.map((ex) => ex.timestamp).sort();
    const prompt = group.map(firstPromptOf).find((p) => p) ?? null;
    if (!entry) {
      byId.set(id, { id, exchangeCount: group.length, firstSeen: times[0], lastSeen: times.at(-1), firstPrompt: prompt });
      continue;
    }
    entry.exchangeCount += group.length;
    if (times[0] < entry.firstSeen) entry.firstSeen = times[0];
    if (times.at(-1) > entry.lastSeen) entry.lastSeen = times.at(-1);
    entry.firstPrompt ??= prompt;
  }
  return [...byId.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.id.localeCompare(b.id));
}

// Groups exchanges by session directory name, keeping their order.
function groupBySession(exchanges) {
  const groups = new Map();
  for (const ex of exchanges) {
    const id = sessionDirName(sessionIdOfExchange(ex));
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(ex);
  }
  return groups;
}

// The in-progress exchanges of one session, keyed by their store id.
function pendingForSession(pending, sessionId) {
  return (groupBySession(pending).get(sessionId) ?? []).map((ex) => ({ ...ex, key: `pending-${ex.id}` }));
}

// Orders exchanges by start time, then by key.
function sortExchanges(exchanges) {
  return exchanges.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.key.localeCompare(b.key));
}

// Sets each exchange's id to its 1-based position.
function numberExchanges(exchanges) {
  return exchanges.map((ex, i) => ({ ...ex, id: i + 1 }));
}

// Accepts a missing Origin, which non-browser clients such as curl send.
function isLocalOrigin(origin) {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && LOCAL_HOSTNAMES.has(url.hostname);
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  send(res, status, 'application/json', JSON.stringify(body));
}

function send(res, status, contentType, body) {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(body);
}
