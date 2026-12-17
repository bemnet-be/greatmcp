import { createHash, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodTypeAny } from "zod";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { zodToJsonSchema } from "zod-to-json-schema";

/* ------------------------------------------------------------------ types */

export interface ToolContext {
  /** Transport the call arrived on. */
  transport: "stdio" | "http" | "direct";
  /** Opaque caller identity for rate limiting / audit (never the raw key). */
  callerId: string;
  /** Client IP when known (HTTP only). */
  ip?: string;
  /** OAuth scopes granted to the caller, when authenticated via oauthAuth. */
  scopes?: string[];
}

export interface ToolDef<S extends ZodTypeAny = ZodTypeAny, R = unknown> {
  name: string;
  description: string;
  input: S;
  /** OAuth scopes required to call this tool. Enforced fail-closed. */
  requiredScopes?: string[];
  handler: (input: z.infer<S>, ctx: ToolContext) => Promise<R> | R;
}

export interface Plugin {
  name: string;
  /** Runs after input validation, before the handler. Throw to reject the call. */
  beforeCall?: (info: {
    tool: string;
    ctx: ToolContext;
    /** Validated tool input. */
    input: unknown;
  }) => void | Promise<void>;
  /** Optional counters, aggregated by mcp.stats(). */
  stats?: () => Record<string, ToolStats>;
  /** Runs after every call, success or failure. */
  afterCall?: (info: {
    tool: string;
    ctx: ToolContext;
    durationMs: number;
    ok: boolean;
    error?: string;
  }) => void | Promise<void>;
}

export interface AuthResult {
  callerId: string;
  scopes?: string[];
}

export interface AuthProvider {
  name: string;
  /** Return caller identity if authorized, else null. May be async. */
  authenticate: (
    req: Request,
  ) => string | AuthResult | null | Promise<string | AuthResult | null>;
}

export type ResourceContent =
  | string
  | { text: string; mimeType?: string }
  | { blob: string; mimeType?: string }
  | Record<string, unknown>
  | unknown[];

export interface ResourceDef {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  handler: (ctx: ToolContext) => Promise<ResourceContent> | ResourceContent;
}

export interface ResourceTemplateDef {
  /** e.g. "shop://products/{id}" */
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
  handler: (
    params: Record<string, string>,
    ctx: ToolContext,
  ) => Promise<ResourceContent> | ResourceContent;
}

export interface PromptMessage {
  role: "user" | "assistant";
  content: string | { type: "text"; text: string };
}

export type PromptResult =
  | string
  | PromptMessage[]
  | { description?: string; messages: PromptMessage[] };

export interface PromptDef<S extends ZodTypeAny = ZodTypeAny> {
  name: string;
  description: string;
  args: S;
  handler: (args: z.infer<S>, ctx: ToolContext) => Promise<PromptResult> | PromptResult;
}

export interface ApprovalContext extends ToolContext {
  tool: string;
  /** Validated tool input. Treat as untrusted; never log secrets from it. */
  input: unknown;
}

export interface ToolStats {
  calls: number;
  errors: number;
  totalDurationMs: number;
  avgDurationMs: number;
  lastCalledAt?: string;
}

export interface GreatMcpOptions {
  name: string;
  version?: string;
  tools: ToolDef<any, any>[];
  resources?: (ResourceDef | ResourceTemplateDef)[];
  prompts?: PromptDef<any>[];
  auth?: AuthProvider;
  plugins?: Plugin[];
}

export class GreatMcpError extends Error {
  code:
    | "VALIDATION"
    | "UNAUTHORIZED"
    | "RATE_LIMITED"
    | "NOT_FOUND"
    | "APPROVAL_DENIED"
    | "FORBIDDEN"
    | "TOOL_ERROR";
  constructor(code: GreatMcpError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/* ------------------------------------------------------------------- tool */

export function tool<S extends ZodTypeAny, R>(def: ToolDef<S, R>): ToolDef<S, R> {
  if (!/^[a-zA-Z0-9_-]+$/.test(def.name)) {
    throw new Error(`Invalid tool name "${def.name}": use letters, numbers, _ or -`);
  }
  return def;
}

export function resource(def: ResourceDef): ResourceDef {
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(def.uri) && !def.uri.includes(":")) {
    throw new Error(`Invalid resource uri "${def.uri}": expected a URI like shop://menu`);
  }
  return def;
}

export function resourceTemplate(def: ResourceTemplateDef): ResourceTemplateDef {
  if (!/\{[a-zA-Z0-9_]+\}/.test(def.uriTemplate)) {
    throw new Error(
      `Invalid uriTemplate "${def.uriTemplate}": include at least one {variable}`,
    );
  }
  return def;
}

export function prompt<S extends ZodTypeAny>(def: PromptDef<S>): PromptDef<S> {
  if (!/^[a-zA-Z0-9_-]+$/.test(def.name)) {
    throw new Error(`Invalid prompt name "${def.name}": use letters, numbers, _ or -`);
  }
  return def;
}

/* ------------------------------------------------------------------- auth */

function hash(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * API-key auth for HTTP transport.
 * Accepts `Authorization: Bearer <key>` or `x-api-key: <key>`.
 * Keys are compared in constant time and never logged.
 * Stdio is local/trusted and does not use this (documented in README).
 */
export function apiKeyAuth(opts: { keys: string[] }): AuthProvider {
  const keyHashes = opts.keys.filter(Boolean).map(hash);
  if (keyHashes.length === 0) {
    throw new Error("apiKeyAuth: at least one non-empty key is required");
  }
  return {
    name: "api-key",
    authenticate(req: Request): string | null {
      const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
      const candidate = bearer || req.headers.get("x-api-key") || "";
      if (!candidate) return null;
      const candidateHash = hash(candidate);
      for (let i = 0; i < keyHashes.length; i++) {
        if (timingSafeEqual(candidateHash, keyHashes[i])) return `api-key-${i}`;
      }
      return null;
    },
  };
}



export interface OAuthAuthOptions {
  /** Expected token issuer (iss), e.g. "https://your-tenant.auth0.com/". */
  issuer: string;
  /** Expected audience (aud) — your MCP server identifier. */
  audience: string;
  /** JWKS endpoint. Defaults to `${issuer}/.well-known/jwks.json`. */
  jwksUrl?: string;
  /**
   * Custom verifier escape hatch: return the verified payload or throw.
   * Use for non-JWKS setups or tests. When set, jwksUrl is ignored.
   */
  verify?: (token: string) => Promise<JWTPayload>;
}

/**
 * OAuth 2.1 bearer-token validation for HTTP transport.
 * Validates JWT signature via the issuer JWKS, plus exp / iss / aud.
 * Scopes come from the `scope` (space-separated) or `scp` (array) claim and
 * land on ctx.scopes; tool `requiredScopes` are enforced fail-closed.
 *
 * This is resource-server validation only — greatmcp is NOT an authorization
 * server. Use Auth0, Clerk, Better Auth, Keycloak, etc. as the issuer.
 */
export function oauthAuth(opts: OAuthAuthOptions): AuthProvider {
  const jwks = opts.verify
    ? null
    : createRemoteJWKSet(
        new URL(
          opts.jwksUrl ??
            `${opts.issuer.replace(/\/$/, "")}/.well-known/jwks.json`,
        ),
      );
  return {
    name: "oauth",
    async authenticate(req: Request): Promise<AuthResult | null> {
      const header = req.headers.get("authorization") ?? "";
      const match = /^Bearer\s+(.+)$/i.exec(header);
      if (!match) return null;
      const token = match[1].trim();
      try {
        let payload: JWTPayload;
        if (opts.verify) {
          payload = await opts.verify(token);
          if (payload.iss !== opts.issuer) return null;
          const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
          if (!aud.includes(opts.audience)) return null;
          if (payload.exp !== undefined && payload.exp * 1000 <= Date.now())
            return null;
        } else {
          const verified = await jwtVerify(token, jwks!, {
            issuer: opts.issuer,
            audience: opts.audience,
          });
          payload = verified.payload;
        }
        const rawScope =
          (payload as Record<string, unknown>).scope ??
          (payload as Record<string, unknown>).scp;
        const scopes = Array.isArray(rawScope)
          ? rawScope.map(String)
          : typeof rawScope === "string"
            ? rawScope.split(/\s+/).filter(Boolean)
            : [];
        const callerId =
          (typeof payload.sub === "string" && payload.sub) ||
          (typeof (payload as Record<string, unknown>).client_id === "string" &&
            ((payload as Record<string, unknown>).client_id as string)) ||
          "oauth";
        return { callerId, scopes };
      } catch {
        return null;
      }
    },
  };
}

/* ------------------------------------------------------------------ store */

/**
 * Minimal async key-value store used by rateLimit / analytics / auditLog.
 * Default is in-memory (per instance). Pass a Redis-backed store to share
 * state across instances. Values are strings; TTLs are milliseconds.
 */
export interface McpStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  /** Atomically increment a counter; sets TTL when the counter is created. */
  incr(key: string, ttlMs?: number): Promise<number>;
}

/** Default in-memory store. State resets on restart and is per-instance. */
export function memoryStore(): McpStore {
  const data = new Map<string, { value: string; expiresAt?: number }>();
  const alive = (key: string) => {
    const entry = data.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      data.delete(key);
      return null;
    }
    return entry;
  };
  return {
    async get(key) {
      return alive(key)?.value ?? null;
    },
    async set(key, value, ttlMs) {
      data.set(key, {
        value,
        expiresAt: ttlMs ? Date.now() + ttlMs : undefined,
      });
    },
    async incr(key, ttlMs) {
      const entry = alive(key);
      const next = (entry ? Number(entry.value) || 0 : 0) + 1;
      data.set(key, {
        value: String(next),
        expiresAt: entry?.expiresAt ?? (ttlMs ? Date.now() + ttlMs : undefined),
      });
      return next;
    },
  };
}

/** Minimal Redis-like client (ioredis, node-redis, Upstash all fit). */
export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/**
 * Redis-backed store. greatmcp does not depend on a Redis package — pass your
 * own client:
 *   import Redis from "ioredis";
 *   const store = redisStore(new Redis(process.env.REDIS_URL));
 * Upstash: redisStore(redis) where redis has get/set/incr/expire.
 */
export function redisStore(client: RedisClientLike): McpStore {
  return {
    get: (key) => client.get(key),
    async set(key, value, ttlMs) {
      await client.set(key, value);
      if (ttlMs) await client.expire(key, Math.ceil(ttlMs / 1000));
    },
    async incr(key, ttlMs) {
      const count = await client.incr(key);
      if (count === 1 && ttlMs) {
        await client.expire(key, Math.ceil(ttlMs / 1000));
      }
      return count;
    },
  };
}

/* ---------------------------------------------------------------- plugins */

/**
 * Structured audit log. Logs tool/time/duration/outcome — never args or
 * secrets. With `store`, each entry is also persisted as JSON under
 * `greatmcp:audit:<timestamp>:<random>` (optional TTL) for later querying.
 */
export function auditLog(
  opts: { log?: (line: string) => void; store?: McpStore; ttlMs?: number } = {},
): Plugin {
  const log = opts.log ?? ((line: string) => console.error(line));
  return {
    name: "audit-log",
    async afterCall({ tool: toolName, ctx, durationMs, ok, error }) {
      const entry = {
        type: "greatmcp.audit",
        tool: toolName,
        caller: ctx.callerId,
        transport: ctx.transport,
        durationMs: Math.round(durationMs),
        ok,
        ...(error ? { error } : {}),
        at: new Date().toISOString(),
      };
      log(JSON.stringify(entry));
      if (opts.store) {
        const key = `greatmcp:audit:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
        await opts.store.set(key, JSON.stringify(entry), opts.ttlMs);
      }
    },
  };
}

/**
 * Fixed-window rate limit per caller (key identity or IP).
 * Default store is in-memory per instance; pass redisStore(...) to share
 * limits across instances.
 */
export function rateLimit(opts: {
  max: number;
  windowMs: number;
  store?: McpStore;
}): Plugin {
  const store = opts.store ?? memoryStore();
  return {
    name: "rate-limit",
    async beforeCall({ ctx }) {
      const id = ctx.callerId !== "anonymous" ? ctx.callerId : (ctx.ip ?? "anonymous");
      const windowStart = Math.floor(Date.now() / opts.windowMs);
      const count = await store.incr(
        `greatmcp:ratelimit:${id}:${windowStart}`,
        opts.windowMs,
      );
      if (count > opts.max) {
        throw new GreatMcpError(
          "RATE_LIMITED",
          `Rate limit exceeded: max ${opts.max} calls per ${opts.windowMs}ms`,
        );
      }
    },
  };
}

/**
 * Human approval gate for sensitive tools.
 * `tools` is a list of tool names or a predicate (toolName, input) => boolean.
 * Matching tools require `approve(ctx)` to resolve true. If no approver is
 * configured for a matching tool, the call is DENIED (fail closed).
 * Denials throw APPROVAL_DENIED and are audited via afterCall plugins.
 */
export function approval(opts: {
  tools: string[] | ((tool: string, input: unknown) => boolean);
  approve?: (ctx: ApprovalContext) => Promise<boolean> | boolean;
}): Plugin {
  const matches = Array.isArray(opts.tools)
    ? (name: string) => (opts.tools as string[]).includes(name)
    : opts.tools;
  return {
    name: "approval",
    async beforeCall({ tool: toolName, ctx, input }) {
      if (!matches(toolName, input)) return;
      if (!opts.approve) {
        throw new GreatMcpError(
          "APPROVAL_DENIED",
          `Tool "${toolName}" requires approval but no approver is configured (fail closed)`,
        );
      }
      let approved = false;
      try {
        approved = await opts.approve({ ...ctx, tool: toolName, input });
      } catch {
        approved = false;
      }
      if (!approved) {
        throw new GreatMcpError(
          "APPROVAL_DENIED",
          `Approval denied for tool "${toolName}"`,
        );
      }
    },
  };
}

export interface AnalyticsEvent {
  tool: string;
  callerId: string;
  transport: ToolContext["transport"];
  durationMs: number;
  ok: boolean;
  error?: string;
  at: string;
}

export interface AnalyticsPlugin extends Plugin {
  stats: () => Record<string, ToolStats>;
  /** Read counters back from the configured store (shared across instances). */
  statsAsync: () => Promise<Record<string, ToolStats>>;
}

/**
 * Analytics: calls/errors/avg duration per tool via mcp.stats(), plus
 * optional onEvent callback. Never stores args or secrets. With `store`,
 * counters are persisted as JSON per tool (read back with statsAsync());
 * note get+set is not atomic, so under heavy concurrency counts are
 * approximate — use onEvent to a real analytics pipeline for exactness.
 */
export function analytics(
  opts: { onEvent?: (event: AnalyticsEvent) => void; store?: McpStore } = {},
): AnalyticsPlugin {
  const counters = new Map<string, ToolStats>();
  const seenTools = new Set<string>();
  return {
    name: "analytics",
    async afterCall({ tool: toolName, ctx, durationMs, ok, error }) {
      const at = new Date().toISOString();
      let entry = counters.get(toolName);
      if (!entry) {
        entry = { calls: 0, errors: 0, totalDurationMs: 0, avgDurationMs: 0 };
        counters.set(toolName, entry);
      }
      entry.calls += 1;
      if (!ok) entry.errors += 1;
      entry.totalDurationMs += durationMs;
      entry.avgDurationMs = entry.totalDurationMs / entry.calls;
      entry.lastCalledAt = at;
      try {
        opts.onEvent?.({
          tool: toolName,
          callerId: ctx.callerId,
          transport: ctx.transport,
          durationMs: Math.round(durationMs),
          ok,
          ...(error ? { error } : {}),
          at,
        });
      } catch {
        /* analytics callbacks must never break tool calls */
      }
      seenTools.add(toolName);
      if (opts.store) {
        try {
          await opts.store.set(
            `greatmcp:analytics:${toolName}`,
            JSON.stringify(entry),
          );
        } catch {
          /* store failures must never break tool calls */
        }
      }
    },
    async statsAsync() {
      if (!opts.store) return this.stats();
      const out: Record<string, ToolStats> = {};
      for (const toolName of seenTools) {
        const raw = await opts.store.get(`greatmcp:analytics:${toolName}`);
        if (raw) {
          try {
            out[toolName] = JSON.parse(raw) as ToolStats;
          } catch {
            /* ignore corrupt entries */
          }
        }
      }
      return out;
    },
    stats() {
      return Object.fromEntries(
        [...counters.entries()].map(([k, v]) => [k, { ...v }]),
      );
    },
  };
}

/* ------------------------------------------------------------------ core */

export class GreatMcp {
  readonly name: string;
  readonly version: string;
  private tools = new Map<string, ToolDef<any, any>>();
  private resources: ResourceDef[] = [];
  private resourceTemplates: ResourceTemplateDef[] = [];
  private prompts = new Map<string, PromptDef<any>>();
  private auth?: AuthProvider;
  private plugins: Plugin[];

  constructor(opts: GreatMcpOptions) {
    this.name = opts.name;
    this.version = opts.version ?? "0.3.0";
    this.auth = opts.auth;
    this.plugins = opts.plugins ?? [];
    for (const t of opts.tools) {
      if (this.tools.has(t.name)) throw new Error(`Duplicate tool name "${t.name}"`);
      this.tools.set(t.name, t);
    }
    const seenUris = new Set<string>();
    for (const r of opts.resources ?? []) {
      if ("uriTemplate" in r) {
        if (seenUris.has(r.uriTemplate))
          throw new Error(`Duplicate resource uriTemplate "${r.uriTemplate}"`);
        seenUris.add(r.uriTemplate);
        this.resourceTemplates.push(r);
      } else {
        if (seenUris.has(r.uri)) throw new Error(`Duplicate resource uri "${r.uri}"`);
        seenUris.add(r.uri);
        this.resources.push(r);
      }
    }
    for (const pr of opts.prompts ?? []) {
      if (this.prompts.has(pr.name))
        throw new Error(`Duplicate prompt name "${pr.name}"`);
      this.prompts.set(pr.name, pr);
    }
  }

  /** Aggregated plugin stats (e.g. from analytics()). No args/secrets. */
  stats(): Record<string, ToolStats> {
    const merged: Record<string, ToolStats> = {};
    for (const plugin of this.plugins) {
      const pluginStats = plugin.stats?.() ?? {};
      for (const [toolName, entry] of Object.entries(pluginStats)) {
        const existing = merged[toolName];
        if (!existing) {
          merged[toolName] = { ...entry };
        } else {
          existing.calls += entry.calls;
          existing.errors += entry.errors;
          existing.totalDurationMs += entry.totalDurationMs;
          existing.avgDurationMs =
            existing.calls > 0 ? existing.totalDurationMs / existing.calls : 0;
          existing.lastCalledAt = entry.lastCalledAt ?? existing.lastCalledAt;
        }
      }
    }
    return merged;
  }

  listResources() {
    return this.resources.map((r) => ({
      uri: r.uri,
      name: r.name,
      ...(r.description ? { description: r.description } : {}),
      ...(r.mimeType ? { mimeType: r.mimeType } : {}),
    }));
  }

  listResourceTemplates() {
    return this.resourceTemplates.map((r) => ({
      uriTemplate: r.uriTemplate,
      name: r.name,
      ...(r.description ? { description: r.description } : {}),
      ...(r.mimeType ? { mimeType: r.mimeType } : {}),
    }));
  }

  private matchTemplate(
    uri: string,
  ): { def: ResourceTemplateDef; params: Record<string, string> } | null {
    for (const def of this.resourceTemplates) {
      const names: string[] = [];
      const pattern = def.uriTemplate.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => {
        names.push(name);
        return "([^/]+)";
      });
      const match = new RegExp(`^${pattern}$`).exec(uri);
      if (match) {
        const params: Record<string, string> = {};
        names.forEach((name, i) => {
          params[name] = decodeURIComponent(match[i + 1]);
        });
        return { def, params };
      }
    }
    return null;
  }

  async readResource(
    uri: string,
    ctx: ToolContext = { transport: "direct", callerId: "direct" },
  ) {
    const exact = this.resources.find((r) => r.uri === uri);
    const templated = exact ? null : this.matchTemplate(uri);
    if (!exact && !templated) {
      throw new GreatMcpError("NOT_FOUND", `Unknown resource "${uri}"`);
    }
    const def = exact ?? templated!.def;
    const content = exact
      ? await exact.handler(ctx)
      : await templated!.def.handler(templated!.params, ctx);
    const mimeType = def.mimeType ?? "text/plain";
    if (typeof content === "string") {
      return { contents: [{ uri, mimeType, text: content }] };
    }
    if (content && typeof content === "object" && !Array.isArray(content)) {
      const obj = content as { text?: unknown; blob?: unknown; mimeType?: string };
      if (typeof obj.text === "string") {
        return { contents: [{ uri, mimeType: obj.mimeType ?? mimeType, text: obj.text }] };
      }
      if (typeof obj.blob === "string") {
        return {
          contents: [
            { uri, mimeType: obj.mimeType ?? "application/octet-stream", blob: obj.blob },
          ],
        };
      }
    }
    return {
      contents: [
        { uri, mimeType: def.mimeType ?? "application/json", text: JSON.stringify(content) },
      ],
    };
  }

  listPrompts() {
    return [...this.prompts.values()].map((pr) => {
      const shape =
        pr.args && typeof pr.args === "object" && "shape" in pr.args
          ? (pr.args as z.ZodObject<any>).shape
          : {};
      return {
        name: pr.name,
        description: pr.description,
        arguments: Object.entries(shape).map(([name, schema]) => ({
          name,
          required: !(schema as ZodTypeAny).isOptional(),
        })),
      };
    });
  }

  async getPrompt(
    name: string,
    args: Record<string, string> = {},
    ctx: ToolContext = { transport: "direct", callerId: "direct" },
  ) {
    const def = this.prompts.get(name);
    if (!def) throw new GreatMcpError("NOT_FOUND", `Unknown prompt "${name}"`);
    const parsed = def.args.safeParse(args ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i: z.ZodIssue) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      throw new GreatMcpError("VALIDATION", `Invalid arguments for prompt "${name}": ${issues}`);
    }
    const result = await def.handler(parsed.data, ctx);
    const normalize = (messages: PromptMessage[]) =>
      messages.map((m) => ({
        role: m.role,
        content:
          typeof m.content === "string"
            ? { type: "text" as const, text: m.content }
            : m.content,
      }));
    if (typeof result === "string") {
      return {
        description: def.description,
        messages: normalize([{ role: "user", content: result }]),
      };
    }
    if (Array.isArray(result)) {
      return { description: def.description, messages: normalize(result) };
    }
    return {
      description: result.description ?? def.description,
      messages: normalize(result.messages),
    };
  }

  /** Tool listing in MCP shape (JSON Schema inputs). */
  listTools() {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: zodToJsonSchema(t.input, { target: "jsonSchema7" }) as Record<
        string,
        unknown
      >,
    }));
  }

  /**
   * Core dispatch: plugins → zod validation → handler.
   * Throws GreatMcpError with a clear code/message on failure.
   */
  async callTool(
    name: string,
    args: unknown,
    ctx: ToolContext = { transport: "direct", callerId: "direct" },
  ): Promise<unknown> {
    const def = this.tools.get(name);
    if (!def) throw new GreatMcpError("NOT_FOUND", `Unknown tool "${name}"`);
    const start = performance.now();
    let ok = false;
    let errorMsg: string | undefined;
    try {
      const parsed = def.input.safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i: z.ZodIssue) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        throw new GreatMcpError("VALIDATION", `Invalid input for "${name}": ${issues}`);
      }
      if (def.requiredScopes?.length) {
        const granted = new Set(ctx.scopes ?? []);
        const missing = def.requiredScopes.filter((sc) => !granted.has(sc));
        if (missing.length) {
          throw new GreatMcpError(
            "FORBIDDEN",
            `Tool "${name}" requires scope(s): ${missing.join(", ")}`,
          );
        }
      }
      for (const p of this.plugins)
        await p.beforeCall?.({ tool: name, ctx, input: parsed.data });
      const result = await def.handler(parsed.data, ctx);
      ok = true;
      return result;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
      if (err instanceof GreatMcpError) throw err;
      throw new GreatMcpError("TOOL_ERROR", errorMsg);
    } finally {
      const durationMs = performance.now() - start;
      for (const p of this.plugins) {
        try {
          await p.afterCall?.({ tool: name, ctx, durationMs, ok, error: errorMsg });
        } catch {
          /* audit/plugin failures must never break tool calls */
        }
      }
    }
  }

  /** Build an SDK Server bound to a caller context. */
  private buildServer(ctx: ToolContext): Server {
    const server = new Server(
      { name: this.name, version: this.version },
      {
        capabilities: {
          tools: {},
          ...(this.resources.length || this.resourceTemplates.length
            ? { resources: {} }
            : {}),
          ...(this.prompts.size ? { prompts: {} } : {}),
        },
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.listTools(),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      try {
        const result = await this.callTool(req.params.name, req.params.arguments, ctx);
        return {
          content: [
            {
              type: "text" as const,
              text: typeof result === "string" ? result : JSON.stringify(result),
            },
          ],
          structuredContent:
            result && typeof result === "object" && !Array.isArray(result)
              ? (result as Record<string, unknown>)
              : undefined,
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    });
    if (this.resources.length || this.resourceTemplates.length) {
      server.setRequestHandler(ListResourcesRequestSchema, async () => ({
        resources: this.listResources(),
      }));
      server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
        resourceTemplates: this.listResourceTemplates(),
      }));
      server.setRequestHandler(ReadResourceRequestSchema, async (req) =>
        this.readResource(req.params.uri, ctx),
      );
    }
    if (this.prompts.size) {
      server.setRequestHandler(ListPromptsRequestSchema, async () => ({
        prompts: this.listPrompts(),
      }));
      server.setRequestHandler(GetPromptRequestSchema, async (req) =>
        this.getPrompt(req.params.name, req.params.arguments ?? {}, ctx),
      );
    }
    return server;
  }

  /** Serve over stdio (local agents). Local process = trusted; no API key. */
  async stdio(): Promise<void> {
    const server = this.buildServer({ transport: "stdio", callerId: "stdio" });
    await server.connect(new StdioServerTransport());
  }

  /**
   * Web-standard handler for Next.js route handlers and other fetch runtimes:
   *   export const POST = mcp.httpHandler();
   * Stateless streamable HTTP. Auth (if configured) is enforced before dispatch.
   */
  httpHandler(): (req: Request) => Promise<Response> {
    return async (req: Request) => {
      let callerId = "anonymous";
      let scopes: string[] | undefined;
      if (this.auth) {
        const result = await this.auth.authenticate(req);
        if (!result) {
          return Response.json(
            { error: "Unauthorized" },
            {
              status: 401,
              headers: { "WWW-Authenticate": "Bearer" },
            },
          );
        }
        if (typeof result === "string") {
          callerId = result;
        } else {
          callerId = result.callerId;
          scopes = result.scopes;
        }
      }
      const ip =
        req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;
      const server = this.buildServer({ transport: "http", callerId, ip, scopes });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return transport.handleRequest(req);
    };
  }
}

export function createMCP(opts: GreatMcpOptions): GreatMcp {
  return new GreatMcp(opts);
}

/** @deprecated Renamed to GreatMcp. Kept for backward compatibility. */
export { GreatMcp as McpKit };
/** @deprecated Renamed to GreatMcpError. Kept for backward compatibility. */
export { GreatMcpError as McpKitError };
/** @deprecated Renamed to GreatMcpOptions. Kept for backward compatibility. */
export type McpKitOptions = GreatMcpOptions;
