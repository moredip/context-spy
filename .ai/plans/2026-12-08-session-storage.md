# Plan: record every exchange to disk, grouped by session

**Status:** Implemented on the `session-storage` branch. Where the
implementation differs from the original plan, this document now describes
what was built.

This plan covers the "Save captures automatically" idea in
`docs/ROADMAP.md`. Today, captures stay in memory until you click **Save
capture**. After this change, the proxy writes every exchange to disk as it
finishes, in a directory for its Claude Code session. The UI lists the
sessions and shows the one you pick. There's nothing to save, load, export,
or delete: whenever the proxy runs, it records, and everything it recorded
is there.

## Goal

- Every exchange that passes through the proxy is written to
  `~/.session-xray/sessions/<session-id>/` when it finishes, except
  connectivity checks. See [Connectivity checks](#connectivity-checks).
- The UI shows a list of sessions, newest activity first, and the exchanges
  of the session you pick. By default, it shows the session with the most
  recent activity.
- A session that spans several runs of session-xray, for example one you
  resume with `--continue`, appears as one session.
- session-xray never deletes what it recorded.
- session-xray still has no dependencies, and the Node.js version doesn't
  change.

## Why sessions, and why flat files

The `session_id` in each request's `metadata.user_id` is Claude Code's own
session ID. The saved capture `2026-12-08T19-30-19.json` has two sessions,
`3ddca2be…` and `b9c9a4cd…`, and `~/.claude/projects/` has a transcript
named after each one. A session is the unit that Claude Code uses, and it's
the unit you think in. A run of session-xray isn't: one run can hold several
sessions, and one session can span several runs.

Flat files fit the access pattern: write one exchange, and read one session.
There are no queries across sessions, so a database adds nothing, and
`node:sqlite` would need a newer Node.js. Claude Code stores sessions the
same way: a `<session-id>.jsonl` file per session, plus a `<session-id>/`
directory for subagents and tool results.

## Layout

```
~/.session-xray/
  sessions/
    3ddca2be-2986-4d7a-81c6-8f4551fc69e5/
      2026-12-08T18-56-21.104Z_msg_011ChoPis3yuaRPdQPentZ3s.json
      2026-12-08T18-56-24.870Z_msg_011ChoPisAg8oT1JY8CAJ9Cv.json
    _no-session/
      2026-12-08T18-56-20.002Z_req_011ChoPiBZgy3oedS4AswHW9.json   # not from Claude Code
  captures/        # Files from the old Save capture button. Left alone.
```

`XRAY_SESSIONS_DIR` sets the location. It replaces `XRAY_CAPTURE_DIR`. The
directories are created with mode `0700` and the files with mode `0600`,
because they hold your prompts and code.

### Session directories

- The directory name is the request's session ID, read with `sessionIdOf()`
  from `src/ui/analysis.js`.
- The session ID comes from the request body, so any client of the proxy
  can put anything there, including `../`. Use it as a directory name only
  if it's a UUID: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/`.
- Exchanges with no session ID, or one that isn't a UUID, go to
  `_no-session/`, for example requests that aren't from Claude Code.
  `_no-session` can't match the UUID pattern, so it can't clash with a real
  session. The UI lists it as "No session".

### Connectivity checks

Claude Code sends `HEAD /api/hello` each time it starts, to check that it can
reach the API. A check has no body and no session, and it tells you nothing
about a session, so session-xray doesn't record it or show it while it's in
progress. `isRecorded()` in `sessions.js` decides this, for any method and
query string. The proxy still forwards the check.

### Exchange files

One file per exchange, named `<start time>_<api id>.json`:

- **Start time:** the exchange's `timestamp`, with `:` replaced by `-` so
  that the name is valid on every file system. Names sort in the order the
  requests were sent, so the reader sorts by name and needs no index.
- **API id:** the ID that Anthropic gave the exchange, so that you can match
  a file to the API's own records. Use the first of these that exists:
  1. The message ID, `msg_…`, from the response's `message_start` event, or
     from the `id` of a response that isn't streamed. Every response that
     got as far as starting has one, including aborted ones.
  2. The request ID, `req_…`, from the `request-id` response header. API
     responses carry one, including errors: the `429` quota check in the
     sample capture has it in its body too. `HEAD /api/hello` doesn't get
     one, but it isn't recorded. The proxy didn't keep
     headers before, so it starts keeping this one. It isn't a secret.
  3. A local ID, `local-<8 random hex digits>`, for exchanges that never got
     a response, such as when the upstream couldn't be reached.

  Before an API ID goes in a file name, it must match
  `/^(msg|req)_[A-Za-z0-9]+$/`. Otherwise, use a local ID.

API IDs look as if they sort in time order, but that isn't documented, so
the name starts with the time anyway.

The file contents:

```json
{
  "format": "session-xray-exchange",
  "version": 1,
  "sessionId": "3ddca2be-2986-4d7a-81c6-8f4551fc69e5",
  "apiId": "msg_011ChoPis3yuaRPdQPentZ3s",
  "exchange": {
    "method": "POST",
    "path": "/v1/messages?beta=true",
    "timestamp": "2026-12-08T18:56:21.104Z",
    "status": 200,
    "durationMs": 5230,
    "state": "complete",
    "error": null,
    "requestId": "req_…",
    "requestBody": "…",
    "responseBody": "…"
  }
}
```

`sessionId` is the raw value from the request, even when the file is in
`_no-session/`. The reader skips files with another `format`, a newer
`version`, or JSON it can't parse, and counts them so the UI can say how
many it skipped. It ignores files whose names don't start with a time, such
as a `notes.json` that you leave in a session directory, so a stray file
can't break the session list.

## When exchanges are written

An exchange is written once, when it finishes as `complete`, `error`, or
`aborted`. It isn't appended to while it's in progress, for two reasons:

- An exchange isn't complete until its response ends, and its session ID
  isn't known until its request body has arrived.
- A single write can be made all or nothing. Write to a temporary file in
  the same directory, with a name that starts with `.`, then hard-link it to
  its final name and remove the temporary file. A crash never leaves a
  half-written file, and readers ignore names that start with `.`. Unlike a
  rename, a link fails if the target exists, so a write never overwrites a
  file. If the name is taken, the write adds `-2`, `-3`, and so on.

While an exchange is in progress, it's only in memory, in the store. When
the UI asks for a session, the server adds that session's in-progress
exchanges to the ones on disk. If session-xray stops while an exchange is
in progress, that exchange is lost. This is the one case in which recorded
traffic goes missing, and it's acceptable.

If a write fails, for example because the disk is full, session-xray logs
the error and keeps proxying. Claude Code is never affected by storage. The
first failure is logged in full. After that, session-xray logs the count
when it reaches 10, 100, 1000, and so on, so a full disk doesn't flood the
terminal.

Two copies of session-xray on different ports can share the directory: each
exchange has its own file, and the names don't collide.

## Never delete

session-xray never deletes or overwrites a recorded exchange. There's no
retention period and no delete button. To free space, you delete session
directories yourself. The README explains where they are and that they
contain your prompts and code.

The directory grows quickly, because every request resends the whole
conversation. A saved capture from 2026-12-08 has 11 exchanges and is
3.3 MB. If size becomes a problem, compressing each file with `zlib` is an
easy follow-up, and the format version lets the reader handle both kinds.

## Exchange ids in the UI

The UI uses `ex.id` both as a key, for selection, links, and the URL, and
as the `#5` label shown to you. A file name is too long to show, and a
position in the session can change: an exchange that started earlier but
finished later sorts in front of ones written before it. So:

- `ex.key` is the file name without `.json`. It's stable, so it goes in the
  URL and in `data-id` attributes.
- `ex.id` is the exchange's position in the session, counting from 1, and
  it's what the UI shows as `#5`.

An in-progress exchange has no file name yet, so its key is
`pending-<store id>`. If you select one and refresh the page after it
finishes, the selection moves to the default. That's a minor problem, so
the plan doesn't fix it.

## Design

### New module: `src/sessions.js`

No HTTP code, so it's tested directly with a temporary directory.

- `createSessionsDir(dir)` returns an object with these methods:
  - `write(exchange)`: works out the session directory, the API ID, and the
    file name, then writes the file as described above.
  - `list()`: one entry per session directory, newest activity first:
    `{ id, exchangeCount, firstSeen, lastSeen, firstPrompt }`. `firstSeen`
    and `lastSeen` come from the file names, so they're cheap.
    `firstPrompt` comes from reading files from the oldest until one is a
    main conversation request, using `classify()` and `stripReminders()`
    from `analysis.js`, truncated to about 120 characters.
  - `read(sessionId)`: returns `{ startedAt, exchanges, skipped }`, in the
    shape that `analyze()` reads. Accepts only a UUID or `_no-session`.
- Pure helpers, exported for tests: `sessionDirName()`, `apiIdOf()`, and
  `fileNameFor()`.

`list()` reads at least one file for each session to find its first
prompt, so it gets slower as sessions pile up. A later version can keep an
`index.json` with each session's summary, rebuilt from the exchange files
when it's missing or out of date. See [Future work](#future-work).

### Changes to existing modules

- **`proxy.js`:** records the `request-id` response header as `requestId`.
- **`store.js`:** `createStore({ onFinish })` calls `onFinish(exchange)`
  once, when an exchange first leaves `pending`, and ignores errors from it.
  Adds `pending()`, which returns copies of all in-progress exchanges. It
  takes no session ID, because `GET /api/sessions` needs all of them; the UI
  server groups them by session. The store keeps its in-memory cap.
  `snapshot()` and `startedAt` are removed in step 5, because only the old
  capture routes used them.
- **`server.js`:** reads `XRAY_SESSIONS_DIR`, connects the store's
  `onFinish` to `sessions.write()`, logs write failures with
  `createFailureReporter()` from `sessions.js`, and prints the sessions
  directory at startup.
- **`ui-server.js`:**
  - `GET /api/sessions` returns `{ dir, proxyPort, sessions }` from
    `list()`, with in-progress exchanges added to the counts and times. It
    adds sessions that so far have only in-progress exchanges.
  - `GET /api/sessions/:id` returns `{ id, proxyPort, startedAt, exchanges,
    skipped }`: `read(id)` plus that session's in-progress exchanges, sorted
    by start time and numbered. An ID that isn't a UUID or `_no-session`
    gets a 400, and an unknown session a 404.
  - `/api/capture`, `/api/captures`, and `/api/captures/:name` are removed,
    along with `src/captures.js`.
- **UI (`app.js`, `views.js`, `index.html`, `styles.css`):**
  - A session list in a column to the left of the request list. Each row
    shows the first prompt, the time of last activity, and the number of
    exchanges. The selected session is highlighted.
  - `?session=<id>` in the URL, so refreshing shows the same session.
  - **Refresh** reloads the session list and the selected session.
  - **Save capture**, **Load capture…**, and **Choose file…** are removed.
  - Selection and links use `ex.key`, and labels use `ex.id`.

## Steps

Work on a short-lived branch, `session-storage`, with one working commit per
step. Run `npm test` before each commit, per `AGENTS.md`.

1. **Keep the request ID.** The proxy records `requestId`. Add a proxy test.
2. **`sessions.js` and tests.** Directory and file naming, the UUID check
   (including a `../` session ID), API ID fallbacks, the all-or-nothing
   write, file modes, sorting, skipping bad files and `.` files, `list()`,
   and `read()`.
3. **Record every exchange.** `onFinish` in the store, wired to
   `sessions.write()` in `server.js`, with logged failures and the startup
   line. Add a test that sends an exchange through the proxy to a fake
   upstream and finds the exchange in the right directory. After this
   step, everything is recorded, though the UI still shows only the live
   capture.
4. **Session routes.** `GET /api/sessions` and `GET /api/sessions/:id`,
   including in-progress exchanges. The old routes stay for now, so the UI
   keeps working. Add a test that records an exchange, restarts the
   server, and reads the exchange back through `GET /api/sessions/:id`.
5. **Session UI.** The session list, the URL, keys and labels, and removing
   Save, Load, and Choose file. Remove the old routes and `captures.js` in
   the same commit.
6. **Docs.** README: recording is always on, where the files are, that
   they're never deleted, how much space they take, and that they hold your
   prompts and code. Remove the "Save and load captures" section and
   `XRAY_CAPTURE_DIR`. Roadmap: mark the idea done, and add the
   `index.json` idea.

## Future work

- **`index.json`.** A summary of each session, so the session list doesn't
  have to read exchange files. It holds only derived data, so it can always
  be rebuilt from the exchange files.
- **Compression** of exchange files, if disk use becomes a problem.
- **Old capture files.** Files saved with **Save capture** stay in
  `~/.session-xray/captures/`, but the UI no longer opens them. A one-time
  import into the sessions directory is possible if they turn out to
  matter.
- **Live updates.** Recording doesn't change how the UI gets new exchanges:
  you still click **Refresh**.
