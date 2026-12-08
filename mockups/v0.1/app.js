// session-xray v0.1 mockup.
//
// The analysis functions (SSE reassembly, classification, conversation
// matching, and the "what's new" diff) work on the raw captured text, the
// same way the real app would. Treat them as a first sketch of that logic.

(function () {
  // ===========================================================================
  // Analysis
  // ===========================================================================

  // Parses raw SSE text into a list of { event, data } objects.
  function parseSSE(text) {
    const events = [];
    for (const chunk of text.split(/\n\n+/)) {
      if (!chunk.trim()) continue;
      let event = 'message';
      const dataLines = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      let data = null;
      try { data = JSON.parse(dataLines.join('\n')); } catch { data = dataLines.join('\n'); }
      events.push({ event, data });
    }
    return events;
  }

  // Rebuilds the final message from a list of SSE events.
  function reassemble(events) {
    let message = null;
    const partialJson = {};
    for (const { event, data } of events) {
      switch (event) {
        case 'message_start':
          message = { ...data.message, content: [] };
          break;
        case 'content_block_start':
          message.content[data.index] = { ...data.content_block };
          if (data.content_block.type === 'tool_use') partialJson[data.index] = '';
          break;
        case 'content_block_delta': {
          const block = message.content[data.index];
          const d = data.delta;
          if (d.type === 'text_delta') block.text += d.text;
          else if (d.type === 'thinking_delta') block.thinking += d.thinking;
          else if (d.type === 'signature_delta') block.signature = d.signature;
          else if (d.type === 'input_json_delta') partialJson[data.index] += d.partial_json;
          break;
        }
        case 'content_block_stop': {
          const block = message.content[data.index];
          if (block.type === 'tool_use') {
            try { block.input = JSON.parse(partialJson[data.index] || '{}'); } catch { block.input = partialJson[data.index]; }
          }
          break;
        }
        case 'message_delta':
          Object.assign(message, data.delta);
          break;
      }
    }
    return message;
  }

  function decodeResponse(body) {
    if (/^\s*event:/.test(body)) {
      const events = parseSSE(body);
      return { streamed: true, events, message: reassemble(events) };
    }
    return { streamed: false, events: [], message: JSON.parse(body) };
  }

  const blocksOf = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : content || []);
  const systemBlocks = (req) => (typeof req.system === 'string' ? [{ type: 'text', text: req.system }] : req.system || []);
  const systemText = (req) => systemBlocks(req).map((b) => b.text).join('\n');

  // Removes fields that change between requests without changing meaning.
  // Claude Code moves the cache_control breakpoint on every request, so a
  // byte-for-byte comparison would never find a shared prefix.
  function normalize(value) {
    return JSON.stringify(value, (key, v) => (key === 'cache_control' ? undefined : v));
  }

  // Heuristics for side calls. These are guesses until we see real traffic.
  function classify(req) {
    if (req.tools && req.tools.length) return { kind: 'main' };
    const firstText = blocksOf(req.messages?.[0]?.content).map((b) => b.text).join('');
    if (req.max_tokens <= 1 && firstText.trim() === 'quota') {
      return {
        kind: 'side',
        label: 'Quota check',
        explain:
          'Claude Code sends a one-token request at startup to check that the account works and to read rate-limit headers. It isn’t part of any conversation.',
      };
    }
    if (/new conversation topic/i.test(systemText(req))) {
      return {
        kind: 'side',
        label: 'Title generation',
        explain:
          'Claude Code asks a small, fast model whether your prompt starts a new topic, and if so, for a short title for the session. Only your latest prompt is sent, not the conversation history.',
      };
    }
    return {
      kind: 'side',
      label: 'Side call',
      explain: 'This request has no tool definitions, so it’s probably not part of the main conversation.',
    };
  }

  function analyze(capture) {
    // The mockup only understands successful /v1/messages exchanges. The
    // real UI in src/ui handles the rest, such as errors and other paths.
    const items = capture.exchanges.flatMap((ex) => {
      let request;
      let response;
      try {
        request = JSON.parse(ex.requestBody);
        response = decodeResponse(ex.responseBody);
      } catch {
        return [];
      }
      if (!Array.isArray(request?.messages) || !Array.isArray(response.message?.content)) return [];
      return {
        ex,
        request,
        response,
        cls: classify(request),
        msgKeys: request.messages.map(normalize),
        systemKey: normalize(request.system),
        toolsKey: normalize(request.tools),
      };
    });

    // Group main-conversation requests. A request continues a conversation
    // when an earlier request's messages are a prefix of its own messages.
    const conversations = [];
    for (const item of items) {
      if (item.cls.kind !== 'main') continue;
      let prev = null;
      for (const other of items) {
        if (other === item) break;
        if (other.cls.kind !== 'main' || other.msgKeys.length >= item.msgKeys.length) continue;
        if (other.msgKeys.every((k, i) => k === item.msgKeys[i])) prev = other;
      }
      if (prev) {
        item.conv = prev.conv;
        item.turn = prev.turn + 1;
        item.prev = prev;
        prev.next = item;
        item.newFrom = prev.msgKeys.length;
      } else {
        item.conv = { name: String.fromCharCode(65 + conversations.length), items: [] };
        conversations.push(item.conv);
        item.turn = 1;
        item.newFrom = 0;
      }
      item.conv.items.push(item);
    }
    return items;
  }

  // ===========================================================================
  // Rendering helpers
  // ===========================================================================

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // Minimal inline markdown: `code` and **bold**.
  const inline = (s) =>
    esc(s)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

  const time = (iso) => iso.slice(11, 19);
  const timeMs = (iso) => iso.slice(11, 23);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function toolNameFor(id, item) {
    const all = item.request.messages.flatMap((m) => blocksOf(m.content));
    return all.find((b) => b.type === 'tool_use' && b.id === id)?.name || 'unknown tool';
  }

  // What kind of message this is, in strip shorthand: user, assistant, tool result.
  function msgKind(msg) {
    if (msg.role === 'assistant') return 'a';
    return blocksOf(msg.content).some((b) => b.type === 'tool_result') ? 't' : 'u';
  }
  const KIND_TITLE = { u: 'User prompt', a: 'Assistant', t: 'Tool result (sent as a user message)' };

  function strip(item, big) {
    const squares = item.request.messages
      .map((m, i) => {
        const k = msgKind(m);
        const isNew = i >= item.newFrom;
        return `<span class="sq ${k}${isNew ? ' new' : ''}" title="Message ${i + 1}: ${KIND_TITLE[k]}${isNew ? ' (new)' : ''}">${k.toUpperCase()}</span>`;
      })
      .join('');
    return `<div class="strip${big ? ' big' : ''}">${squares}</div>`;
  }

  // Splits text into plain parts and <system-reminder> parts.
  function splitReminders(text) {
    const parts = [];
    const re = /<system-reminder>([\s\S]*?)<\/system-reminder>/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parts.push({ type: 'text', text: text.slice(last, m.index) });
      parts.push({ type: 'reminder', text: m[1].trim() });
      last = re.lastIndex;
    }
    if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
    return parts.filter((p) => p.type === 'reminder' || p.text.trim());
  }

  function reminderTitle(text) {
    if (/# claudeMd/.test(text)) return 'CLAUDE.md contents';
    return 'context';
  }

  function renderText(text) {
    return splitReminders(text)
      .map((p) =>
        p.type === 'reminder'
          ? `<details class="reminder block"><summary><b>&lt;system-reminder&gt;</b> · ${esc(reminderTitle(p.text))}, added by Claude Code</summary><pre>${esc(p.text)}</pre></details>`
          : `<div class="text block">${inline(p.text.trim())}</div>`
      )
      .join('');
  }

  function renderInput(input) {
    if (typeof input !== 'object' || input === null) return `<pre>${esc(String(input))}</pre>`;
    const rows = Object.entries(input)
      .map(([k, v]) => {
        const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
        return `<dt>${esc(k)}</dt><dd>${s.includes('\n') || s.length > 80 ? `<pre>${esc(s)}</pre>` : `<code>${esc(s)}</code>`}</dd>`;
      })
      .join('');
    return `<dl class="kv">${rows}</dl>`;
  }

  function renderBlock(block, item) {
    switch (block.type) {
      case 'text':
        return renderText(block.text);
      case 'thinking':
        return `<details class="thinking block"><summary>Thinking</summary><div>${esc(block.thinking)}</div></details>`;
      case 'redacted_thinking':
        return `<div class="thinking block">Redacted thinking</div>`;
      case 'tool_use':
        return `<div class="tool block">
          <div class="tool-head"><span class="kind">Tool call</span><span class="name">${esc(block.name)}</span><span class="id">${esc(block.id)}</span></div>
          <div class="tool-body">${renderInput(block.input)}</div></div>`;
      case 'tool_result': {
        const content = blocksOf(block.content).map((b) => b.text ?? JSON.stringify(b)).join('\n');
        return `<div class="tool block">
          <div class="tool-head"><span class="kind">Tool result</span><span class="name">${esc(toolNameFor(block.tool_use_id, item))}</span>${block.is_error ? '<span class="kind">error</span>' : ''}<span class="id">${esc(block.tool_use_id)}</span></div>
          <div class="tool-body"><pre class="result">${esc(content)}</pre></div></div>`;
      }
      default:
        return `<pre class="block">${esc(JSON.stringify(block, null, 2))}</pre>`;
    }
  }

  // Explains where a message came from. This is the core of the lesson.
  function originOf(msg, index, item) {
    const k = msgKind(msg);
    if (k === 'a') {
      const prev = item.prev;
      if (prev && index >= item.newFrom && normalize(msg.content) === normalize(prev.response.message.content)) {
        return `The response to <a data-go="${prev.ex.id}">#${prev.ex.id}</a>, sent back as history`;
      }
      return 'An earlier response, sent back as history';
    }
    if (k === 't') return 'Claude Code ran the tool locally and sends the output back as a user message';
    const hasReminder = blocksOf(msg.content).some((b) => b.type === 'text' && /<system-reminder>/.test(b.text));
    return hasReminder ? 'Your prompt, plus context that Claude Code added' : 'Your prompt';
  }

  function renderMessage(msg, index, item, { markNew }) {
    const isNew = index >= item.newFrom;
    const cls = [msg.role, markNew && isNew ? 'is-new' : '', markNew && !isNew ? 'is-old' : ''].join(' ');
    return `<div class="msg ${cls}">
      <div class="msg-head">
        <span class="role">${msg.role}</span>
        <span class="idx">message ${index + 1}</span>
        <span class="origin">${originOf(msg, index, item)}</span>
        ${markNew && isNew && item.turn > 1 ? '<span class="badge-new">NEW</span>' : ''}
      </div>
      ${blocksOf(msg.content).map((b) => renderBlock(b, item)).join('')}
    </div>`;
  }

  function stopReason(message) {
    const r = message.stop_reason;
    const what = {
      tool_use: 'The model wants to use a tool. Claude Code runs it and sends the result in the next request.',
      end_turn: 'The model is done. Claude Code waits for your next prompt.',
      max_tokens: 'The response hit the max_tokens limit.',
    }[r];
    return `<div class="block"><span class="stop ${esc(r)}">stop_reason: ${esc(r)}</span> <span class="hint" style="color:var(--muted);font-size:13px">${what || ''}</span></div>`;
  }

  function renderResponseMessage(item) {
    const m = item.response.message;
    const fake = { role: 'assistant', content: m.content };
    return `<div class="msg assistant">
      <div class="msg-head"><span class="role">assistant</span><span class="origin">Reassembled from the streamed response</span></div>
      ${blocksOf(fake.content).map((b) => renderBlock(b, item)).join('')}
    </div>${stopReason(m)}`;
  }

  // ===========================================================================
  // State and views
  // ===========================================================================

  const items = analyze(window.SAMPLE_CAPTURE);
  const byId = new Map(items.map((it) => [it.ex.id, it]));
  const savedPrefs = (() => { try { return JSON.parse(localStorage.getItem('sx-mock-prefs') || '{}'); } catch { return {}; } })();
  const state = {
    selected: null,
    tab: 'new',
    hideSide: !!savedPrefs.hideSide,
    systemExpanded: !!savedPrefs.systemExpanded,
    showOld: false,
    source: { kind: 'live' },
  };
  const savePrefs = () => {
    try { localStorage.setItem('sx-mock-prefs', JSON.stringify({ hideSide: state.hideSide, systemExpanded: state.systemExpanded })); } catch {}
  };

  const $list = document.getElementById('list');
  const $detail = document.getElementById('detail');

  function summary(item) {
    const newMsgs = item.request.messages.slice(item.newFrom);
    const lastNew = newMsgs[newMsgs.length - 1];
    let left = '';
    if (lastNew && msgKind(lastNew) === 't') {
      const tr = blocksOf(lastNew.content).find((b) => b.type === 'tool_result');
      left = `<span>${esc(toolNameFor(tr.tool_use_id, item))} result</span>`;
    } else if (lastNew) {
      const text = blocksOf(lastNew.content)
        .filter((b) => b.type === 'text')
        .map((b) => b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim())
        .filter(Boolean)
        .join(' ');
      left = `<span>“${esc(text)}”</span>`;
    }
    const m = item.response.message;
    const tool = m.content.find((b) => b.type === 'tool_use');
    const right = tool ? `calls ${esc(tool.name)}` : m.stop_reason === 'end_turn' ? 'replies' : esc(m.stop_reason);
    return `${left}<span class="arrow">→</span><span class="reply">${right}</span>`;
  }

  function renderList() {
    const sideCount = items.filter((it) => it.cls.kind === 'side').length;
    const visible = items.slice().reverse().filter((it) => !(state.hideSide && it.cls.kind === 'side'));
    $list.innerHTML = `
      <div class="list-head">
        <span>${plural(items.length, 'exchange')} · newest first</span>
        <label><input type="checkbox" id="hide-side" ${state.hideSide ? 'checked' : ''}> Hide ${plural(sideCount, 'side call')}</label>
      </div>
      ${visible
        .map((it) => {
          const sel = state.selected === it.ex.id ? ' selected' : '';
          if (it.cls.kind === 'side') {
            return `<button class="row side${sel}" data-id="${it.ex.id}">
              <div class="row-top"><span class="num">#${it.ex.id}</span><span class="side-chip">Side call</span><span>${esc(it.cls.label)}</span><span class="time">${time(it.ex.timestamp)}</span></div>
            </button>`;
          }
          return `<button class="row main${sel}" data-id="${it.ex.id}">
            <div class="row-top"><span class="num">#${it.ex.id}</span><span class="conv-chip">Conversation ${it.conv.name} · turn ${it.turn}</span><span class="time">${time(it.ex.timestamp)}</span></div>
            <div class="row-summary">${summary(it)}</div>
            ${strip(it, false)}
          </button>`;
        })
        .join('')}
      <div class="list-foot">${state.source.kind === 'live' ? 'Refresh the page to see new exchanges.' : `End of ${esc(state.source.file)}.`}</div>`;
  }

  function renderSource() {
    const $s = document.getElementById('source');
    if (state.source.kind === 'live') {
      $s.className = 'source';
      $s.innerHTML = `<span class="dot"></span>Capturing on <code>localhost:8787</code>`;
    } else {
      $s.className = 'source saved';
      $s.innerHTML = `<span class="dot"></span>Viewing <code>${esc(state.source.file)}</code> · <a id="back-live">Back to live</a>`;
    }
  }

  function tabsFor(item) {
    const tabs = item.cls.kind === 'main' ? [['new', 'What’s new']] : [];
    tabs.push(['request', 'Request'], ['response', 'Response'], ['raw', 'Raw']);
    return tabs;
  }

  function renderDetail() {
    const item = byId.get(state.selected);
    if (!item) {
      $detail.innerHTML = `<div class="detail-inner"><p style="color:var(--muted)">Select an exchange.</p></div>`;
      return;
    }
    const tabs = tabsFor(item);
    if (!tabs.some(([k]) => k === state.tab)) state.tab = tabs[0][0];
    const r = item.request;
    const title =
      item.cls.kind === 'main'
        ? `#${item.ex.id} · Conversation ${item.conv.name}, turn ${item.turn}`
        : `#${item.ex.id} · Side call: ${esc(item.cls.label)}`;

    let body = '';
    if (state.tab === 'new') body = viewWhatsNew(item);
    else if (state.tab === 'request') body = viewRequest(item);
    else if (state.tab === 'response') body = viewResponse(item);
    else body = viewRaw(item);

    $detail.innerHTML = `<div class="detail-inner">
      <div class="detail-head">
        <h2>${title}</h2>
        <div class="meta">
          <span><code>${esc(item.ex.method)} ${esc(item.ex.path)}</code></span>
          <span>${item.ex.status}</span>
          <span>${timeMs(item.ex.timestamp)}</span>
          <span>${(item.ex.durationMs / 1000).toFixed(1)}s</span>
          <span><code>${esc(r.model)}</code></span>
        </div>
      </div>
      <div class="tabs" role="tablist">
        ${tabs.map(([k, label]) => `<button class="tab${state.tab === k ? ' active' : ''}" data-tab="${k}" role="tab">${label}</button>`).join('')}
      </div>
      ${item.cls.kind === 'side' && state.tab !== 'raw' ? `<div class="section callout"><b>Not part of the conversation.</b> ${esc(item.cls.explain)}</div>` : ''}
      ${body}
    </div>`;
    $detail.scrollTop = 0;
    syncHash();
  }

  // --- What's new ------------------------------------------------------------

  function viewWhatsNew(item) {
    const msgs = item.request.messages;
    const n = msgs.length;
    const newCount = n - item.newFrom;
    const prev = item.prev;
    const toolCount = item.request.tools.length;
    const sysCount = systemBlocks(item.request).length;

    let lesson;
    if (!prev) {
      lesson = `<p>This is the first request in conversation ${item.conv.name}. Everything is new: the system prompt, ${plural(toolCount, 'tool definition')}, and ${plural(n, 'message')}.</p>`;
    } else {
      lesson = `<p>This request resends <b>the whole conversation</b>: ${plural(n, 'message')}. Only <b>${newCount}</b> ${newCount === 1 ? 'is' : 'are'} new since <a data-go="${prev.ex.id}" style="color:var(--accent);cursor:pointer">#${prev.ex.id}</a>.</p>`;
    }
    lesson += strip(item, true);
    lesson += `<div class="legend"><span><i style="background:var(--user)"></i>U: your prompt</span><span><i style="background:var(--assistant)"></i>A: assistant</span><span><i style="background:var(--tool)"></i>T: tool result</span><span><i style="background:var(--panel-2);border:1px solid var(--border)"></i>Resent unchanged</span></div>`;

    let unchanged = '';
    if (prev) {
      const sysSame = item.systemKey === prev.systemKey;
      const toolsSame = item.toolsKey === prev.toolsKey;
      const li = (same, text, action) =>
        `<li><span class="${same ? 'check' : 'changed'}">${same ? '✓' : '△'}</span><span>${text}</span>${action || ''}</li>`;
      unchanged = `<div class="section"><h3>Resent unchanged</h3><ul class="unchanged">
        ${li(sysSame, `System prompt (${plural(sysCount, 'block')}) ${sysSame ? `is the same as in #${prev.ex.id}` : `changed since #${prev.ex.id}`}`, `<a data-tab-go="request">View</a>`)}
        ${li(toolsSame, `${plural(toolCount, 'tool definition')} ${toolsSame ? `are the same as in #${prev.ex.id}` : `changed since #${prev.ex.id}`}`, `<a data-tab-go="request">View</a>`)}
        ${li(true, `${item.newFrom === 1 ? 'Message 1 is' : `Messages 1–${item.newFrom} are`} the same as in #${prev.ex.id}`, `<a id="toggle-old">${state.showOld ? 'Hide' : 'Show'}</a>`)}
      </ul></div>`;
    }

    const from = prev && !state.showOld ? item.newFrom : 0;
    const messages = msgs
      .slice(from)
      .map((m, i) => renderMessage(m, from + i, item, { markNew: !!prev }))
      .join('');

    const nav = `<div class="nav-turns">
      <span>${prev ? `<a data-go="${prev.ex.id}">← Turn ${prev.turn} (#${prev.ex.id})</a>` : ''}</span>
      <span>${item.next ? `<a data-go="${item.next.ex.id}">Turn ${item.next.turn} (#${item.next.ex.id}) →</a>` : ''}</span>
    </div>`;

    return `
      <div class="section lesson">${lesson}</div>
      ${unchanged}
      <div class="section"><h3>${prev ? (state.showOld ? 'All messages' : 'New in this request') : 'Messages'}</h3>${messages}</div>
      <div class="section"><h3>The model replied</h3>${renderResponseMessage(item)}
        ${item.next ? `<div class="callout" style="margin-top:10px">This reply comes back as message ${item.next.newFrom + 1} in <a data-go="${item.next.ex.id}" style="color:var(--accent);cursor:pointer">#${item.next.ex.id}</a>.</div>` : ''}
      </div>
      ${nav}`;
  }

  // --- Request ---------------------------------------------------------------

  function viewRequest(item) {
    const r = item.request;
    const known = new Set(['model', 'messages', 'system', 'tools']);
    const hints = {
      metadata: 'The user_id ends in a session ID. It might be a better way to group conversations than comparing messages.',
      stream: 'The response arrives as server-sent events. See the Response tab.',
    };
    const params = Object.entries(r)
      .filter(([k]) => !known.has(k))
      .map(([k, v]) => {
        const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<dt>${esc(k)}</dt><dd><code>${esc(val)}</code>${hints[k] ? `<div class="hint">${esc(hints[k])}</div>` : ''}</dd>`;
      })
      .join('');

    // Long system prompts are collapsed to a preview by default. Seeing the
    // prompt is part of the lesson, so the preview stays visible.
    const sys = systemBlocks(r);
    const isLong = (b) => b.text.split('\n').length > 5 || b.text.length > 600;
    const anyLong = sys.some(isLong);
    const sysHtml = sys.length
      ? sys
          .map(
            (b, i) => `<div class="sysblock${!state.systemExpanded && isLong(b) ? ' collapsed' : ''}">
              <div class="label">system[${i}]</div><pre>${esc(b.text)}</pre></div>`
          )
          .join('') +
        (anyLong
          ? `<button class="linkbtn" id="toggle-system">${state.systemExpanded ? 'Collapse system prompt' : 'Show full system prompt'}</button>`
          : '')
      : '<p style="color:var(--muted)">No system prompt.</p>';

    const tools = r.tools || [];
    const toolsHtml = tools.length
      ? `<div class="toolsdef">${tools
          .map((t) => {
            const props = t.input_schema?.properties || {};
            const req = new Set(t.input_schema?.required || []);
            const rows = Object.entries(props)
              .map(
                ([name, p]) =>
                  `<tr><td>${esc(name)}${req.has(name) ? '<span class="req">required</span>' : ''}</td><td>${esc(p.type || '')}${p.enum ? ` (${esc(p.enum.join(' | '))})` : ''}</td><td>${esc(p.description || '')}</td></tr>`
              )
              .join('');
            return `<details><summary><span class="tname">${esc(t.name)}</span><span class="tdesc">${esc(t.description.split('\n')[0])}</span></summary>
              <div class="tbody"><p class="full">${esc(t.description)}</p>
              <table class="schema"><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>${rows}</table></div></details>`;
          })
          .join('')}</div>`
      : '<p style="color:var(--muted)">No tools. Requests without tools are usually side calls.</p>';

    const messages = r.messages.map((m, i) => renderMessage(m, i, item, { markNew: item.cls.kind === 'main' && !!item.prev })).join('');

    return `
      <div class="section"><h3>Model and parameters</h3><dl class="params"><dt>model</dt><dd><code>${esc(r.model)}</code></dd>${params}</dl></div>
      <div class="section"><h3>System prompt · ${plural(sys.length, 'block')}</h3>${sysHtml}</div>
      <div class="section"><h3>Tools · ${tools.length}</h3>${toolsHtml}</div>
      <div class="section"><h3>Messages · ${r.messages.length}</h3>${messages}</div>`;
  }

  // --- Response --------------------------------------------------------------

  function viewResponse(item) {
    const resp = item.response;
    let how;
    if (resp.streamed) {
      const counts = {};
      for (const e of resp.events) counts[e.event] = (counts[e.event] || 0) + 1;
      how = `<p style="margin:0 0 10px;color:var(--muted);font-size:13.5px">Rebuilt from ${resp.events.length} server-sent events. The text and tool inputs arrive in small deltas and are joined back together.</p>
        <div class="events">${Object.entries(counts).map(([k, v]) => `<span>${esc(k)} <b>×${v}</b></span>`).join('')}</div>`;
    } else {
      how = `<p style="margin:0;color:var(--muted);font-size:13.5px">This response wasn’t streamed, so it’s shown as returned.</p>`;
    }
    return `
      <div class="section"><h3>Final message</h3>${renderResponseMessage(item)}</div>
      <div class="section"><h3>How it was rebuilt</h3>${how}</div>`;
  }

  // --- Raw -------------------------------------------------------------------

  function viewRaw(item) {
    return `<div class="raw">
      <div class="section"><h3>Request body</h3><pre>${esc(JSON.stringify(item.request, null, 2))}</pre></div>
      <div class="section"><h3>Response body</h3><pre>${esc(item.ex.responseBody)}</pre></div>
    </div>`;
  }

  // ===========================================================================
  // Save and load (not wired up)
  // ===========================================================================

  const SAVED = [
    { file: '2026-10-19T14-31-50.json', info: 'acme-weather · 6 exchanges' },
    { file: '2026-10-18T09-12-04.json', info: 'acme-weather · 23 exchanges' },
    { file: '2026-10-16T16-47-31.json', info: 'session-xray · 41 exchanges' },
  ];

  function toast(html) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = html;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  function openLoad() {
    const root = document.getElementById('modal-root');
    root.innerHTML = `<div class="modal-backdrop" id="backdrop">
      <div class="modal" role="dialog" aria-labelledby="load-title">
        <h3 id="load-title">Load a capture</h3>
        <p class="sub">Saved captures in <code>~/.session-xray/captures/</code></p>
        <ul class="captures">${SAVED.map((s) => `<li><button data-file="${esc(s.file)}"><span class="fname">${esc(s.file)}</span><span class="info">${esc(s.info)}</span></button></li>`).join('')}</ul>
        <div class="modal-actions">
          <span class="note">Mockup: every file loads the same sample data.</span>
          <button class="btn" id="choose-file">Choose file…</button>
          <button class="btn" id="cancel-load">Cancel</button>
        </div>
      </div></div>`;
  }
  const closeModal = () => (document.getElementById('modal-root').innerHTML = '');

  // ===========================================================================
  // Events
  // ===========================================================================

  function select(id) {
    state.selected = id;
    state.showOld = false;
    renderList();
    renderDetail();
  }

  // The hash holds the selected exchange and tab, for example #6/request.
  function syncHash() {
    history.replaceState(null, '', `#${state.selected}/${state.tab}`);
  }

  function render() {
    renderSource();
    renderList();
    renderDetail();
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    const row = t.closest('.row');
    if (row) return select(Number(row.dataset.id));
    const go = t.closest('[data-go]');
    if (go) return select(Number(go.dataset.go));
    const tab = t.closest('[data-tab]');
    if (tab) { state.tab = tab.dataset.tab; return renderDetail(); }
    const tabGo = t.closest('[data-tab-go]');
    if (tabGo) { state.tab = tabGo.dataset.tabGo; return renderDetail(); }
    if (t.id === 'toggle-old') { state.showOld = !state.showOld; return renderDetail(); }
    if (t.id === 'toggle-system') { state.systemExpanded = !state.systemExpanded; savePrefs(); return renderDetail(); }
    if (t.id === 'save-btn') {
      return toast(`Saved to <code>~/.session-xray/captures/2026-10-19T14-31-50.json</code> (mockup, nothing was written)`);
    }
    if (t.id === 'load-btn') return openLoad();
    if (t.id === 'cancel-load' || t.id === 'backdrop') return closeModal();
    if (t.id === 'choose-file') return toast('Would open a file picker for a .json capture (mockup)');
    const file = t.closest('[data-file]');
    if (file) {
      state.source = { kind: 'saved', file: file.dataset.file };
      closeModal();
      return render();
    }
    if (t.id === 'back-live') { state.source = { kind: 'live' }; return render(); }
  });

  document.addEventListener('change', (e) => {
    if (e.target.id === 'hide-side') {
      state.hideSide = e.target.checked;
      savePrefs();
      if (state.hideSide && byId.get(state.selected)?.cls.kind === 'side') {
        state.selected = items.filter((it) => it.cls.kind === 'main').pop()?.ex.id ?? null;
      }
      render();
    }
  });

  // Up and down arrows move through the list.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (document.getElementById('modal-root').innerHTML) return;
    const ids = [...$list.querySelectorAll('.row')].map((r) => Number(r.dataset.id));
    const i = ids.indexOf(state.selected);
    const j = e.key === 'ArrowDown' ? i + 1 : i - 1;
    if (j >= 0 && j < ids.length) {
      e.preventDefault();
      select(ids[j]);
      $list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
    }
  });

  const [hashId, hashTab] = location.hash.slice(1).split('/');
  state.selected = byId.has(Number(hashId)) ? Number(hashId) : items.filter((it) => it.cls.kind === 'main').pop().ex.id;
  if (hashTab) state.tab = hashTab;
  render();
})();
