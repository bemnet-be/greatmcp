import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { z } from "zod";
import {
  createMCP,
  tool,
  memoryStore,
  redisStore,
  rateLimit,
  analytics,
  auditLog,
  oauthAuth,
  type RedisClientLike,
} from "../src/index.js";

const echo = tool({
  name: "echo",
  description: "Echo",
  input: z.object({ text: z.string() }),
  handler: ({ text }) => ({ text }),
});
const ctx = { transport: "direct" as const, callerId: "tester" };

/* ------------------------------------------------------------ fake redis */
function fakeRedis(): RedisClientLike & { data: Map<string, string>; ttls: Map<string, number> } {
  const data = new Map<string, string>();
  const ttls = new Map<string, number>();
  return {
    data,
    ttls,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
      return "OK";
    },
    async incr(key) {
      const next = (Number(data.get(key)) || 0) + 1;
      data.set(key, String(next));
      return next;
    },
    async expire(key, seconds) {
      ttls.set(key, seconds);
      return 1;
    },
  };
}

describe("storage adapters", () => {
  it("memoryStore get/set/incr with TTL", async () => {
    const store = memoryStore();
    expect(await store.get("k")).toBeNull();
    await store.set("k", "v");
    expect(await store.get("k")).toBe("v");
    expect(await store.incr("n", 60_000)).toBe(1);
    expect(await store.incr("n", 60_000)).toBe(2);
    await store.set("short", "x", 1);
    await new Promise((r) => setTimeout(r, 5));
    expect(await store.get("short")).toBeNull();
  });

  it("redisStore adapts a minimal client and sets expiry", async () => {
    const client = fakeRedis();
    const store = redisStore(client);
    expect(await store.incr("counter", 30_000)).toBe(1);
    expect(await store.incr("counter", 30_000)).toBe(2);
    expect([...client.ttls.values()]).toContain(30);
    await store.set("key", "value", 10_000);
    expect(await store.get("key")).toBe("value");
  });

  it("rateLimit shares state through a store across instances", async () => {
    const store = redisStore(fakeRedis());
    const a = createMCP({
      name: "a",
      tools: [echo],
      plugins: [rateLimit({ max: 2, windowMs: 60_000, store })],
    });
    const b = createMCP({
      name: "b",
      tools: [echo],
      plugins: [rateLimit({ max: 2, windowMs: 60_000, store })],
    });
    await a.callTool("echo", { text: "1" }, ctx);
    await b.callTool("echo", { text: "2" }, ctx);
    await expect(a.callTool("echo", { text: "3" }, ctx)).rejects.toThrow(
      /Rate limit/,
    );
  });

  it("analytics persists counters to store; auditLog persists entries", async () => {
    const store = memoryStore();
    const lines: string[] = [];
    const stats = analytics({ store });
    const mcp = createMCP({
      name: "shop",
      tools: [echo],
      plugins: [stats, auditLog({ store, log: (l) => lines.push(l) })],
    });
    await mcp.callTool("echo", { text: "hi" }, ctx);
    const persisted = await stats.statsAsync();
    expect(persisted.echo.calls).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("hi");
  });
});

/* ----------------------------------------------------------------- oauth */
describe("oauthAuth (JWKS)", () => {
  const issuer = "https://issuer.example.test";
  const audience = "https://mcp.example.test";
  let server: Server;
  let jwksUrl: string;
  let privateKey: CryptoKey;

  async function mint(opts: {
    aud?: string;
    scope?: string;
    expiresIn?: string | number;
    iss?: string;
  }) {
    return new SignJWT({ scope: opts.scope ?? "shop:read" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(opts.iss ?? issuer)
      .setAudience(opts.aud ?? audience)
      .setSubject("user-123")
      .setIssuedAt()
      .setExpirationTime(opts.expiresIn ?? "5m")
      .sign(privateKey);
  }

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const jwk = await exportJWK(pair.publicKey);
    server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: "test-key", alg: "RS256", use: "sig" }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address() as { port: number };
    jwksUrl = `http://127.0.0.1:${addr.port}/.well-known/jwks.json`;
  });
  afterAll(() => server.close());

  const auth = () => oauthAuth({ issuer, audience, jwksUrl });
  const reqWith = (token?: string) =>
    new Request("https://mcp.example.test/mcp", {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("accepts a valid token and extracts sub + scopes", async () => {
    const result = await auth().authenticate(reqWith(await mint({})));
    expect(result).toEqual({ callerId: "user-123", scopes: ["shop:read"] });
  });

  it("rejects expired, wrong-audience, wrong-issuer, and missing tokens", async () => {
    const a = auth();
    expect(await a.authenticate(reqWith(await mint({ expiresIn: "-1m" })))).toBeNull();
    expect(await a.authenticate(reqWith(await mint({ aud: "https://other" })))).toBeNull();
    expect(await a.authenticate(reqWith(await mint({ iss: "https://evil" })))).toBeNull();
    expect(await a.authenticate(reqWith())).toBeNull();
    expect(await a.authenticate(reqWith("not-a-jwt"))).toBeNull();
  });

  it("enforces tool requiredScopes fail-closed over HTTP", async () => {
    const refund = tool({
      name: "issue_refund",
      description: "Refund",
      input: z.object({ amount: z.number() }),
      requiredScopes: ["shop:refund"],
      handler: ({ amount }) => ({ refunded: amount }),
    });
    const mcp = createMCP({ name: "shop", tools: [echo, refund], auth: auth() });
    const handler = mcp.httpHandler();
    const call = async (token: string, name: string, args: unknown) => {
      const res = await handler(
        new Request("https://mcp.example.test/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      return { status: res.status, body: await res.json() };
    };
    const readOnly = await mint({ scope: "shop:read" });
    const denied = await call(readOnly, "issue_refund", { amount: 10 });
    expect(denied.body.result.isError).toBe(true);
    expect(denied.body.result.content[0].text).toMatch(/requires scope/);
    const allowed = await call(
      await mint({ scope: "shop:read shop:refund" }),
      "issue_refund",
      { amount: 10 },
    );
    expect(allowed.body.result.isError).toBeUndefined();
    expect(allowed.body.result.structuredContent).toEqual({ refunded: 10 });
    const noToken = await handler(
      new Request("https://mcp.example.test/mcp", { method: "POST", body: "{}" }),
    );
    expect(noToken.status).toBe(401);
  });
});
