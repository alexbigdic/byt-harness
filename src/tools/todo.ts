import { z } from "zod";
import { parseJsonArray } from "./coerce.js";
import { defineTool } from "./types.js";

const todoSchema = z.object({
  todos: z
    .preprocess(parseJsonArray, z.array(
      z.object({
        content: z.string().min(1).describe("What needs to be done"),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    ).max(50))
    .describe("The complete todo list; it replaces the previous list"),
});

export const todoWriteTool = defineTool({
  name: "todo_write",
  description:
    "Replace the session todo list. Use it to track multi-step work; keep exactly one item in_progress.",
  readOnly: true,
  parameters: todoSchema,
  async execute(input, ctx) {
    ctx.todos.items = input.todos;
    if (input.todos.length === 0) return "Todo list cleared.";
    const lines = input.todos.map(
      (todo, index) => `${index + 1}. [${todo.status}] ${todo.content}`,
    );
    const done = input.todos.filter((todo) => todo.status === "completed").length;
    return `Todo list (${done}/${input.todos.length} completed):\n${lines.join("\n")}`;
  },
});
