#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { HELP, parseArgs } from "./args.js";
import {
  ConfigError,
  loadConfig,
  requireApiKeyForRemote,
} from "./config.js";
import { OpenAIProvider } from "./providers/openai.js";
import type { ChatMessage } from "./providers/types.js";

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.kind === "error") {
    process.stderr.write(`byt: ${parsed.message}\nTry 'byt --help'.\n`);
    return 2;
  }
  if (parsed.kind === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (parsed.kind === "version") {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }

  let config;
  try {
    config = loadConfig({ overrides: parsed.overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 1;
  }

  const prompt = parsed.prompt ?? (process.stdin.isTTY ? undefined : await readStdin());
  if (prompt === undefined || prompt.trim() === "") {
    process.stderr.write("byt: no prompt given.\nTry 'byt \"say hi\"' or 'byt --help'.\n");
    return 2;
  }

  const provider = new OpenAIProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey });
  const controller = new AbortController();
  const removeSigint = installSigint(controller, !parsed.print);

  const messages: ChatMessage[] = [
    { role: "system", content: config.systemPrompt },
    { role: "user", content: prompt },
  ];

  let wroteText = false;
  let endsWithNewline = true;
  try {
    for await (const event of provider.stream({
      model: config.model,
      messages,
      maxTokens: config.maxTokens,
      temperature: config.temperature,
      signal: controller.signal,
    })) {
      if (event.type === "text_delta") {
        process.stdout.write(event.text);
        wroteText = true;
        endsWithNewline = event.text.endsWith("\n");
      } else if (event.type === "error") {
        if (event.error.name === "AbortError") {
          process.stderr.write("byt: aborted\n");
          return 130;
        }
        process.stderr.write(`byt: ${messageOf(event.error)}\n`);
        return 1;
      }
    }
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 1;
  } finally {
    removeSigint();
    if (wroteText && !endsWithNewline) process.stdout.write("\n");
  }
  return 0;
}

function installSigint(controller: AbortController, interactive: boolean): () => void {
  let presses = 0;
  const handler = (): void => {
    presses += 1;
    if (presses === 1) {
      controller.abort();
      if (interactive) {
        process.stderr.write("\nAborting… press Ctrl-C again to force quit.\n");
      }
    } else {
      process.exit(130);
    }
  };
  process.on("SIGINT", handler);
  return () => process.off("SIGINT", handler);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function messageOf(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    process.exitCode = 1;
  });
