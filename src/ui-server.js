// The UI server: serves the web page and the captured exchanges as JSON.

import http from 'node:http';
import { readFile } from 'node:fs/promises';

const PAGE = new URL('./ui/index.html', import.meta.url);

// Only these Host values are accepted. A web page on another site can't read
// responses from this server anyway, but a DNS rebinding attack could make
// the browser treat this server as the attacker's origin. Checking the Host
// header blocks that, which matters because captures hold your prompts and
// code.
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export function createUiServer({ store }) {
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

    if (req.method === 'GET' && url.pathname === '/') {
      try {
        return send(res, 200, 'text/html; charset=utf-8', await readFile(PAGE));
      } catch (err) {
        return send(res, 500, 'text/plain', `Couldn't read the UI page: ${err.message}\n`);
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/capture') {
      return send(res, 200, 'application/json', JSON.stringify(store.snapshot()));
    }

    return send(res, 404, 'text/plain', 'Not found\n');
  });
}

function send(res, status, contentType, body) {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(body);
}
