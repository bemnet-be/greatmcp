import { createHash, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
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
  /** Runs before the handler. Throw to reject the call. */
  beforeCall?: (info: { tool: string; ctx: ToolContext }) => void | Promise<void>;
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

export interface McpKitOptions {
  name: string;
  version?: string;
  tools: ToolDef<any, any>[];
  auth?: AuthProvider;
  plugins?: Plugin[];
}

export class McpKitError extends Error {
  code: "VALIDATION" | "UNAUTHORIZED" | "RATE_LIMITED" | "NOT_FOUND" | "TOOL_ERROR";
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

/* ------------------------------------------------------------------ core */

export class McpKit {
  readonly name: string;
  readonly version: string;
  private tools = new Map<string, ToolDef<any, any>>();
  private auth?: AuthProvider;
  private plugins: Plugin[];

  constructor(opts: McpKitOptions) {
    this.name = opts.name;
    this.version = opts.version ?? "0.1.0";
    this.auth = opts.auth;
    this.plugins = opts.plugins ?? [];
    for (const t of opts.tools) {
      if (this.tools.has(t.name)) throw new Error(`Duplicate tool name "${t.name}"`);
      this.tools.set(t.name, t);
    }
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
      for (const p of this.plugins) await p.beforeCall?.({ tool: name, ctx });
      const parsed = def.input.safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i: z.ZodIssue) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        throw new McpKitError("VALIDATION", `Invalid input for "${name}": ${issues}`);
      }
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
      { capabilities: { tools: {} } },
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
