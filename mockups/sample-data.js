// Sample capture shared by the v0 and v0.1 mockups.
//
// This is a plausible stand-in for real Claude Code traffic, written from
// memory. The overall shape follows the Messages API, but details such as the
// side calls, where CLAUDE.md content goes, and the <system-reminder> text are
// unconfirmed. Replace this with a real capture once v0 can record one.
//
// Each exchange looks like what the proxy would store: method, path,
// timestamp, status, the raw request body, and the raw response body. For
// streamed calls the response body is the SSE text exactly as it came over
// the wire, so the v0.1 mockup has to reassemble it the same way the real app
// will.

(function () {
  const MAIN_MODEL = 'claude-opus-5-5';
  const SMALL_MODEL = 'claude-haiku-5-5';
  const CWD = '/Users/dev/acme-weather';
  const USER_ID =
    'user_3f9c2a7e0b14d6c58e21f7a9b0c4d3e2f1a6b5c8d7e9f0a1b2c3d4e5f6a7b8c9_account__session_8b1e4c2a-5d7f-4e19-9a3c-6f2b0d8e1a47';

  const clone = (x) => JSON.parse(JSON.stringify(x));

  // ---------------------------------------------------------------------------
  // System prompt and tools for the main conversation
  // ---------------------------------------------------------------------------

  const SYSTEM = [
    {
      type: 'text',
      text: "You are Claude Code, Anthropic's official CLI for Claude.",
      cache_control: { type: 'ephemeral' },
    },
    {
      type: 'text',
      text: `You are an interactive CLI tool that helps users with software engineering tasks. Use the instructions below and the tools available to you to assist the user.

IMPORTANT: Assist with defensive security tasks only. Refuse to create, modify, or improve code that may be used maliciously.
IMPORTANT: You must NEVER generate or guess URLs for the user unless you are confident that the URLs are for helping the user with programming.

# Tone and style
You should be concise, direct, and to the point. Your output will be displayed on a command line interface. Your responses can use GitHub-flavored markdown for formatting, and will be rendered in a monospace font.
Only use tools to complete tasks. Never use tools like Bash or code comments as means to communicate with the user during the session.
IMPORTANT: You should minimize output tokens as much as possible while maintaining helpfulness, quality, and accuracy.

# Proactiveness
You are allowed to be proactive, but only when the user asks you to do something. Strike a balance between doing the right thing when asked, including taking actions and follow-up actions, and not surprising the user with actions you take without asking.

# Following conventions
When making changes to files, first understand the file's code conventions. Mimic code style, use existing libraries and utilities, and follow existing patterns.
- NEVER assume that a given library is available, even if it is well known. Check that this codebase already uses it first.
- Always follow security best practices. Never introduce code that exposes or logs secrets and keys.

# Doing tasks
The user will primarily request you perform software engineering tasks. This includes solving bugs, adding new functionality, refactoring code, explaining code, and more. For these tasks the following steps are recommended:
- Use the available search tools to understand the codebase and the user's query.
- Implement the solution using all tools available to you.
- Verify the solution if possible with tests. NEVER assume a specific test framework or test script. Check the README or search the codebase to determine the testing approach.

Tool results and user messages may include <system-reminder> tags. <system-reminder> tags contain useful information and reminders. They are automatically added by the system, and bear no direct relation to the specific tool results or user messages in which they appear.

# Tool usage policy
- When doing file search, prefer to use the Task tool in order to reduce context usage.
- You have the capability to call multiple tools in a single response. When multiple independent pieces of information are requested, batch your tool calls together for optimal performance.

Here is useful information about the environment you are running in:
<env>
Working directory: ${CWD}
Is directory a git repo: Yes
Platform: darwin
OS Version: Darwin 25.3.0
Today's date: 2026-10-19
</env>
You are powered by the model named Opus 5.5. The exact model ID is ${MAIN_MODEL}.

gitStatus: This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation.
Current branch: main

Main branch (you will usually use this for PRs): main

Status:
(clean)

Recent commits:
4c1d9e2 Add timeout to weather client
a87f310 Initial commit`,
      cache_control: { type: 'ephemeral' },
    },
  ];

  const TOOLS = [
    {
      name: 'Task',
      description:
        'Launch a new agent to handle complex, multi-step tasks autonomously. The agent runs with its own context window and returns a single message to you when it finishes.\n\nWhen to use the Task tool:\n- Open-ended searches that may require multiple rounds of globbing and grepping\n- Research tasks where only the conclusion matters\n\nWhen NOT to use the Task tool:\n- If you want to read a specific file path, use the Read tool instead\n- If you are searching for a specific class definition, use the Glob tool instead',
      input_schema: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'A short (3-5 word) description of the task' },
          prompt: { type: 'string', description: 'The task for the agent to perform' },
          subagent_type: { type: 'string', description: 'The type of specialized agent to use for this task' },
        },
        required: ['description', 'prompt', 'subagent_type'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Bash',
      description:
        'Executes a given bash command in a persistent shell session with optional timeout, ensuring proper handling and security measures.\n\nBefore executing the command, please follow these steps:\n1. Directory verification: if the command will create new directories or files, first use `ls` to verify the parent directory exists.\n2. Command execution: always quote file paths that contain spaces with double quotes.\n\nUsage notes:\n- The command argument is required.\n- You can specify an optional timeout in milliseconds (up to 600000ms / 10 minutes).\n- VERY IMPORTANT: You MUST avoid using search commands like `find` and `grep`. Instead use Grep, Glob, or Task to search.',
      input_schema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to execute' },
          timeout: { type: 'number', description: 'Optional timeout in milliseconds (max 600000)' },
          description: { type: 'string', description: 'Clear, concise description of what this command does in 5-10 words' },
          run_in_background: { type: 'boolean', description: 'Set to true to run this command in the background' },
        },
        required: ['command'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Glob',
      description:
        '- Fast file pattern matching tool that works with any codebase size\n- Supports glob patterns like "**/*.js" or "src/**/*.ts"\n- Returns matching file paths sorted by modification time\n- Use this tool when you need to find files by name patterns',
      input_schema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'The glob pattern to match files against' },
          path: { type: 'string', description: 'The directory to search in. Defaults to the current working directory.' },
        },
        required: ['pattern'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Grep',
      description:
        'A powerful search tool built on ripgrep.\n\nUsage:\n- ALWAYS use Grep for search tasks. NEVER invoke `grep` or `rg` as a Bash command.\n- Supports full regex syntax (for example, "log.*Error", "function\\s+\\w+")\n- Filter files with the glob parameter (for example, "*.js") or the type parameter (for example, "js", "py")\n- Output modes: "content" shows matching lines, "files_with_matches" shows only file paths (default), "count" shows match counts',
      input_schema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'The regular expression pattern to search for in file contents' },
          path: { type: 'string', description: 'File or directory to search in. Defaults to the current working directory.' },
          glob: { type: 'string', description: 'Glob pattern to filter files (for example, "*.js")' },
          output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'], description: 'Output mode' },
          '-i': { type: 'boolean', description: 'Case insensitive search' },
          '-n': { type: 'boolean', description: 'Show line numbers in output' },
        },
        required: ['pattern'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Read',
      description:
        'Reads a file from the local filesystem. You can access any file directly by using this tool.\n\nUsage:\n- The file_path parameter must be an absolute path, not a relative path\n- By default, it reads up to 2000 lines starting from the beginning of the file\n- Results are returned using cat -n format, with line numbers starting at 1\n- This tool can read images (PNG, JPG, and so on). When reading an image file the contents are presented visually.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'The absolute path to the file to read' },
          offset: { type: 'number', description: 'The line number to start reading from' },
          limit: { type: 'number', description: 'The number of lines to read' },
        },
        required: ['file_path'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Edit',
      description:
        'Performs exact string replacements in files.\n\nUsage:\n- You must use your Read tool at least once in the conversation before editing. This tool will error if you attempt an edit without reading the file.\n- When editing text from Read tool output, preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix.\n- The edit will FAIL if old_string is not unique in the file. Either provide a larger string with more surrounding context or use replace_all.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'The absolute path to the file to modify' },
          old_string: { type: 'string', description: 'The text to replace' },
          new_string: { type: 'string', description: 'The text to replace it with (must be different from old_string)' },
          replace_all: { type: 'boolean', default: false, description: 'Replace all occurences of old_string (default false)' },
        },
        required: ['file_path', 'old_string', 'new_string'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'Write',
      description:
        'Writes a file to the local filesystem.\n\nUsage:\n- This tool will overwrite the existing file if there is one at the provided path.\n- If this is an existing file, you MUST use the Read tool first to read the file\'s contents.\n- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.',
      input_schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'The absolute path to the file to write (must be absolute, not relative)' },
          content: { type: 'string', description: 'The content to write to the file' },
        },
        required: ['file_path', 'content'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'TodoWrite',
      description:
        'Use this tool to create and manage a structured task list for your current coding session. This helps you track progress, organize complex tasks, and demonstrate thoroughness to the user.\n\nUse this tool proactively for complex multi-step tasks (3 or more distinct steps). Skip it when there is only a single, straightforward task.',
      input_schema: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', minLength: 1 },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
                activeForm: { type: 'string', minLength: 1 },
              },
              required: ['content', 'status', 'activeForm'],
              additionalProperties: false,
            },
            description: 'The updated todo list',
          },
        },
        required: ['todos'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
    {
      name: 'WebFetch',
      description:
        '- Fetches content from a specified URL and processes it using an AI model\n- Takes a URL and a prompt as input\n- Fetches the URL content, converts HTML to markdown\n- Returns the model\'s response about the content\n- Use this tool when you need to retrieve and analyze web content',
      input_schema: {
        type: 'object',
        properties: {
          url: { type: 'string', format: 'uri', description: 'The URL to fetch content from' },
          prompt: { type: 'string', description: 'The prompt to run on the fetched content' },
        },
        required: ['url', 'prompt'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      },
    },
  ];

  // ---------------------------------------------------------------------------
  // Conversation content
  // ---------------------------------------------------------------------------

  const CLAUDE_MD_REMINDER = `<system-reminder>
As you answer the user's questions, you can use the following context:
# claudeMd
Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.

Contents of ${CWD}/CLAUDE.md (project instructions, checked into the codebase):

# acme-weather

A small client for the Acme Weather API.

- Run tests with \`npm test\`.
- Use ES modules. No default exports.
- Keep \`src/client.js\` free of dependencies other than the standard library.

      IMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.
</system-reminder>`;

  const FIRST_PROMPT = 'What does the retry logic in src/client.js do?';
  const SECOND_PROMPT = 'Make the max retries configurable through an option. Keep the default at 3.';

  const CLIENT_JS = `     1→const DEFAULT_TIMEOUT_MS = 10_000;
     2→
     3→class RetryableError extends Error {
     4→  constructor(status) {
     5→    super(\`Retryable HTTP status: \${status}\`);
     6→    this.status = status;
     7→  }
     8→}
     9→
    10→function isRetryable(err) {
    11→  return err instanceof RetryableError || err.name === 'TimeoutError';
    12→}
    13→
    14→const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    15→
    16→export async function fetchWithRetry(url, options = {}) {
    17→  const maxRetries = 3;
    18→  let attempt = 0;
    19→  while (true) {
    20→    try {
    21→      const res = await fetch(url, {
    22→        ...options,
    23→        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    24→      });
    25→      if (res.status >= 500 && attempt < maxRetries) {
    26→        throw new RetryableError(res.status);
    27→      }
    28→      return res;
    29→    } catch (err) {
    30→      if (attempt >= maxRetries || !isRetryable(err)) throw err;
    31→      const delay = 2 ** attempt * 250 + Math.random() * 100;
    32→      await sleep(delay);
    33→      attempt++;
    34→    }
    35→  }
    36→}
    37→`;

  const READ_TOOL_ID = 'toolu_01HxK7v3nQ2bWm9Ycd4ZpR8s';
  const EDIT_TOOL_ID = 'toolu_01Q6dF2sLk8TzVb3NwX5yJ1m';

  // Turn 1: the assistant thinks briefly, then asks to read the file.
  const TURN1_CONTENT = [
    {
      type: 'thinking',
      thinking:
        'The user wants to know how the retry logic in src/client.js works. I should read the file before explaining it.',
      signature:
        'EqQBCkgIBRABGAIiQL7rX2mKj3vQ9pZc8WfN1sHtY4uB6dA0eLgI5oRkT2wVnMxJ7yCqP3hFzS8aDbU1iOeG6lKjr9vNtQ4wYmZ1EgxH3dPq8sLk2vBn6TcaDNw4zR1yQm7Xp2Vb5iIwT9kLfJ3sH6dA8gN1qY4rU7eZ2cXbV5mO0wP3jK9tL6',
    },
    { type: 'text', text: "I'll read the client file to see how the retries work." },
    {
      type: 'tool_use',
      id: READ_TOOL_ID,
      name: 'Read',
      input: { file_path: `${CWD}/src/client.js` },
    },
  ];

  // Turn 2: with the file contents in hand, the assistant explains.
  const TURN2_CONTENT = [
    {
      type: 'text',
      text: `\`fetchWithRetry\` wraps \`fetch\` and retries failed requests up to 3 times (4 attempts in total).

**What counts as retryable** (\`isRetryable\`, line 10):
- A 5xx response. The code turns it into a \`RetryableError\` on line 26 so that it reaches the \`catch\` block.
- A timeout. Each attempt is aborted after 10 seconds by \`AbortSignal.timeout\` (line 23).

Anything else, such as a 4xx response or a DNS failure, is thrown straight away.

**Backoff** (line 31): the delay is \`2^attempt × 250ms\` plus up to 100ms of random jitter, so roughly 250ms, 500ms, then 1s.

One thing to note: on the last attempt a 5xx response is **returned**, not thrown, because the check on line 25 requires \`attempt < maxRetries\`. Callers need to check \`res.ok\` themselves.`,
    },
  ];

  // Turn 3: the user asks for a change. The assistant thinks, then edits.
  const TURN3_CONTENT = [
    {
      type: 'thinking',
      thinking:
        "The user wants maxRetries to be configurable with a default of 3. The cleanest way is to destructure it from options so it isn't passed through to fetch. CLAUDE.md says to avoid default exports and keep the file dependency-free, which this change respects. I'll edit the function signature and remove the hardcoded constant.",
      signature:
        'EpYCCkgIBRABGAIiQNk3sV8bQ1xH6mZr2PcT9fLwY0jE4uA7dG5oKiR3nWvB8tMzX1yCqS6hFpU2aDbN9iOeL4lJjr7vKtQ5wEmZ2EgyR8dTp4sLm6vBn3TcaDKw9zP2yQn5Xr8Vb1iIwH7kMfJ6sG3dA2gN9qY1rU4eZ7cXbV8mO5wP0jK3tL2xQ9sR4vB7nM1cZ6',
    },
    {
      type: 'text',
      text: "I'll add a `maxRetries` option that defaults to 3, and keep it out of the options that are passed to `fetch`.",
    },
    {
      type: 'tool_use',
      id: EDIT_TOOL_ID,
      name: 'Edit',
      input: {
        file_path: `${CWD}/src/client.js`,
        old_string: 'export async function fetchWithRetry(url, options = {}) {\n  const maxRetries = 3;\n  let attempt = 0;',
        new_string:
          'export async function fetchWithRetry(url, { maxRetries = 3, ...options } = {}) {\n  let attempt = 0;',
      },
    },
  ];

  const MSG_USER_1 = {
    role: 'user',
    content: [
      { type: 'text', text: CLAUDE_MD_REMINDER },
      { type: 'text', text: FIRST_PROMPT },
    ],
  };
  const MSG_ASSISTANT_1 = { role: 'assistant', content: TURN1_CONTENT };
  const MSG_USER_2 = {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: READ_TOOL_ID, content: CLIENT_JS }],
  };
  const MSG_ASSISTANT_2 = { role: 'assistant', content: TURN2_CONTENT };
  const MSG_USER_3 = {
    role: 'user',
    content: [{ type: 'text', text: SECOND_PROMPT }],
  };

  // Claude Code moves the prompt-cache breakpoint to the end of the newest
  // message on every request. That means earlier messages aren't byte-for-byte
  // identical between requests, which matters when matching conversations.
  function withCacheBreakpoint(messages) {
    const copy = clone(messages);
    const last = copy[copy.length - 1];
    last.content[last.content.length - 1].cache_control = { type: 'ephemeral' };
    return copy;
  }

  function mainRequest(messages) {
    return {
      model: MAIN_MODEL,
      messages: withCacheBreakpoint(messages),
      temperature: 1,
      system: clone(SYSTEM),
      tools: clone(TOOLS),
      metadata: { user_id: USER_ID },
      max_tokens: 32000,
      thinking: { type: 'enabled', budget_tokens: 10000 },
      stream: true,
    };
  }

  // ---------------------------------------------------------------------------
  // Side calls
  // ---------------------------------------------------------------------------

  const TOPIC_SYSTEM =
    "Analyze if this message indicates a new conversation topic. If it does, extract a 2-3 word title that captures the new topic. Format your response as a JSON object with two fields: 'isNewTopic' (boolean) and 'title' (string, or null if isNewTopic is false). Only include these fields, no other text.";

  function topicRequest(prompt) {
    return {
      model: SMALL_MODEL,
      max_tokens: 512,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      system: [{ type: 'text', text: TOPIC_SYSTEM }],
      temperature: 0,
      metadata: { user_id: USER_ID },
      stream: true,
    };
  }

  const QUOTA_REQUEST = {
    model: SMALL_MODEL,
    max_tokens: 1,
    messages: [{ role: 'user', content: 'quota' }],
    metadata: { user_id: USER_ID },
  };

  const QUOTA_RESPONSE = {
    id: 'msg_01Bq7nT4wXc2Lm9Rv5Kd8Hs3',
    type: 'message',
    role: 'assistant',
    model: SMALL_MODEL,
    content: [{ type: 'text', text: 'I' }],
    stop_reason: 'max_tokens',
    stop_sequence: null,
    usage: { input_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
  };

  // ---------------------------------------------------------------------------
  // SSE encoding
  // ---------------------------------------------------------------------------

  function sseEvent(type, data) {
    return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  // Splits text into small pieces, roughly the way the API streams it.
  function chunkText(text, wordsPerChunk) {
    const parts = text.split(/(\s+)/);
    const chunks = [];
    let current = '';
    let words = 0;
    for (const part of parts) {
      current += part;
      if (/\S/.test(part)) words++;
      if (words >= wordsPerChunk) {
        chunks.push(current);
        current = '';
        words = 0;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function chunkString(str, size) {
    const chunks = [];
    for (let i = 0; i < str.length; i += size) chunks.push(str.slice(i, i + size));
    return chunks;
  }

  function encodeSSE({ id, model, content, stopReason, usage }) {
    let out = sseEvent('message_start', {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: usage.input,
          cache_creation_input_tokens: usage.cacheWrite,
          cache_read_input_tokens: usage.cacheRead,
          output_tokens: 1,
        },
      },
    });

    content.forEach((block, index) => {
      if (block.type === 'text') {
        out += sseEvent('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        chunkText(block.text, 3).forEach((text, i) => {
          out += sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
          if (index === 0 && i === 0) out += sseEvent('ping', { type: 'ping' });
        });
      } else if (block.type === 'thinking') {
        out += sseEvent('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        });
        chunkText(block.thinking, 4).forEach((thinking, i) => {
          out += sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } });
          if (index === 0 && i === 0) out += sseEvent('ping', { type: 'ping' });
        });
        out += sseEvent('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'signature_delta', signature: block.signature },
        });
      } else if (block.type === 'tool_use') {
        out += sseEvent('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
        });
        out += sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: '' } });
        chunkString(JSON.stringify(block.input), 14).forEach((partial_json) => {
          out += sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } });
        });
      }
      out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
    });

    out += sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: usage.output },
    });
    out += sseEvent('message_stop', { type: 'message_stop' });
    return out;
  }

  // ---------------------------------------------------------------------------
  // The exchanges, in the order they happened
  // ---------------------------------------------------------------------------

  const PATH = '/v1/messages?beta=true';

  const exchanges = [
    {
      // Claude Code checks quota on startup with a 1-token request.
      timestamp: '2026-10-19T14:31:52.318Z',
      durationMs: 412,
      request: QUOTA_REQUEST,
      response: JSON.stringify(QUOTA_RESPONSE),
    },
    {
      // A small model decides whether the prompt starts a new topic and
      // suggests a session title.
      timestamp: '2026-10-19T14:32:10.104Z',
      durationMs: 688,
      request: topicRequest(FIRST_PROMPT),
      response: encodeSSE({
        id: 'msg_01Ka3Pq8Zr5Vn2Wt7Lx4Cj6B',
        model: SMALL_MODEL,
        content: [{ type: 'text', text: '{"isNewTopic": true, "title": "Retry logic"}' }],
        stopReason: 'end_turn',
        usage: { input: 96, cacheWrite: 0, cacheRead: 0, output: 17 },
      }),
    },
    {
      // Main conversation, turn 1: the user's first prompt.
      timestamp: '2026-10-19T14:32:10.131Z',
      durationMs: 3104,
      request: mainRequest([MSG_USER_1]),
      response: encodeSSE({
        id: 'msg_01Ve8Ds2Jn6Qp4Hy9Mb3Tk7R',
        model: MAIN_MODEL,
        content: TURN1_CONTENT,
        stopReason: 'tool_use',
        usage: { input: 4, cacheWrite: 3612, cacheRead: 0, output: 118 },
      }),
    },
    {
      // Main conversation, turn 2: the same history plus the tool result.
      timestamp: '2026-10-19T14:32:13.870Z',
      durationMs: 6235,
      request: mainRequest([MSG_USER_1, MSG_ASSISTANT_1, MSG_USER_2]),
      response: encodeSSE({
        id: 'msg_01Rw5Gc9Xm3Lb7Fz2Np8Yd4Q',
        model: MAIN_MODEL,
        content: TURN2_CONTENT,
        stopReason: 'end_turn',
        usage: { input: 4, cacheWrite: 1104, cacheRead: 3612, output: 241 },
      }),
    },
    {
      // Title check for the second prompt. It isn't a new topic.
      timestamp: '2026-10-19T14:33:02.412Z',
      durationMs: 594,
      request: topicRequest(SECOND_PROMPT),
      response: encodeSSE({
        id: 'msg_01Tn4Hd7Wq2Ks9Bv6Mc1Xp5L',
        model: SMALL_MODEL,
        content: [{ type: 'text', text: '{"isNewTopic": false, "title": null}' }],
        stopReason: 'end_turn',
        usage: { input: 101, cacheWrite: 0, cacheRead: 0, output: 13 },
      }),
    },
    {
      // Main conversation, turn 3: the whole history again, plus the new prompt.
      timestamp: '2026-10-19T14:33:02.440Z',
      durationMs: 4876,
      request: mainRequest([MSG_USER_1, MSG_ASSISTANT_1, MSG_USER_2, MSG_ASSISTANT_2, MSG_USER_3]),
      response: encodeSSE({
        id: 'msg_01Lp6Bf3Yt8Rc1Zn4Wh9Gk2S',
        model: MAIN_MODEL,
        content: TURN3_CONTENT,
        stopReason: 'tool_use',
        usage: { input: 4, cacheWrite: 342, cacheRead: 4716, output: 207 },
      }),
    },
  ].map((ex, i) => ({
    id: i + 1,
    method: 'POST',
    path: PATH,
    timestamp: ex.timestamp,
    status: 200,
    durationMs: ex.durationMs,
    // Stored as the raw text the proxy saw, not as parsed objects.
    requestBody: JSON.stringify(ex.request),
    responseBody: ex.response,
  }));

  window.SAMPLE_CAPTURE = {
    startedAt: '2026-10-19T14:31:50.000Z',
    exchanges,
  };
})();
