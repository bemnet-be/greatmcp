#!/usr/bin/env node
/**
 * greatmcp CLI — intentionally tiny.
 *   greatmcp init [dir]   Write a starter MCP server + .env.example (refuses overwrite)
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const STARTER = `import { z } from "zod";
import { createMCP, tool, resource, prompt, apiKeyAuth, auditLog, rateLimit, approval, analytics } from "greatmcp";

export const mcp = createMCP({
  name: "my-app",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY ?? ""] }),
  plugins: [
    auditLog(),
    rateLimit({ max: 60, windowMs: 60_000 }),
    analytics(),
    approval({ tools: ["delete_item"], approve: async () => false }),
  ],
  tools: [
    tool({
      name: "get_status",
      description: "App status",
      input: z.object({}),
      handler: async () => ({ ok: true }),
    }),
    tool({
      name: "delete_item",
      description: "Sensitive: requires approval",
      input: z.object({ id: z.string() }),
      handler: async ({ id }) => ({ deleted: id }),
    }),
  ],
  resources: [
    resource({
      uri: "app://about",
      name: "About",
      description: "About this app",
      mimeType: "text/plain",
      handler: async () => "My app MCP server",
    }),
  ],
  prompts: [
    prompt({
      name: "summarize",
      description: "Summarize a topic",
      args: z.object({ topic: z.string() }),
      handler: async ({ topic }) => \`Summarize: \${topic}\`,
    }),
  ],
});

// Next.js: export const POST = mcp.httpHandler();
// Local:   await mcp.stdio();
`;

const ENV_EXAMPLE = `# API key clients send as Authorization: Bearer <key> or x-api-key: <key>
MCP_API_KEY=change-me-to-a-long-random-secret
`;

function init(dirArg) {
  const dir = resolve(dirArg ?? process.cwd());
  mkdirSync(dir, { recursive: true });
  const files = [
    ["mcp-server.ts", STARTER],
    [".env.example", ENV_EXAMPLE],
  ];
  for (const [name] of files) {
    if (existsSync(join(dir, name))) {
      console.error(`Refusing to overwrite existing ${name} in ${dir}`);
      process.exit(1);
    }
  }
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  console.log(`Created mcp-server.ts and .env.example in ${dir}`);
  console.log("Next: npm install greatmcp zod, set MCP_API_KEY, wire mcp.httpHandler() or mcp.stdio().");
}

const [command, arg] = process.argv.slice(2);
if (command === "init") {
  init(arg);
} else {
  console.log("Usage: greatmcp init [dir]");
  process.exit(command ? 1 : 0);
}
