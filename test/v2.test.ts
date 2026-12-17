import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createMCP,
  tool,
  resource,
  resourceTemplate,
  prompt,
  approval,
  analytics,
  auditLog,
  apiKeyAuth,
  type GreatMcpOptions,
} from "../src/index.js";

function makeShop(extra: Partial<GreatMcpOptions> = {}) {
  return createMCP({
    name: "my-shop",
    tools: [
      tool({
        name: "get_sales",
        description: "Today's sales",
        input: z.object({ date: z.string().optional() }),
        handler: async () => ({ total: 12500, currency: "ETB" }),
      }),
      tool({
        name: "issue_refund",
        description: "Sensitive refund",
        input: z.object({ orderId: z.string(), amount: z.number().positive() }),
        handler: async ({ orderId, amount }) => ({ refunded: amount, orderId }),
      }),
    ],
    resources: [
      resource({
        uri: "shop://menu",
        name: "Menu",
        description: "Menu and prices",
        mimeType: "application/json",
        handler: async () => ({ items: [{ name: "Buna", price: 60 }] }),
      }),
      resourceTemplate({
        uriTemplate: "shop://products/{id}",
        name: "Product",
        mimeType: "application/json",
        handler: async ({ id }) => ({ id, name: "Buna" }),
      }),
    ],
    prompts: [
      prompt({
        name: "daily_report",
        description: "Write daily report",
        args: z.object({ date: z.string().optional(), tone: z.string() }),
        handler: async ({ date, tone }) => [
          { role: "user" as const, content: `Report ${date ?? "today"} in ${tone} tone` },
        ],
      }),
    ],
    ...extra,
  });
}

describe("resources", () => {
  it("lists resources and templates", () => {
    const mcp = makeShop();
    expect(mcp.listResources()).toEqual([
      {
        uri: "shop://menu",
        name: "Menu",
        description: "Menu and prices",
        mimeType: "application/json",
      },
    ]);
    expect(mcp.listResourceTemplates()[0].uriTemplate).toBe("shop://products/{id}");
  });

  it("reads exact and templated resources", async () => {
    const mcp = makeShop();
    const menu = await mcp.readResource("shop://menu");
    expect((menu.contents[0] as { text: string }).text).toContain("Buna");
    const product = await mcp.readResource("shop://products/abc-1");
    expect((product.contents[0] as { text: string }).text).toContain("abc-1");
    await expect(mcp.readResource("shop://nope")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("prompts", () => {
  it("lists prompts with required/optional arguments", () => {
    const prompts = makeShop().listPrompts();
    expect(prompts[0].name).toBe("daily_report");
    expect(prompts[0].arguments).toEqual([
      { name: "date", required: false },
      { name: "tone", required: true },
    ]);
  });

  it("gets a prompt and validates arguments", async () => {
    const mcp = makeShop();
    const result = await mcp.getPrompt("daily_report", { tone: "short" });
    expect(result.messages[0].content).toEqual({
      type: "text",
      text: "Report today in short tone",
    });
    await expect(mcp.getPrompt("daily_report", {})).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(mcp.getPrompt("nope", {})).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("approval plugin", () => {
  it("allows when approver returns true, with validated input", async () => {
    const seen: unknown[] = [];
    const mcp = makeShop({
      plugins: [
        approval({
          tools: ["issue_refund"],
          approve: async (ctx) => {
            seen.push(ctx.input);
            return true;
          },
        }),
      ],
    });
    await expect(
      mcp.callTool("issue_refund", { orderId: "o1", amount: 100 }),
    ).resolves.toEqual({ refunded: 100, orderId: "o1" });
    expect(seen).toEqual([{ orderId: "o1", amount: 100 }]);
    // Non-listed tools are not gated.
    await expect(mcp.callTool("get_sales", {})).resolves.toMatchObject({ total: 12500 });
  });

  it("denies when approver returns false, and audits the denial", async () => {
    const lines: string[] = [];
    const mcp = makeShop({
      plugins: [
        approval({ tools: ["issue_refund"], approve: async () => false }),
        auditLog({ log: (l) => lines.push(l) }),
      ],
    });
    await expect(
      mcp.callTool("issue_refund", { orderId: "o1", amount: 100 }),
    ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ tool: "issue_refund", ok: false });
  });

  it("fails closed with no approver configured", async () => {
    const mcp = makeShop({ plugins: [approval({ tools: ["issue_refund"] })] });
    await expect(
      mcp.callTool("issue_refund", { orderId: "o1", amount: 100 }),
    ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
  });

  it("supports predicate matching", async () => {
    const mcp = makeShop({
      plugins: [
        approval({
          tools: (name, input) =>
            name === "issue_refund" && (input as { amount: number }).amount > 1000,
          approve: async () => false,
        }),
      ],
    });
    await expect(
      mcp.callTool("issue_refund", { orderId: "o1", amount: 50 }),
    ).resolves.toMatchObject({ refunded: 50 });
    await expect(
      mcp.callTool("issue_refund", { orderId: "o1", amount: 5000 }),
    ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
  });
});

describe("analytics plugin", () => {
  it("counts calls/errors and exposes mcp.stats() without args", async () => {
    const events: unknown[] = [];
    const mcp = makeShop({
      plugins: [
        analytics({ onEvent: (e) => events.push(e) }),
        approval({ tools: ["issue_refund"], approve: async () => false }),
      ],
    });
    await mcp.callTool("get_sales", { date: "1999-01-01" });
    await mcp.callTool("get_sales", {});
    await mcp.callTool("issue_refund", { orderId: "o1", amount: 1 }).catch(() => {});
    const stats = mcp.stats();
    expect(stats.get_sales.calls).toBe(2);
    expect(stats.get_sales.errors).toBe(0);
    expect(stats.get_sales.avgDurationMs).toBeGreaterThanOrEqual(0);
    expect(stats.issue_refund).toMatchObject({ calls: 1, errors: 1 });
    expect(JSON.stringify(events)).not.toContain("1999-01-01");
    expect(events).toHaveLength(3);
  });
});

describe("protocol over httpHandler", () => {
  it("resources/list, resources/read, prompts/list, prompts/get", async () => {
    const mcp = makeShop({ auth: apiKeyAuth({ keys: ["k"] }) });
    const handler = mcp.httpHandler();
    const post = async (id: number, method: string, params: unknown) => {
      const res = await handler(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer k",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        }),
      );
      expect(res.status).toBe(200);
      return res.text();
    };
    await post(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.0" },
    });
    expect(await post(2, "resources/list", {})).toContain("shop://menu");
    expect(await post(3, "resources/templates/list", {})).toContain("shop://products/{id}");
    expect(await post(4, "resources/read", { uri: "shop://products/xyz" })).toContain("xyz");
    expect(await post(5, "prompts/list", {})).toContain("daily_report");
    expect(
      await post(6, "prompts/get", { name: "daily_report", arguments: { tone: "short" } }),
    ).toContain("short tone");
  });
});

describe("cli", () => {
  it("greatmcp init writes starter files and refuses overwrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "greatmcp-init-"));
    const bin = join(process.cwd(), "bin/greatmcp.js");
    const out = execFileSync("node", [bin, "init", dir], { encoding: "utf8" });
    expect(out).toContain("Created");
    expect(existsSync(join(dir, "mcp-server.ts"))).toBe(true);
    expect(readFileSync(join(dir, "mcp-server.ts"), "utf8")).toContain("createMCP");
    expect(readFileSync(join(dir, ".env.example"), "utf8")).toContain("MCP_API_KEY");
    expect(() => execFileSync("node", [bin, "init", dir], { encoding: "utf8" })).toThrow();
  });
});
