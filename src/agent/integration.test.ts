import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { replayTrace } from "../session/replay.js";
import { SessionStore } from "../session/store.js";
import { createTempWorkspace } from "../test-helpers.js";

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdin.end();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

function sse(res: import("node:http").ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
}

test("CLI runs a full tool-calling turn against an OpenAI-compatible server", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (requests.length === 1) {
        sse(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: "printf hello > made.txt" }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        sse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        sse(res, { choices: [{ delta: { content: "done from model" }, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--yolo",
        "-p",
        "-C",
        temp.root,
        "write a file",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /done from model/);
    assert.equal(await readFile(join(temp.root, "made.txt"), "utf8"), "hello");
    assert.equal(requests.length, 2);
    const secondMessages = requests[1]!.messages as Array<Record<string, unknown>>;
    assert.ok(secondMessages.some((message) => message.role === "tool"));
    assert.ok(
      secondMessages.some(
        (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
      ),
    );
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("CLI resumes an interrupted run in place without adding a user turn", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      if (requests.length === 1) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("bad request");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, { choices: [{ delta: { content: "resumed from checkpoint" }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const env = {
      BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      BYT_SESSIONS_DIR: join(temp.root, ".sessions"),
    };
    const baseArgs = [
      "--base-url",
      `http://127.0.0.1:${port}/v1`,
      "--api-key",
      "test-key",
      "--yolo",
      "-p",
      "-C",
      temp.root,
    ];
    const first = await runCli([...baseArgs, "finish this task"], env);
    assert.equal(first.code, 1, first.stderr);
    assert.match(first.stderr, /400|bad request/);

    const store = new SessionStore(join(temp.root, ".sessions"));
    const latest = await store.latest();
    assert.ok(latest, "session was not created");
    const interrupted = await store.loadRunState(latest.id);
    assert.equal(interrupted?.status, "interrupted");
    assert.equal(interrupted?.prompt, "finish this task");

    const resumed = await runCli([...baseArgs, "--resume", latest.id], env);
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.match(resumed.stdout, /resumed from checkpoint/);
    assert.equal(requests.length, 2);
    const resumeMessages = requests[1]!.messages as Array<Record<string, unknown>>;
    const userMessages = resumeMessages.filter((message) => message.role === "user");
    assert.equal(userMessages.length, 1);
    assert.match(String(userMessages[0]?.content), /finish this task/);
    assert.equal(await store.loadRunState(latest.id), null);
    const loaded = await store.load(latest.id);
    assert.equal(loaded.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(loaded.messages.at(-1)?.content, "resumed from checkpoint");

    const again = await runCli([...baseArgs, "--resume", latest.id], env);
    assert.equal(again.code, 2);
    assert.match(again.stderr, /no interrupted run to resume/);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("CLI denies writes without approval in print mode", async () => {
  const temp = await createTempWorkspace();
  let turn = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      turn += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (turn === 1) {
        sse(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "write_file",
                      arguments: JSON.stringify({ path: "blocked.txt", content: "x" }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        sse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        sse(res, { choices: [{ delta: { content: "write was blocked" }, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "-p",
        "-C",
        temp.root,
        "try to write",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /permission denied/);
    assert.match(result.stdout, /write was blocked/);
    await assert.rejects(access(join(temp.root, "blocked.txt")));
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("CLI fixes a failing fixture test and verifies it", async () => {
  const temp = await createTempWorkspace();
  await writeFile(
    join(temp.root, "add.js"),
    "exports.add = (a, b) => a - b;\n",
  );
  await writeFile(
    join(temp.root, "test.js"),
    [
      'const assert = require("node:assert");',
      'const { add } = require("./add");',
      "assert.equal(add(2, 3), 5);",
      'console.log("ok");',
      "",
    ].join("\n"),
  );

  const turns: unknown[][] = [
    [
      {
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ path: "add.js" }),
            },
          },
        ],
      },
    ],
    [
      {
        tool_calls: [
          {
            index: 0,
            id: "call_2",
            type: "function",
            function: {
              name: "edit_file",
              arguments: JSON.stringify({
                path: "add.js",
                old_string: "a - b",
                new_string: "a + b",
              }),
            },
          },
        ],
      },
    ],
    [
      {
        tool_calls: [
          {
            index: 0,
            id: "call_3",
            type: "function",
            function: {
              name: "run_command",
              arguments: JSON.stringify({ command: "node test.js" }),
            },
          },
        ],
      },
    ],
    [{ content: "Fixed and verified." }],
  ];

  let turn = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const script = turns[Math.min(turn, turns.length - 1)]!;
      turn += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const first = script[0] as Record<string, unknown>;
      if (first.tool_calls) {
        sse(res, { choices: [{ delta: first, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        sse(res, { choices: [{ delta: first, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--yolo",
        "-p",
        "-C",
        temp.root,
        "fix the failing test",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Fixed and verified/);
    assert.match(await readFile(join(temp.root, "add.js"), "utf8"), /a \+ b/);
    assert.ok(turn >= 4);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("persists a session and resumes it with prior messages", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const text = requests.length === 1 ? "alpha noted" : "beta noted";
      sse(res, { choices: [{ delta: { content: text }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const env = {
      BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      BYT_SESSIONS_DIR: join(temp.root, ".sessions"),
    };
    const baseArgs = [
      "--base-url",
      `http://127.0.0.1:${port}/v1`,
      "--api-key",
      "test-key",
      "--yolo",
      "-p",
      "-C",
      temp.root,
    ];
    const first = await runCli([...baseArgs, "remember alpha"], env);
    assert.equal(first.code, 0, first.stderr);

    const store = new SessionStore(join(temp.root, ".sessions"));
    const latest = await store.latest();
    assert.ok(latest, "session was not created");
    let replayed = "";
    await replayTrace(join(store.dir(latest.id), "trace.jsonl"), (text) => {
      replayed += text;
    });
    assert.match(replayed, /alpha noted/);

    const second = await runCli([...baseArgs, "--resume", latest.id, "what did I say?"], env);
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /beta noted/);
    const secondMessages = requests[1]!.messages as Array<Record<string, unknown>>;
    assert.ok(secondMessages.some((message) => message.content === "remember alpha"));
    assert.ok(secondMessages.some((message) => message.content === "alpha noted"));
    assert.ok(secondMessages.some((message) => message.content === "what did I say?"));
    const loaded = await store.load(latest.id);
    assert.equal(loaded.messages.length, 4);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("resumes after the CLI is killed mid-run", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (requests.length === 1) {
        res.write(": waiting\n\n");
      } else {
        sse(res, { choices: [{ delta: { content: "resumed after kill" }, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        res.write("data: [DONE]\n\n");
        res.end();
      }
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const env = {
      BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      BYT_SESSIONS_DIR: join(temp.root, ".sessions"),
    };
    const baseArgs = [
      "--base-url",
      `http://127.0.0.1:${port}/v1`,
      "--api-key",
      "test-key",
      "--yolo",
      "-p",
      "-C",
      temp.root,
    ];
    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...baseArgs, "long task"], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: "ignore",
    });
    const store = new SessionStore(join(temp.root, ".sessions"));
    const deadline = Date.now() + 5_000;
    let sessionId: string | undefined;
    while (Date.now() < deadline) {
      const meta = await store.latest();
      if (meta && requests.length >= 1) {
        const loaded = await store.load(meta.id);
        if (loaded.messages.some((message) => message.content === "long task")) {
          sessionId = meta.id;
          break;
        }
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    assert.ok(sessionId, "session was not created before the deadline");
    child.kill("SIGKILL");
    await new Promise<void>((resolvePromise) => child.on("close", () => resolvePromise()));

    const second = await runCli([...baseArgs, "--resume", sessionId, "continue"], env);
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /resumed after kill/);
    const secondMessages = requests[1]!.messages as Array<Record<string, unknown>>;
    assert.ok(secondMessages.some((message) => message.content === "long task"));
    assert.ok(secondMessages.some((message) => message.content === "continue"));
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("--continue resumes the latest session for the workspace", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const answer = requests.length === 1 ? "first answer" : "second answer";
      sse(res, { choices: [{ delta: { content: answer }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const env = {
      BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      BYT_SESSIONS_DIR: join(temp.root, ".sessions"),
    };
    const baseArgs = [
      "--base-url",
      `http://127.0.0.1:${port}/v1`,
      "--api-key",
      "test-key",
      "--yolo",
      "-p",
      "-C",
      temp.root,
    ];
    const first = await runCli([...baseArgs, "first task"], env);
    assert.equal(first.code, 0, first.stderr);
    const second = await runCli([...baseArgs, "--continue", "second task"], env);
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /second answer/);
    assert.equal(requests.length, 2);
    const messages = requests[1]!.messages as Array<Record<string, unknown>>;
    assert.ok(messages.some((message) => message.content === "first task"));
    assert.ok(messages.some((message) => message.content === "first answer"));
    assert.ok(messages.some((message) => message.content === "second task"));
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("--plan denies writes and leaves the workspace unchanged", async () => {
  const temp = await createTempWorkspace();
  let turn = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      turn += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (turn === 1) {
        sse(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_plan",
                    type: "function",
                    function: {
                      name: "write_file",
                      arguments: JSON.stringify({ path: "blocked.txt", content: "x" }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        sse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        sse(res, { choices: [{ delta: { content: "plan complete" }, finish_reason: null }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--plan",
        "-p",
        "-C",
        temp.root,
        "plan only",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /plan complete/);
    assert.match(result.stderr, /plan mode/);
    await assert.rejects(() => access(join(temp.root, "blocked.txt")));
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("--json emits one machine-readable result", async () => {
  const temp = await createTempWorkspace();
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, { choices: [{ delta: { content: "json answer" }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--json",
        "-p",
        "-C",
        temp.root,
        "hi",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.text, "json answer");
    assert.equal(typeof payload.session, "string");
    assert.equal(payload.error, null);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("CLI expands a custom command before calling the model", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, { choices: [{ delta: { content: "reviewed" }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const commandsDir = join(temp.root, ".byt", "commands");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(commandsDir, { recursive: true });
    await writeFile(
      join(commandsDir, "review.md"),
      "---\ndescription: Review code\n---\nReview $ARGUMENTS for bugs and report the file names.",
    );
    const env = {
      BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      BYT_SESSIONS_DIR: join(temp.root, ".sessions"),
    };
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--yolo",
        "-p",
        "-C",
        temp.root,
        "/review src/a.ts",
      ],
      env,
    );
    assert.equal(result.code, 0, result.stderr);
    const messages = requests[0]!.messages as Array<{ role: string; content: string }>;
    const user = messages.find((message) => message.role === "user")!;
    assert.equal(user.content, "Review src/a.ts for bugs and report the file names.");
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("CLI inlines @file mentions before calling the model", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, { choices: [{ delta: { content: "ok" }, finish_reason: null }] });
      sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    await writeFile(join(temp.root, "notes.md"), "# Notes\n\n- first item\n");
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--yolo",
        "-p",
        "-C",
        temp.root,
        "Summarize @notes.md",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );
    assert.equal(result.code, 0, result.stderr);
    const messages = requests[0]!.messages as Array<{ role: string; content: string }>;
    const user = messages.find((message) => message.role === "user")!;
    assert.match(user.content, /Summarize @notes\.md/);
    assert.match(user.content, /<referenced_file path="notes\.md">\n# Notes\n\n- first item\n<\/referenced_file>/);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});

test("--jsonl streams one JSON event per line with a final summary", async () => {
  const temp = await createTempWorkspace();
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (requests.length === 1) {
        sse(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "list_dir", arguments: JSON.stringify({ path: "." }) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        sse(res, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        sse(res, { choices: [{ delta: { content: "all done" }, finish_reason: null }] });
        sse(res, {
          choices: [],
          usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
        });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  try {
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address() as AddressInfo;
    const result = await runCli(
      [
        "--base-url",
        `http://127.0.0.1:${port}/v1`,
        "--api-key",
        "test-key",
        "--yolo",
        "--jsonl",
        "-C",
        temp.root,
        "list files",
      ],
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json", BYT_SESSIONS_DIR: join(temp.root, ".sessions") },
    );
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
    const types = lines.map((line) => line.type);
    assert.equal(types[0], "start");
    assert.equal(types.at(-1), "summary");
    assert.ok(types.includes("tool_start"), types.join(","));
    assert.ok(types.includes("tool_result"), types.join(","));
    const text = lines.filter((line) => line.type === "text_delta").map((line) => line.text).join("");
    assert.equal(text, "all done");
    const summary = lines.at(-1)!;
    assert.equal(summary.ok, true);
    assert.equal(typeof summary.session, "string");
    assert.deepEqual(summary.usage, { promptTokens: 11, completionTokens: 4, totalTokens: 15 });
    assert.equal(summary.error, null);
    // Every line is JSON, so no raw assistant text leaks into the stream.
    assert.doesNotMatch(result.stdout, /^all done$/m);
  } finally {
    await closeServer(server);
    await temp.cleanup();
  }
});
