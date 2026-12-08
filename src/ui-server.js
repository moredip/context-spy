// The UI server: serves the web page and the captured exchanges as JSON.

import http from 'node:http';
import { readFile } from 'node:fs/promises';

// The UI is plain files with no build step. Only these paths are served.
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/views.js': ['views.js', 'text/javascript; charset=utf-8'],
  '/analysis.js': ['analysis.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

// Only these Host values are accepted. A web page on another site can't read
// responses from this server anyway, but a DNS rebinding attack could make
// the browser treat this server as the attacker's origin. Checking the Host
// header blocks that, which matters because captures hold your prompts and
// code.
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// `proxyPort` is only shown in the UI, so it can be left out.
export function createUiServer({ store, proxyPort = null }) {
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

    return send(res, 404, 'text/plain', 'Not found\n');
  });
}

function send(res, status, contentType, body) {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(body);
}
