# Prior Art: one operation declaration for an MCP door and a command door

Issue: #52
Date: 2026-12-09

## Existing Prior Art in Repo

`docs/prior-art/` did not exist before this file. The nearest in-repo source is the issue body of #52, which carries the findings of the Folio hill climb (SemviaIO/SemviaIO#13223, #13263, PR #13441).

## External Research

### Folio `operation-contract` crate (SemviaIO/SemviaIO, `crates/operation-contract/src/lib.rs`)

- URL: https://github.com/SemviaIO/SemviaIO/tree/main/crates/operation-contract
- Relevance: the same company solved the same problem one size up. It is the design the issue's finding 5 ("one operation layer, two doors") describes.
- Key takeaway:
  - One `Row` joins a static `Declaration` (name, summary) to a `Handler`. The input schema comes from the handler's argument type (`schema_for::<A>()`), so the schema and the code that reads the arguments cannot differ.
  - A handler returns one `OperationResult { text, structured, is_error }`. Each door converts that value; no door has its own copy of the logic.
  - The command door asks the daemon for its operations at run time (`operations/list`, `operations/run`) and builds call lines from the listed schemas. Folio can do this because `folio` starts its own daemon and has tens of operations.
  - Adopt: the row that joins declaration and handler, and the typed result that each door converts. Do not adopt the run-time listing: `local-artifacts` must print a usage line with no server, and it renders the skill at build time.

### toolcraft

- URL: https://cdn.jsdelivr.net/npm/toolcraft@0.0.163/README.md
- Relevance: a TypeScript library with the stated aim "Define a command once. Get a typed CLI, an MCP server, and a typed SDK from the same source."
- Key takeaway: one `defineCommand` holds `name`, `params` (input schema), `result` (output schema), and `handler`. Positionals are opt-in: a `positional` list names parameters in argv order. This is the same shape as a row with named parameters and a placeholder for each positional. Avoid the dependency: two operations with one string argument do not need a schema library or a framework.

### MCP specification 2025-06-18, Tools: structured content and output schema

- URL: https://modelcontextprotocol.io/specification/2025-06-18/server/tools
- Relevance: `outputSchema` and `structuredContent` are the protocol's own way to give a tool result a declared shape.
- Key takeaway: "For backwards compatibility, a tool that returns structured content SHOULD also return the serialized JSON in a TextContent block." A client that reads the JSON text works against every server build. A client that reads only `structuredContent` fails against a server that is one build older, which is the state of the machine this plan was walked on.

### MCP TypeScript SDK 1.28.0, `McpServer.registerTool`

- URL: https://ts.sdk.modelcontextprotocol.io/documents/server.html
- Relevance: the high-level API takes Zod `inputSchema` and `outputSchema`, generates the JSON Schema, and validates both directions. Checked in `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts`.
- Key takeaway: it would join the argument schema to the handler's types, but it changes what an MCP client sees: the SDK answers a missing argument with its own validation error before the handler runs, where the server now answers "Path must be absolute". It also needs `zod` as a direct dependency. Keep it as the next step for the day an operation takes an argument that is not a required string.

### MCP TypeScript SDK 1.28.0, stateless Streamable HTTP example

- URL: `node_modules/@modelcontextprotocol/sdk/dist/esm/examples/server/simpleStatelessStreamableHttp.js` (line 85)
- Relevance: code-review-3 #6, the per-request server and transport that `/mcp` never closes.
- Key takeaway: the example registers `res.on('close', …)` on the response, and closes the transport and the server there. `src/mcp.ts` listens on the request, after the body was read.

## Implications

- Declare each operation once as a typed row (tool name, named parameters, output kind) in a module that loads no server code. Join each row to one implementation function with a mapped type, as Folio's `Row` does, so the compiler refuses a row with no implementation and an implementation that reads an argument the row does not name.
- The MCP registry and the command are both readers of that table. Neither has a list of operations of its own.
- Keep the table static and shared at compile time. Do not list operations from the server at run time.
- Keep the JSON text as the wire form of a `preview` success. Do not add `outputSchema`, `structuredContent` or Zod now.
