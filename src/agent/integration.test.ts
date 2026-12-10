import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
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
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json" },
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
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json" },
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
      { BYT_CONFIG_PATH: "/nonexistent/byt-config.json" },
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
