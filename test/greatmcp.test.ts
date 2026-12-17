import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createMCP,
  tool,
  apiKeyAuth,
  auditLog,
  rateLimit,
  GreatMcpError,
  type GreatMcpOptions,
} from "../src/index.js";

function makeShop(extra: Partial<GreatMcpOptions> = {}) {
  const opts: GreatMcpOptions = {
    name: "my-shop",
    tools: [
      tool({
        name: "get_sales",
        description: "Today's sales",
        input: z.object({ date: z.string().optional() }),
        handler: async ({ date }) => ({ total: 12500, currency: "ETB", date }),
      }),
      tool({
        name: "boom",
        description: "Always fails",
        input: z.object({}),
        handler: async () => {
          throw new Error("database unavailable");
        },
      }),
    ],
  };
  return createMCP({ ...opts, ...extra });
}

describe("tool registration & listing", () => {
  it("lists tools with JSON Schema inputs", () => {
    const tools = makeShop().listTools();
    expect(tools.map((t) => t.name)).toEqual(["get_sales", "boom"]);
    expect(tools[0].inputSchema).toMatchObject({ type: "object" });
    expect(JSON.stringify(tools[0].inputSchema)).toContain("date");
  });

  it("rejects duplicate tool names", () => {
    const t = tool({
      name: "dup",
      description: "x",
      input: z.object({}),
      handler: async () => 1,
    });
    expect(() => createMCP({ name: "x", tools: [t, t] })).toThrow(/Duplicate/);
  });
});

describe("dispatch", () => {
  it("calls a tool successfully", async () => {
    const result = await makeShop().callTool("get_sales", { date: "2026-12-16" });
    expect(result).toEqual({ total: 12500, currency: "ETB", date: "2026-12-16" });
  });

  it("validation failure is a clear VALIDATION error", async () => {
    await expect(makeShop().callTool("get_sales", { date: 42 })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("unknown tool is NOT_FOUND", async () => {
    await expect(makeShop().callTool("nope", {})).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("handler errors become TOOL_ERROR, not crashes", async () => {
    const err = (await makeShop()
      .callTool("boom", {})
      .catch((e: unknown) => e)) as GreatMcpError;
    expect(err).toBeInstanceOf(GreatMcpError);
    expect(err.code).toBe("TOOL_ERROR");
    expect(err.message).toContain("database unavailable");
  });
});

describe("auth", () => {
  const auth = apiKeyAuth({ keys: ["test-secret-key"] });

  it("accepts Bearer and x-api-key, rejects wrong/missing", () => {
    expect(
      auth.authenticate(
        new Request("http://x", { headers: { authorization: "Bearer test-secret-key" } }),
      ),
    ).toBe("api-key-0");
    expect(
      auth.authenticate(
        new Request("http://x", { headers: { "x-api-key": "test-secret-key" } }),
      ),
    ).toBe("api-key-0");
    expect(
      auth.authenticate(
        new Request("http://x", { headers: { authorization: "Bearer wrong" } }),
      ),
    ).toBeNull();
    expect(auth.authenticate(new Request("http://x"))).toBeNull();
  });

  it("httpHandler returns 401 without a key", async () => {
    const mcp = makeShop({ auth });
    const res = await mcp.httpHandler()(
      new Request("http://localhost/api/mcp", { method: "POST", body: "{}" }),
    );
    expect(res.status).toBe(401);
  });
});

describe("plugins", () => {
  it("rate limit rejects after max calls", async () => {
    const mcp = makeShop({ plugins: [rateLimit({ max: 2, windowMs: 60_000 })] });
    await mcp.callTool("get_sales", {});
    await mcp.callTool("get_sales", {});
    await expect(mcp.callTool("get_sales", {})).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("audit log records outcome without args or secrets", async () => {
    const lines: string[] = [];
    const mcp = makeShop({ plugins: [auditLog({ log: (l) => lines.push(l) })] });
    await mcp.callTool("get_sales", { date: "1999-01-01" });
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]);
    expect(entry).toMatchObject({ tool: "get_sales", ok: true });
    expect(lines[0]).not.toContain("1999-01-01");
  });
});

describe("http transport (SDK-delegated, stateless JSON)", () => {
  it("initialize + tools/list + tools/call over httpHandler", async () => {
    const mcp = makeShop({ auth: apiKeyAuth({ keys: ["k"] }) });
    const handler = mcp.httpHandler();
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer k",
    };
    const post = (body: unknown) =>
      handler(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );

    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.0" },
      },
    });
    expect(init.status).toBe(200);

    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("get_sales");

    const call = await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_sales", arguments: { date: "2026-12-16" } },
    });
    expect(call.status).toBe(200);
    expect(await call.text()).toContain("12500");
  });
});
