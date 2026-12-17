# Resources

Resources are readable data an agent can fetch by URI — menus, docs, records.

```ts
import { resource, resourceTemplate } from "greatmcp";

resources: [
  resource({
    uri: "shop://menu",
    name: "Menu",
    description: "Current menu and prices",
    mimeType: "application/json",
    handler: async () => ({ items: [{ name: "Buna", price: 60 }] }),
  }),
  resourceTemplate({
    uriTemplate: "shop://products/{id}",
    name: "Product",
    mimeType: "application/json",
    handler: async ({ id }) => ({ id, name: "Buna", price: 60 }),
  }),
]
```

- Exact resources are listed by `resources/list`; templates by
  `resources/templates/list`; both are read via `resources/read`.
- Template variables match one URI segment (`{id}` does not cross `/`) and
  are URL-decoded before your handler receives them.
- Return a string (text), an object/array (JSON), `{ text, mimeType }`, or
  `{ blob, mimeType }` where `blob` is base64.
- Unknown URIs return a clear `NOT_FOUND` error.
- Resources are read-only by design. Mutations belong in tools, ideally
  behind the approval plugin.
