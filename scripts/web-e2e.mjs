import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  const env = process.env.CHROME_BIN || process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];
  return candidates.find((candidate) => existsSync(candidate));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function startMockModel(root) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(body || "{}");
      } catch {}
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const users = messages.filter((m) => m.role === "user");
      const prompt = String(users[users.length - 1]?.content || "");
      const hasTool = messages.some((m) => m.role === "tool");
      requests.push({ prompt, hasTool, model: String(parsed.model || "") });
      const sse = (payloads) => {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        for (const payload of payloads) res.write(`data: ${JSON.stringify(payload)}\n\n`);
        res.end("data: [DONE]\n\n");
      };
      const usage = (promptTokens, completionTokens) => ({
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      });
      if (prompt.includes("Slow answer")) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "Working" } }] })}\n\n`);
        const timer = setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: " on the slow answer." } }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: usage(12, 4) })}\n\n`,
          );
          res.end("data: [DONE]\n\n");
        }, 900);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      if (prompt.includes("Please update demo.ts")) {
        if (hasTool) {
          sse([
            { choices: [{ delta: { role: "assistant", content: "Updated demo.ts." } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }], usage: usage(30, 4) },
          ]);
        } else {
          const args = JSON.stringify({
            path: "demo.ts",
            old_string: "const value = 1;",
            new_string: "const value = 2;",
          });
          sse([
            { choices: [{ delta: { role: "assistant", content: "I will update the file." } }] },
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_mock_1", type: "function", function: { name: "edit_file", arguments: args } },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: usage(20, 10) },
          ]);
        }
        return;
      }
      let reply = "Generic reply.";
      if (prompt.includes("Edited question")) reply = "Edited reply.";
      else if (prompt.includes("Original question")) reply = "Regenerated reply.";
      sse([
        { choices: [{ delta: { role: "assistant", content: reply } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: usage(10, 3) },
      ]);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, port: address.port, requests });
    });
  });
}

function writeFixtureSession(root, workspace, id, title, updatedAt, messages) {
  const dir = join(root, "sessions", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "meta.json"),
    JSON.stringify({ id, createdAt: updatedAt, updatedAt, workspace, model: "mock-model", title }, null, 2),
  );
  writeFileSync(
    join(dir, "transcript.jsonl"),
    messages.map((message) => JSON.stringify({ ts: updatedAt, message })).join("\n") + "\n",
  );
}

async function waitForHttp(url, label, timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${label}: ${url}`);
    await sleep(150);
  }
}

async function connectCdp(cdpPort, baseUrl) {
  const started = Date.now();
  for (;;) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const target = targets.find((item) => item.type === "page" && item.url.startsWith(baseUrl));
      if (target?.webSocketDebuggerUrl) return target.webSocketDebuggerUrl;
    } catch {}
    if (Date.now() - started > 15000) throw new Error("timeout waiting for Chrome page target");
    await sleep(150);
  }
}

async function run() {
  const chrome = findChrome();
  if (!chrome) throw new Error("Chrome/Chromium not found; set CHROME_BIN to run the Web E2E suite");
  if (typeof WebSocket === "undefined") throw new Error("global WebSocket is unavailable (Node 22+ required)");
  const root = mkdtempSync(join(tmpdir(), "byt-web-e2e-"));
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "docs"), { recursive: true });
  mkdirSync(join(workspace, ".byt", "commands"), { recursive: true });
  mkdirSync(join(root, "sessions"), { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(join(root, "chrome"), { recursive: true });
  writeFileSync(join(workspace, "src", "harness.ts"), "export const harness = true;\n");
  writeFileSync(join(workspace, "docs", "harness-guide.md"), "# harness guide\n");
  writeFileSync(join(workspace, "demo.ts"), "const value = 1;\n");
  writeFileSync(
    join(workspace, ".byt", "commands", "review.md"),
    "---\ndescription: Review <script>window.__cmdXss=1</script> code\n---\nReview $ARGUMENTS\n",
  );
  writeFileSync(
    join(workspace, ".byt", "commands", "rename-session.md"),
    "---\ndescription: Rename a session\n---\nSuggest a better title\n",
  );
  // Use realpath so session workspace filtering matches the server's resolved root.
  const { realpathSync } = await import("node:fs");
  const realWorkspace = realpathSync(workspace);
  writeFixtureSession(root, realWorkspace, "20261226-100000-aaaaaa", "Code review notes", "2026-12-26T10:00:00.000Z", [
    { role: "user", content: "Original question" },
    {
      role: "assistant",
      content: "Here is code:\n\n```js\nconst answer = 42;\nconsole.log(answer);\n```\n\nDone.",
    },
  ]);
  writeFixtureSession(root, realWorkspace, "20261226-110000-bbbbbb", "Newer note", "2026-12-26T11:00:00.000Z", [
    { role: "user", content: "Where to eat?" },
    { role: "assistant", content: "Anywhere." },
  ]);

  const mock = await startMockModel(root);
  const port = await freePort();
  const cdpPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverLog = [];
  const server = spawn(
    process.execPath,
    [
      join(ROOT, "dist", "cli.js"),
      "serve",
      "--port",
      String(port),
      "--model",
      "mock-model",
      "--base-url",
      `http://127.0.0.1:${mock.port}/v1`,
      "--api-key",
      "test-key",
      "--ask",
    ],
    {
      cwd: workspace,
      env: {
        ...process.env,
        BYT_CONFIG_PATH: join(root, "home", "config.json"),
        BYT_SESSIONS_DIR: join(root, "sessions"),
        BYT_PRICING: JSON.stringify({
          "mock-model": { input: 1, output: 2 },
          "alt-model": { input: 0.5, output: 1 },
        }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout.on("data", (chunk) => serverLog.push(String(chunk)));
  server.stderr.on("data", (chunk) => serverLog.push(String(chunk)));
  let chromeProcess;
  let ws;
  try {
    await waitForHttp(`${baseUrl}/api/health`, "byt server");
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.workspace, realWorkspace);
    assert.deepEqual([...health.models].sort(), ["alt-model", "mock-model"]);
    assert.deepEqual(health.pricing["mock-model"], { input: 1, output: 2 });
    chromeProcess = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${join(root, "chrome")}`,
        "--window-size=1280,1000",
        `${baseUrl}/?v=${VERSION}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const wsUrl = await connectCdp(cdpPort, baseUrl);
    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const waitFor = async (expression, label, timeoutMs = 15000) => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (await evaluate(expression)) return;
        await sleep(100);
      }
      const state = await evaluate(`({
        status: document.getElementById('status')?.textContent,
        output: document.getElementById('output')?.textContent?.slice(-400),
        active: document.querySelector('#sessions li.active')?.dataset.id || null,
        order: [...document.querySelectorAll('#sessions li')].map((li) => li.dataset.id),
        prompt: document.getElementById('prompt')?.value,
      })`);
      throw new Error(`timeout waiting for ${label}; state=${JSON.stringify(state)}`);
    };
    const clickButtonByText = (text) =>
      evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
        if (!button) return false;
        button.click();
        return true;
      })()`);
    const apiSessions = async () => (await (await fetch(`${baseUrl}/api/sessions`)).json()).sessions;
    const setPrompt = (value, cursor = value.length) =>
      evaluate(`(() => {
        const p = document.getElementById('prompt');
        p.value = ${JSON.stringify(value)};
        p.setSelectionRange(${cursor}, ${cursor});
        p.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    const pressKey = (key) =>
      evaluate(`document.getElementById('prompt').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);

    await waitFor(
      `document.getElementById('ver')?.textContent === 'web v${VERSION}' && document.getElementById('status')?.textContent === 'session 20261226-110000-bbbbbb'`,
      "boot and newest session",
    );
    const initialOrder = await evaluate("[...document.querySelectorAll('#sessions li')].map((li) => li.dataset.id)");
    assert.deepEqual(initialOrder, ["20261226-110000-bbbbbb", "20261226-100000-aaaaaa"]);

    // Pin/unpin ordering and persistence.
    await evaluate(
      "document.querySelector('#sessions li[data-id=\"20261226-100000-aaaaaa\"] button[title=\"Pin session\"]').click()",
    );
    await waitFor(
      "document.querySelector('#sessions li')?.dataset.id === '20261226-100000-aaaaaa' && document.querySelector('#sessions li[data-id=\"20261226-100000-aaaaaa\"] button[title=\"Unpin session\"]')?.textContent === '★'",
      "pin sorting",
    );
    let sessions = await apiSessions();
    assert.equal(sessions[0].id, "20261226-100000-aaaaaa");
    assert.equal(sessions[0].pinned, true);
    await evaluate(
      "document.querySelector('#sessions li[data-id=\"20261226-100000-aaaaaa\"] button[title=\"Unpin session\"]').click()",
    );
    await waitFor(
      "document.querySelector('#sessions li')?.dataset.id === '20261226-110000-bbbbbb' && !document.querySelector('#sessions li[data-id=\"20261226-100000-aaaaaa\"] button[title=\"Pin session\"]')?.classList.contains('pinned')",
      "unpin sorting",
    );

    // Open history with fenced code; copy it and check Edit/Regenerate actions.
    await evaluate("document.querySelector('#sessions li[data-id=\"20261226-100000-aaaaaa\"]').click()");
    await waitFor(
      "document.getElementById('status')?.textContent === 'session 20261226-100000-aaaaaa' && document.getElementById('output').textContent.includes('const answer = 42;')",
      "open fixture history",
    );
    assert.equal(
      await evaluate("document.querySelectorAll('#output pre.code .copy-code').length"),
      1,
    );
    await evaluate(
      "window.__copied = null; window.copyText = async (text) => { window.__copied = text; return true; }; document.querySelector('#output .copy-code').click();",
    );
    await waitFor(
      "document.getElementById('status')?.textContent === 'copied code' && document.querySelector('#output .copy-code')?.textContent === 'Copied'",
      "copy code",
    );
    assert.equal(await evaluate("window.__copied"), "const answer = 42;\nconsole.log(answer);");

    // @ / suggestions, keyboard and Esc.
    await setPrompt("/");
    await waitFor(
      "!document.getElementById('suggestions').classList.contains('hidden') && document.querySelectorAll('#suggestions .suggestion').length === 2",
      "command suggestions",
    );
    const commands = await evaluate(
      "[...document.querySelectorAll('#suggestions .suggestion')].map((el) => ({ name: el.querySelector('.sname')?.textContent, desc: el.querySelector('.sdesc')?.textContent || '' }))",
    );
    assert.deepEqual(commands.map((item) => item.name), ["/rename-session", "/review"]);
    assert.ok(commands[1].desc.includes("<script>"));
    assert.equal(await evaluate("document.querySelectorAll('#suggestions script').length"), 0);
    await pressKey("Escape");
    await waitFor("document.getElementById('suggestions').classList.contains('hidden')", "escape suggestions");
    await setPrompt("");
    await setPrompt("explain @har");
    await waitFor(
      "!document.getElementById('suggestions').classList.contains('hidden') && document.querySelectorAll('#suggestions .suggestion').length === 2",
      "file suggestions",
    );
    await pressKey("Enter");
    await waitFor("document.getElementById('suggestions').classList.contains('hidden')", "accept file suggestion");
    const acceptedFile = await evaluate("document.getElementById('prompt').value");
    assert.equal(acceptedFile, "explain @src/harness.ts ");
    await setPrompt("");
    await pressKey("Escape");

    // Edit banner cancel.
    await clickButtonByText("Edit");
    await waitFor(
      "!document.getElementById('edit-banner').classList.contains('hidden') && document.getElementById('prompt').value === 'Original question'",
      "begin edit",
    );
    await evaluate("document.getElementById('edit-cancel').click()");
    await waitFor(
      "document.getElementById('edit-banner').classList.contains('hidden') && document.getElementById('prompt').value === ''",
      "cancel edit",
    );

    // Regenerate creates a new branch.
    await clickButtonByText("Regenerate");
    await waitFor(
      "document.getElementById('status')?.textContent === 'done' && document.getElementById('output').textContent.includes('Regenerated reply.')",
      "regenerate branch",
    );
    sessions = await apiSessions();
    assert.equal(sessions.length, 3);
    const regenId = await evaluate("document.querySelector('#sessions li.active')?.dataset.id");
    const regenSession = await (await fetch(`${baseUrl}/api/sessions/${regenId}`)).json();
    assert.deepEqual(
      regenSession.messages.map((m) => `${m.role}:${m.content}`),
      ["user:Original question", "assistant:Regenerated reply."],
    );

    // Reload branch, edit the user message and resend as another branch.
    await evaluate("document.querySelector('#sessions li.active').click()");
    await waitFor(
      "document.getElementById('status')?.textContent.startsWith('session ') && document.getElementById('output').textContent.includes('Regenerated reply.') && [...document.querySelectorAll('#output .msg-btn')].some((b) => b.textContent.trim() === 'Edit')",
      "reload branch history",
    );
    await clickButtonByText("Edit");
    await waitFor(
      "!document.getElementById('edit-banner').classList.contains('hidden') && document.getElementById('prompt').value === 'Original question'",
      "begin edit on branch",
    );
    await setPrompt("Edited question");
    await evaluate("document.getElementById('send').click()");
    await waitFor(
      "document.getElementById('status')?.textContent === 'done' && document.getElementById('output').textContent.includes('Edited reply.')",
      "edited branch",
    );
    sessions = await apiSessions();
    assert.equal(sessions.length, 4);
    const editId = await evaluate("document.querySelector('#sessions li.active')?.dataset.id");
    const editSession = await (await fetch(`${baseUrl}/api/sessions/${editId}`)).json();
    assert.deepEqual(
      editSession.messages.map((m) => `${m.role}:${m.content}`),
      ["user:Edited question", "assistant:Edited reply."],
    );

    // Model selector shows pricing/capabilities and overrides the next run.
    await waitFor(
      "document.getElementById('model')?.tagName === 'SELECT' && document.querySelectorAll('#model option').length === 2 && document.getElementById('model-meta').textContent.includes('$1/$2 per 1M') && document.getElementById('model-meta').textContent.includes('ctx')",
      "model selector",
    );
    await evaluate(`(() => {
      const select = document.getElementById('model');
      select.value = 'alt-model';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      "document.getElementById('model').value === 'alt-model' && document.getElementById('model-meta').textContent.includes('$0.5/$1 per 1M') && document.getElementById('status').textContent === 'next run uses alt-model'",
      "model override",
    );

    // New session: tool approval diff, Allow, auto-title from first message.
    await evaluate("document.getElementById('new').click()");
    await waitFor(
      "document.getElementById('status')?.textContent.startsWith('session ') && document.querySelector('#sessions li.active')?.textContent.includes('web session')",
      "new session",
    );
    await setPrompt("Please update demo.ts");
    await evaluate("document.getElementById('send').click()");
    await waitFor(
      "!document.getElementById('approval').classList.contains('hidden') && !!document.querySelector('#approval .dline.add')",
      "approval diff",
    );
    assert.ok(
      (await evaluate("document.querySelector('#approval .dline.del')?.textContent")) === "-const value = 1;",
    );
    assert.ok(
      (await evaluate("document.querySelector('#approval .dline.add')?.textContent")) === "+const value = 2;",
    );
    assert.equal(readFileSync(join(workspace, "demo.ts"), "utf8"), "const value = 1;\n");
    await evaluate("[...document.querySelectorAll('#approval button')].find((b) => b.textContent === 'Allow').click()");
    await waitFor(
      "document.getElementById('status')?.textContent === 'done' && document.getElementById('output').textContent.includes('Updated demo.ts.')",
      "approved edit done",
    );
    assert.equal(readFileSync(join(workspace, "demo.ts"), "utf8"), "const value = 2;\n");
    sessions = await apiSessions();
    assert.equal(sessions.length, 5);
    const autoId = await evaluate("document.querySelector('#sessions li.active')?.dataset.id");
    await waitFor(
      `document.querySelector('#sessions li[data-id="${autoId}"] .label')?.textContent.startsWith('Please update demo.ts')`,
      "auto title reflected",
    );
    const autoSession = sessions.find((s) => s.id === autoId);
    assert.equal(autoSession?.title, "Please update demo.ts");
    await waitFor(
      "document.getElementById('status')?.textContent === 'done' && [...document.querySelectorAll('#output .msg-btn')].some((b) => b.textContent.trim() === 'Regenerate' && !b.disabled) && [...document.querySelectorAll('#output .msg-btn')].some((b) => b.textContent.trim() === 'Edit' && !b.disabled)",
      "live run message actions",
    );

    // Stop a streaming run, show the interrupt banner, then resume in place.
    await setPrompt("Slow answer");
    await evaluate("document.getElementById('send').click()");
    await waitFor(
      "document.getElementById('output').textContent.includes('Working') && document.getElementById('stop').disabled === false && document.getElementById('send').disabled === true",
      "slow run started",
    );
    assert.equal(
      await evaluate("[...document.querySelectorAll('#output .msg-btn')].every((b) => b.disabled)"),
      true,
    );
    await evaluate("document.getElementById('stop').click()");
    await waitFor(
      "document.getElementById('status')?.textContent === 'stopped by you' && document.getElementById('stop').disabled === true && document.getElementById('send').disabled === false && !document.getElementById('resume-banner').classList.contains('hidden') && document.getElementById('resume-label').textContent.includes('Interrupted run')",
      "stop and resume banner",
    );
    await evaluate("document.getElementById('resume-run').click()");
    await waitFor(
      "document.getElementById('status')?.textContent === 'done' && document.getElementById('output').textContent.includes('on the slow answer.') && document.getElementById('resume-banner').classList.contains('hidden') && [...document.querySelectorAll('#output .msg-btn')].some((b) => b.textContent.trim() === 'Regenerate' && !b.disabled)",
      "resume from Web",
    );

    // Session content search still works after the new branches.
    await evaluate(`(() => {
      const input = document.getElementById('session-search');
      input.value = 'Regenerated';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(
      "document.querySelectorAll('#sessions li').length === 1 && document.querySelector('#sessions .snippet')?.textContent.includes('Regenerated reply.')",
      "session search",
    );
    await evaluate(`(() => {
      const input = document.getElementById('session-search');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("document.querySelectorAll('#sessions li').length === 5", "clear search");

    assert.deepEqual(
      mock.requests.map((request) => request.prompt),
      [
        "Original question",
        "Edited question",
        "Please update demo.ts",
        "Please update demo.ts",
        "Slow answer",
        "Slow answer",
      ],
    );
    assert.deepEqual(
      mock.requests.map((request) => request.model),
      ["mock-model", "mock-model", "alt-model", "alt-model", "alt-model", "alt-model"],
    );
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: VERSION,
          checks: [
            "boot-version",
            "session-order",
            "pin-unpin",
            "copy-code",
            "suggestions",
            "edit-cancel",
            "regenerate-branch",
            "edit-branch",
            "model-select",
            "approval-diff-allow",
            "auto-title",
            "live-message-actions",
            "stop-and-resume",
            "session-search",
          ],
          sessions: sessions.length,
        },
        null,
        2,
      ),
    );
  } finally {
    try {
      ws?.close();
    } catch {}
    if (chromeProcess && chromeProcess.exitCode === null) chromeProcess.kill("SIGKILL");
    if (server.exitCode === null) server.kill("SIGKILL");
    mock.server.closeAllConnections?.();
    await new Promise((resolve) => mock.server.close(() => resolve()));
    await sleep(200);
    rmSync(root, { recursive: true, force: true });
    if (server.exitCode && server.exitCode !== 0 && serverLog.length > 0) {
      console.error(serverLog.join("").slice(-2000));
    }
  }
}

run().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
