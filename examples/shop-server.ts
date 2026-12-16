/**
 * Stdio example — run locally and connect from Claude Code / Cursor:
 *   npx tsx examples/shop-server.ts
 * Stdio is a local process: trusted, no API key needed.
 * Demonstrates tools + resource + resource template + prompt +
 * approval-gated sensitive tool + analytics.
 */
import { z } from "zod";
import {
  createMCP,
  tool,
  resource,
  resourceTemplate,
  prompt,
  auditLog,
  rateLimit,
  approval,
  analytics,
} from "../src/index.js";

export const mcp = createMCP({
  name: "my-shop",
  plugins: [
    auditLog(),
    rateLimit({ max: 60, windowMs: 60_000 }),
    analytics(),
    approval({
      tools: ["issue_refund"],
      // Replace with a real human check (dashboard, Telegram tap, etc.).
      // Returning false denies; omitting approve also denies (fail closed).
      approve: async ({ input }) => {
        console.error("Approval requested:", JSON.stringify(input));
        return false;
      },
    }),
  ],
  tools: [
    tool({
      name: "get_sales",
      description: "Today's sales total",
      input: z.object({ date: z.string().optional() }),
      handler: async ({ date }) => ({
        total: 12500,
        currency: "ETB",
        date: date ?? new Date().toISOString().slice(0, 10),
      }),
    }),
    tool({
      name: "get_stock",
      description: "Stock level for a product",
      input: z.object({ product: z.string().min(1) }),
      handler: async ({ product }) => ({ product, inStock: 42 }),
    }),
    tool({
      name: "issue_refund",
      description: "Sensitive: issue a refund (requires approval)",
      input: z.object({ orderId: z.string(), amount: z.number().positive() }),
      handler: async ({ orderId, amount }) => ({ refunded: amount, orderId }),
    }),
  ],
  resources: [
    resource({
      uri: "shop://menu",
      name: "Menu",
      description: "Current menu and prices",
      mimeType: "application/json",
      handler: async () => ({ items: [{ name: "Buna", price: 60, currency: "ETB" }] }),
    }),
    resourceTemplate({
      uriTemplate: "shop://products/{id}",
      name: "Product",
      description: "One product by id",
      mimeType: "application/json",
      handler: async ({ id }) => ({ id, name: "Buna", price: 60, currency: "ETB" }),
    }),
  ],
  prompts: [
    prompt({
      name: "daily_report",
      description: "Write today's shop report",
      args: z.object({ date: z.string().optional() }),
      handler: async ({ date }) =>
        `Use get_sales${date ? ` for ${date}` : ""} and shop://menu to write a short daily shop report.`,
    }),
  ],
});

if (import.meta.url === `file://${process.argv[1]}`) {
  await mcp.stdio();
}
