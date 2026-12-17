/**
 * Next.js App Router example — save as app/api/mcp/route.ts
 * Set MCP_API_KEY in your environment; clients send it as
 * Authorization: Bearer <key> or x-api-key: <key>.
 */
import { z } from "zod";
import { createMCP, tool, apiKeyAuth, auditLog, rateLimit } from "greatmcp";

const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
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
  ],
});

export const POST = mcp.httpHandler();
