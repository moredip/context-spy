# Plan: v0 steel thread

This plan covers v0 from `docs/ROADMAP.md`: the smallest end-to-end path from
Claude Code, through a local proxy, to raw traffic you can read in a browser.

## Goal

`npm start` starts one Node process that runs two servers on `localhost`,
each on its own port:

- **The proxy** forwards every request from Claude Code to
  `https://api.anthropic.com` unchanged, including streamed (SSE) responses.
- **The UI server** serves a web UI that lists the captured exchanges, newest
  first. Click an exchange to see the raw request body and the raw response
  body.

Both servers share one in-memory store.

v0 is done when you can run a short Claude Code session through the proxy,
open the UI, and read the raw JSON that Claude Code sent for each turn.

## Out of scope

These items stay out of v0, as the roadmap says:

- Parsing or interpreting traffic. The only processing is pretty-printing JSON
  in the UI.
- Persistence. Captures live in memory and are lost on restart.
- Live updates. You refresh the page to see new exchanges.
- Styling beyond basic readability. The UI matches `mockups/v0/index.html`.

## Design decisions

### No runtime dependencies

Use only Node built-ins: `node:http`, `node:https`, `node:zlib`, and
`node:test`. The proxy is about 150 lines, and a framework adds nothing that
helps here. Fewer dependencies also make the tool easier to trust, which
matters for something that sits in front of your API credentials.

Require Node 20 or later in `package.json` `engines`. Use ES modules
(`"type": "module"`).

### Two servers, two ports

The proxy and the UI run as two `http.Server` instances in the same process.
Separate ports keep the two jobs apart:

- The proxy forwards every path, with no reserved prefix, so a UI route can
  never shadow an API path.
- The UI can use plain paths such as `/` and `/api/capture`.
- UI traffic never shows up as captured exchanges.

Configuration:

| Setting | Default | Environment variable |
|---|---|---|
| Proxy port | `8787`, the same as the v0.1 mockup | `XRAY_PROXY_PORT` |
| UI port | `8788` | `XRAY_UI_PORT` |
| Upstream | `https://api.anthropic.com` | `XRAY_UPSTREAM` |

Tests use `XRAY_UPSTREAM` to point the proxy at a fake upstream, and pass
port `0` to get random free ports.

Bind both servers to `127.0.0.1` only. The proxy forwards your credentials,
and the UI shows your prompts and code, so neither one may be reachable from
the network.

If either port is already in use, print which one and exit with a non-zero
status. Don't leave the other server running.

### Routing

The proxy server has no routes. It forwards every request to the upstream.
Forwarding every path, rather than only `/v1/messages`, means you also see any
other calls Claude Code makes, such as token counting. That's useful input for
v0.1's classification work.

The UI server has two routes:

| Path | Handler |
|---|---|
| `GET /` | The UI page. |
| `GET /api/capture` | The captured exchanges as JSON. |
| Anything else | `404`. |

### Pass-through proxy

For each proxied request:

1. Copy the incoming headers. Set `host` to the upstream host. Drop
   hop-by-hop headers (`connection`, `keep-alive`, `proxy-*`, `te`,
   `trailer`, `transfer-encoding`, `upgrade`). Leave everything else as is,
   including auth headers and `accept-encoding`.
2. Open the upstream request with `https.request` and pipe the incoming body
   into it. While the body streams, also copy each chunk into a buffer for the
   capture.
3. When the upstream response arrives, write its status and headers (minus
   hop-by-hop headers) to the client, then pipe the body through. Copy each
   chunk into a second buffer as it passes.
4. Don't buffer before forwarding. Each chunk goes to Claude Code as soon as
   it arrives, so streamed responses behave the same as without the proxy.
5. When the response ends, finish the exchange record.

Error handling:

- If the upstream connection fails, reply `502` with a short JSON error, and
  record the exchange with the error message.
- If Claude Code disconnects mid-stream, for example because you pressed Esc,
  abort the upstream request and record the exchange as aborted, with
  whatever response bytes arrived.

### Compressed responses

Claude Code might send `accept-encoding: gzip, br`. To keep the traffic
unchanged, the proxy forwards the compressed bytes as they are. Decoding
happens only on the captured copy: when the response ends, decompress the
buffer with `zlib` according to `content-encoding`, then store it as UTF-8
text. If decoding fails, store a note that says so. Apply the same rule to
the request body, although Claude Code is unlikely to compress it.

### What gets captured

Each exchange is stored in the same shape that `mockups/sample-data.js` uses,
so the v0.1 mockup's `app.js` can read real captures with few changes:

```js
{
  id: 1,                       // Increments from 1.
  method: 'POST',
  path: '/v1/messages?beta=true',
  timestamp: '2026-…Z',        // When the request arrived.
  status: 200,                 // null until the response starts.
  durationMs: 4876,            // null until the response ends.
  requestBody: '…',            // Raw text, as sent.
  responseBody: '…',           // Raw text, decoded. SSE stays as SSE text.
  state: 'complete',           // 'pending', 'complete', 'aborted', or 'error'.
  error: null,                 // Message when state is 'error'.
}
```

`GET /api/capture` on the UI server returns `{ startedAt, exchanges }`, which matches
`window.SAMPLE_CAPTURE`.

**Headers aren't stored at all.** That's the simplest way to make sure
`x-api-key` and `authorization` are never stored or displayed. If later
versions need headers, add an allowlist then, not a denylist.

Keep exchanges in an array in memory. To stop a long session from using
unbounded memory, keep only the newest 1,000 exchanges. Make the limit a
constant in `store.js`.

### The UI

Start from `mockups/v0/index.html` and change only the data source:

- Replace `<script src="../sample-data.js">` with a `fetch('/api/capture')`
  on page load. The page and the endpoint are on the same origin, so CORS
  doesn't apply.
- Show `state` next to `status`, so pending and aborted exchanges are visible.
- Keep the rest: the table, newest first, and the two `<pre>` panes.

Serve the HTML file from disk with `fs.readFile`. There's no build step.

## File layout

```
package.json        name, engines, "type": "module", start and test scripts
src/server.js       Entry point: reads config, creates the store, starts both servers.
src/proxy.js        The proxy server: forwards each request upstream and captures it.
src/ui-server.js    The UI server: serves the page and the capture endpoint.
src/store.js        In-memory exchange store with the size limit.
src/ui/index.html   The UI page, adapted from mockups/v0/index.html.
test/proxy.test.js  Proxy tests against a fake upstream server.
test/ui.test.js     UI server tests against a seeded store.
```

## Steps

1. **Commit the mockups.** `mockups/` is untracked. Commit it first, so v0
   work starts from a clean tree.
2. **Scaffold the project.** Add `package.json` with `"start": "node
   src/server.js"` and `"test": "node --test"`. Add `node_modules/` to
   `.gitignore`.
3. **Write the store.** `store.js` exports functions to create an exchange,
   update it, and list all exchanges.
4. **Write the proxy.** `proxy.js` exports a function that takes the store
   and the upstream URL and returns an `http.Server`. It implements the
   pass-through, capture, decoding, and error handling described earlier.
5. **Write the UI server.** `ui-server.js` exports a function that takes the
   store and returns an `http.Server` with the two UI routes.
6. **Build the UI page.** Copy the v0 mockup to `src/ui/index.html` and
   switch it to the capture endpoint.
7. **Write the entry point.** `server.js` reads the configuration, creates
   one store, and starts both servers. On startup, it prints both addresses
   and the command to run Claude Code:

   ```
   session-xray
   Proxy:       http://localhost:8787
   UI:          http://localhost:8788
   Run Claude:  ANTHROPIC_BASE_URL=http://localhost:8787 claude
   ```
8. **Write automated tests.** See the next section.
9. **Test with real Claude Code.** See "Manual verification."
10. **Update the docs.** Replace "Setup and usage instructions will follow" in
    `README.md` with the three-step usage from "How it works", including the
    real commands and both ports. In `docs/ROADMAP.md`, change "A web UI on the
    same server" to say that the UI runs on its own port.

## Testing

Use `node:test`. Because the proxy and the UI are separate servers, each one
can be tested on its own.

### Proxy tests

Start a fake upstream: a plain `http` server on a random port. Start the proxy
on a random port, pointed at the fake upstream. Check the store directly for
the captured exchanges.

- **JSON pass-through.** The client gets the upstream status, headers, and
  body byte for byte. The capture has the method, path, query string, request
  body, and response body.
- **SSE streaming.** The fake upstream sends three SSE events with a delay
  between them. The client receives the first event before the upstream sends
  the last one, which proves the proxy doesn't buffer. The capture holds the
  full SSE text.
- **Auth headers are forwarded but not stored.** The fake upstream sees
  `x-api-key` and `authorization`. The captured exchange contains neither
  the header names nor the values.
- **Every path is forwarded.** Requests to `/`, `/api/capture`, and
  `/v1/messages` all reach the fake upstream. The proxy reserves no paths.
- **Gzip.** The fake upstream sends a gzip-encoded body. The client receives
  the compressed bytes unchanged, and the capture holds the decoded text.
- **Upstream down.** With no upstream listening, the client gets `502`, and
  the exchange has `state: 'error'`.
- **Client abort.** The client disconnects mid-stream. The upstream request
  closes, and the exchange has `state: 'aborted'`.
### UI server tests

Start the UI server on a random port with a store seeded with a few
exchanges.

- **Page.** `GET /` returns the HTML page.
- **Capture endpoint.** `GET /api/capture` returns `{ startedAt, exchanges }`
  with the seeded exchanges.
- **Unknown paths.** Any other path returns `404`.

### Startup test

- **Port in use.** If the proxy port is taken, `server.js` exits with a
  non-zero status and doesn't leave the UI server running.

## Manual verification

This is the roadmap's "done when" check.

1. Run `npm start`.
2. In another terminal, run
   `ANTHROPIC_BASE_URL=http://localhost:8787 claude` in a small test repo.
3. Ask a question that makes Claude Code read a file, then ask a follow-up.
4. Open `http://localhost:8788` and confirm the following:
   - Each turn appears as an exchange, newest first.
   - The request pane shows the full JSON request body.
   - The response pane shows the raw SSE text.
   - Claude Code behaved normally: streaming output appeared live, and tool
     calls worked.
5. Test both auth modes, if you can: an API key (`ANTHROPIC_API_KEY`) and a
   Claude subscription sign-in (OAuth). They use different headers, and
   possibly different endpoints.

## Learning from real traffic

The mockups' sample data was written from memory. Once v0 works, use a real
capture to answer the questions in `mockups/README.md`:

- Do the quota check and title-generation side calls exist, and what do they
  look like?
- Where does CLAUDE.md content go?
- How does `cache_control` move between requests?
- What's the format of `metadata.user_id`, and does it include a session ID?
- Which paths besides `/v1/messages` does Claude Code call?

Write the answers into `mockups/README.md` or a new `docs/traffic-notes.md`.
They feed straight into v0.1's design.

Consider replacing `mockups/sample-data.js` with a trimmed real capture. A
real capture holds your prompts, file contents, and the full system prompt,
so read it and remove anything private before you commit it.

## Risks and open questions

- **OAuth sign-in through a custom base URL.** With a subscription sign-in,
  Claude Code might send some calls to fixed hosts, not to
  `ANTHROPIC_BASE_URL`. The proxy only sees what goes to the base URL. Manual
  verification shows whether that matters.
- **Large bodies.** Requests grow with the conversation and can reach several
  megabytes. The UI renders them into one `<pre>`, which might be slow. That's
  acceptable for v0.
- **Request body compression.** If Claude Code compresses request bodies, the
  decoding step covers it. If it uses an encoding that `zlib` doesn't support,
  the capture stores a note instead of the body.
