import type { Usage } from "./providers/types.js";

/** Price in USD per 1M tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}

export type PricingTable = Record<string, ModelPrice>;

const MAX_ENTRIES = 100;
const MAX_PRICE = 100_000;

/** Validate a pricing table from config or BYT_PRICING. */
export function parsePricing(value: unknown): PricingTable | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("pricing must be an object of model -> {input, output}");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_ENTRIES) throw new Error(`pricing supports at most ${MAX_ENTRIES} models`);
  const table: PricingTable = {};
  for (const [model, price] of entries) {
    if (model.trim() === "" || model.length > 200) throw new Error("pricing model names must be 1-200 chars");
    if (typeof price !== "object" || price === null || Array.isArray(price)) {
      throw new Error(`pricing.${model} must be {input, output}`);
    }
    const { input, output } = price as { input?: unknown; output?: unknown };
    for (const [name, amount] of [["input", input], ["output", output]] as const) {
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > MAX_PRICE) {
        throw new Error(`pricing.${model}.${name} must be a number between 0 and ${MAX_PRICE}`);
      }
    }
    table[model] = { input: input as number, output: output as number };
  }
  return table;
}

/** Exact model match, then the longest matching prefix (e.g. "gpt-5" for "gpt-5.1"). */
export function priceForModel(table: PricingTable | undefined, model: string): ModelPrice | undefined {
  if (!table) return undefined;
  if (table[model]) return table[model];
  let best: { key: string; price: ModelPrice } | undefined;
  for (const [key, price] of Object.entries(table)) {
    if (model.startsWith(key) && (best === undefined || key.length > best.key.length)) {
      best = { key, price };
    }
  }
  return best?.price;
}

/** Estimated USD cost for one usage record, or undefined without pricing. */
export function costOf(
  usage: Usage | null | undefined,
  model: string,
  table: PricingTable | undefined,
): number | undefined {
  if (!usage) return undefined;
  const price = priceForModel(table, model);
  if (!price) return undefined;
  const cost =
    (usage.promptTokens / 1_000_000) * price.input +
    (usage.completionTokens / 1_000_000) * price.output;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export function formatCost(usd: number | undefined): string {
  if (usd === undefined) return "";
  if (usd === 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 1) return `$${usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${usd.toFixed(2)}`;
}
