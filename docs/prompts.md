# Prompts

Prompts are reusable instruction templates a client can offer its user.

```ts
import { prompt } from "greatmcp";

prompts: [
  prompt({
    name: "daily_report",
    description: "Write today's shop report",
    args: z.object({ date: z.string().optional() }),
    handler: async ({ date }) =>
      `Use get_sales${date ? ` for ${date}` : ""} to write a short daily report.`,
  }),
]
```

- Arguments arrive from the protocol as strings and are validated with your
  Zod schema. Use `z.coerce.number()` etc. if you need non-string types.
- `prompts/list` reports each argument as required or optional, derived from
  your schema.
- Return a string (one user message), an array of
  `{ role: "user" | "assistant", content }` messages, or
  `{ description, messages }`.
