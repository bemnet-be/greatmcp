# Plugins

Plugins hook every tool call: `beforeCall({ tool, ctx, input })` runs after
validation and may throw to reject; `afterCall({ tool, ctx, durationMs, ok,
error })` runs on success and failure. Plugin failures in `afterCall` never
break tool calls.

## auditLog()

Structured JSON log lines: tool, caller, transport, duration, outcome.
Never logs arguments or secrets. Default sink is `console.error`;
pass `{ log }` to send elsewhere.

## rateLimit({ max, windowMs })

In-memory fixed-window limit per caller identity (or IP). Good for
single-instance deploys; not a distributed limiter.

## approval({ tools, approve })

Human gate for sensitive tools (refunds, deletes, sends):

```ts
approval({
  tools: ["issue_refund"],          // or (tool, input) => boolean
  approve: async ({ tool, input, callerId }) => askHuman(tool, input),
})
```

- Matching tools run only if `approve` resolves `true`.
- **Fail closed:** no approver configured, approver throws, or returns
  `false` → call denied with `APPROVAL_DENIED`, and the denial is audited.
- Predicate form enables rules like "approve refunds over 1,000".

## analytics({ onEvent })

In-memory counters plus optional event callback. Read them any time:

```ts
mcp.stats();
// { get_sales: { calls, errors, totalDurationMs, avgDurationMs, lastCalledAt } }
```

No arguments or secrets are stored. Counters reset on restart; ship
`onEvent` to your own store for durable analytics.

## Writing your own

```ts
const timing = {
  name: "timing",
  afterCall: ({ tool, durationMs }) => console.error(tool, durationMs),
};
```


## Storage adapters

`rateLimit`, `analytics`, and `auditLog` accept an optional `store`.
Default is in-memory (per instance, resets on restart). For multiple
instances, pass a Redis-backed store — greatmcp does not depend on a Redis
package, you bring the client:

```ts
import Redis from "ioredis";
import { redisStore, rateLimit, analytics, auditLog } from "greatmcp";

const store = redisStore(new Redis(process.env.REDIS_URL));

plugins: [
  rateLimit({ max: 60, windowMs: 60_000, store }),
  analytics({ store }),          // read back with plugin.statsAsync()
  auditLog({ store, ttlMs: 30 * 24 * 3600_000 }),
]
```

Any client with `get` / `set` / `incr` / `expire` works (ioredis,
node-redis, Upstash). You can also implement the `McpStore` interface
(`get` / `set` / `incr` with millisecond TTLs) for Postgres or other KV.
Note: analytics counters in a shared store use get+set and are approximate
under heavy concurrency; use the `onEvent` callback for exact pipelines.
