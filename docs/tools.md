# Tools

Tools are actions an agent can call. Define them with Zod; greatmcp validates
input before your handler runs and generates JSON Schema for tool listing.

```ts
tool({
  name: "get_stock",
  description: "Stock level for a product",
  input: z.object({ product: z.string().min(1) }),
  handler: async ({ product }, ctx) => ({ product, inStock: 42 }),
})
```

- Names: letters, numbers, `_`, `-`. Duplicates are rejected at startup.
- `ctx`: `{ transport, callerId, ip? }` — caller identity, never the raw key.
- Return a string, object, or array. Objects are also exposed as
  `structuredContent`.
- Throwing in a handler returns an MCP tool error (`isError`); the server
  does not crash. Validation errors name the bad field.
- Treat arguments as untrusted: Zod validates shape, your handler must still
  scope database access and authorization per caller.
