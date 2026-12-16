/**
 * Stdio example — run locally and connect from Claude Code / Cursor:
 *   npx tsx examples/shop-server.ts
 * Stdio is a local process: trusted, no API key needed.
 */
import { z } from "zod";
import { createMCP, tool, auditLog, rateLimit } from "../src/index.js";

export const mcp = createMCP({
  name: "my-shop",
  plugins: [auditLog(), rateLimit({ max: 60, windowMs: 60_000 })],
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
  ],
});

if (import.meta.url === `file://${process.argv[1]}`) {
  await mcp.stdio();
}
