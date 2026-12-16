/**
 * Conformance-style protocol tests through httpHandler (stateless streamable
 * HTTP). These mirror the shapes MCP clients send; they are not the official
 * MCP conformance suite.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  createMCP,
  tool,
  resource,
  prompt,
  apiKeyAuth,
} from "../src/index.js";

function build() {
  return createMCP({
    name: "conformance-shop",
    auth: apiKeyAuth({ keys: ["test-key"] }),
    tools: [
      tool({
        name: "get_sales",
        description: "Today's sales",
        input: z.object({ date: z.string().optional() }),
        handler: ({ date }) => ({ total: 12500, currency: "ETB", date: date ?? "today" }),
      }),
    ],
    resources: [
      resource({
        uri: "shop://menu",
        name: "Menu",
        mimeType: "text/plain",
        handler: () => "Buna 50",
      }),
    ],
    prompts: [
      prompt({
        name: "daily_report",
        description: "Daily report prompt",
        args: z.object({ date: z.string() }),
        handler: ({ date }) => `Report for ${date}`,
      }),
    ],
  });
}

async function rpc(
  handler: (req: Request) => Promise<Response>,
  body: unknown,
  opts: { key?: string; raw?: string } = {},
) {
  const res = await handler(
    new Request("https://mcp.example.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(opts.key === undefined
          ? { authorization: "Bearer test-key" }
          : opts.key
            ? { authorization: `Bearer ${opts.key}` }
            : {}),
      },
      body: opts.raw ?? JSON.stringify(body),
    }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, json, text };
}

const msg = (method: string, params?: unknown, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params !== undefined ? { params } : {}),
});

describe("protocol conformance (httpHandler)", () => {
  const handler = build().httpHandler();

  it("initialize handshake returns server info + capabilities", async () => {
    const { status, json } = await rpc(
      handler,
      msg("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      }),
    );
    expect(status).toBe(200);
    expect(json.result.serverInfo.name).toBe("conformance-shop");
    expect(json.result.capabilities.tools).toBeDefined();
    expect(json.result.capabilities.resources).toBeDefined();
    expect(json.result.capabilities.prompts).toBeDefined();
  });

  it("tools/list and tools/call", async () => {
    const list = await rpc(handler, msg("tools/list"));
    expect(list.json.result.tools.map((t: any) => t.name)).toContain("get_sales");
    expect(list.json.result.tools[0].inputSchema.type).toBe("object");
    const call = await rpc(
      handler,
      msg("tools/call", { name: "get_sales", arguments: {} }),
    );
    expect(call.json.result.structuredContent.total).toBe(12500);
  });

  it("resources/list + read, prompts/list + get", async () => {
    const resources = await rpc(handler, msg("resources/list"));
    expect(resources.json.result.resources[0].uri).toBe("shop://menu");
    const read = await rpc(handler, msg("resources/read", { uri: "shop://menu" }));
    expect(read.json.result.contents[0].text).toContain("Buna");
    const prompts = await rpc(handler, msg("prompts/list"));
    expect(prompts.json.result.prompts[0].name).toBe("daily_report");
    const got = await rpc(
      handler,
      msg("prompts/get", { name: "daily_report", arguments: { date: "2026-12-16" } }),
    );
    expect(got.json.result.messages[0].content.text).toContain("2026-12-16");
  });

  it("unknown tool is a tool error; unknown method is JSON-RPC error", async () => {
    const unknownTool = await rpc(
      handler,
      msg("tools/call", { name: "nope", arguments: {} }),
    );
    expect(unknownTool.json.result.isError).toBe(true);
    const unknownMethod = await rpc(handler, msg("bogus/method"));
    expect(unknownMethod.json.error).toBeDefined();
    expect(typeof unknownMethod.json.error.code).toBe("number");
  });

  it("validation failure is a tool error with field detail", async () => {
    const bad = await rpc(
      handler,
      msg("tools/call", { name: "get_sales", arguments: { date: 42 } }),
    );
    expect(bad.json.result.isError).toBe(true);
    expect(bad.json.result.content[0].text).toMatch(/date/);
  });

  it("missing/wrong API key returns 401 before dispatch", async () => {
    expect((await rpc(handler, msg("tools/list"), { key: "" })).status).toBe(401);
    expect((await rpc(handler, msg("tools/list"), { key: "wrong" })).status).toBe(401);
  });

  it("invalid JSON body is rejected, not a crash", async () => {
    const { status } = await rpc(handler, null, { raw: "{not json" });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
  });
});
