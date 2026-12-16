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
import { zodToJsonSchema } from "zod-to-json-schema";

/* ------------------------------------------------------------------ types */

export interface ToolContext {
  /** Transport the call arrived on. */
  transport: "stdio" | "http" | "direct";
  /** Opaque caller identity for rate limiting / audit (never the raw key). */
  callerId: string;
  /** Client IP when known (HTTP only). */
  ip?: string;
}

export interface ToolDef<S extends ZodTypeAny = ZodTypeAny, R = unknown> {
  name: string;
  description: string;
  input: S;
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

export interface AuthProvider {
  name: string;
  /** Return a callerId if the request is authorized, else null. */
  authenticate: (req: Request) => string | null;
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

export interface McpKitOptions {
  name: string;
  version?: string;
  tools: ToolDef<any, any>[];
  resources?: (ResourceDef | ResourceTemplateDef)[];
  prompts?: PromptDef<any>[];
  auth?: AuthProvider;
  plugins?: Plugin[];
}

export class McpKitError extends Error {
  code:
    | "VALIDATION"
    | "UNAUTHORIZED"
    | "RATE_LIMITED"
    | "NOT_FOUND"
    | "APPROVAL_DENIED"
    | "TOOL_ERROR";
  constructor(code: McpKitError["code"], message: string) {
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

/* ---------------------------------------------------------------- plugins */

/** Structured audit log. Logs tool/time/duration/outcome — never args or secrets. */
export function auditLog(
  opts: { log?: (line: string) => void } = {},
): Plugin {
  const log = opts.log ?? ((line: string) => console.error(line));
  return {
    name: "audit-log",
    afterCall({ tool: toolName, ctx, durationMs, ok, error }) {
      log(
        JSON.stringify({
          type: "mcpkit.audit",
          tool: toolName,
          caller: ctx.callerId,
          transport: ctx.transport,
          durationMs: Math.round(durationMs),
          ok,
          ...(error ? { error } : {}),
          at: new Date().toISOString(),
        }),
      );
    },
  };
}

/** In-memory fixed-window rate limit per caller (key identity or IP). */
export function rateLimit(opts: { max: number; windowMs: number }): Plugin {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    name: "rate-limit",
    beforeCall({ ctx }) {
      const now = Date.now();
      const id = ctx.callerId !== "anonymous" ? ctx.callerId : (ctx.ip ?? "anonymous");
      let bucket = buckets.get(id);
      if (!bucket || now >= bucket.resetAt) {
        bucket = { count: 0, resetAt: now + opts.windowMs };
        buckets.set(id, bucket);
      }
      bucket.count += 1;
      if (bucket.count > opts.max) {
        throw new McpKitError(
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
        throw new McpKitError(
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
        throw new McpKitError(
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
}

/**
 * In-memory analytics: calls/errors/avg duration per tool via mcp.stats(),
 * plus optional onEvent callback. Never stores args or secrets.
 */
export function analytics(
  opts: { onEvent?: (event: AnalyticsEvent) => void } = {},
): AnalyticsPlugin {
  const counters = new Map<string, ToolStats>();
  return {
    name: "analytics",
    afterCall({ tool: toolName, ctx, durationMs, ok, error }) {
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
    },
    stats() {
      return Object.fromEntries(
        [...counters.entries()].map(([k, v]) => [k, { ...v }]),
      );
    },
  };
}

/* ------------------------------------------------------------------ core */

export class McpKit {
  readonly name: string;
  readonly version: string;
  private tools = new Map<string, ToolDef<any, any>>();
  private resources: ResourceDef[] = [];
  private resourceTemplates: ResourceTemplateDef[] = [];
  private prompts = new Map<string, PromptDef<any>>();
  private auth?: AuthProvider;
  private plugins: Plugin[];

  constructor(opts: McpKitOptions) {
    this.name = opts.name;
    this.version = opts.version ?? "0.2.0";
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
      throw new McpKitError("NOT_FOUND", `Unknown resource "${uri}"`);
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
    if (!def) throw new McpKitError("NOT_FOUND", `Unknown prompt "${name}"`);
    const parsed = def.args.safeParse(args ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i: z.ZodIssue) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      throw new McpKitError("VALIDATION", `Invalid arguments for prompt "${name}": ${issues}`);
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
   * Throws McpKitError with a clear code/message on failure.
   */
  async callTool(
    name: string,
    args: unknown,
    ctx: ToolContext = { transport: "direct", callerId: "direct" },
  ): Promise<unknown> {
    const def = this.tools.get(name);
    if (!def) throw new McpKitError("NOT_FOUND", `Unknown tool "${name}"`);
    const start = performance.now();
    let ok = false;
    let errorMsg: string | undefined;
    try {
      const parsed = def.input.safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i: z.ZodIssue) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        throw new McpKitError("VALIDATION", `Invalid input for "${name}": ${issues}`);
      }
      for (const p of this.plugins)
        await p.beforeCall?.({ tool: name, ctx, input: parsed.data });
      const result = await def.handler(parsed.data, ctx);
      ok = true;
      return result;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
      if (err instanceof McpKitError) throw err;
      throw new McpKitError("TOOL_ERROR", errorMsg);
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
      if (this.auth) {
        const id = this.auth.authenticate(req);
        if (!id) {
          return Response.json(
            { error: "Unauthorized: valid API key required" },
            { status: 401 },
          );
        }
        callerId = id;
      }
      const ip =
        req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;
      const server = this.buildServer({ transport: "http", callerId, ip });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return transport.handleRequest(req);
    };
  }
}

export function createMCP(opts: McpKitOptions): McpKit {
  return new McpKit(opts);
}
