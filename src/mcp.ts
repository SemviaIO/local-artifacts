import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { AliasMinter } from "./aliases.js";
import type { Config } from "./types.js";
import { CLAUDE_SESSIONS_PREFIX, MCP_PATH, originOf, visibleSources } from "./config.js";
import { renderAgentDoc, TOOL_DESCRIPTIONS, type Door } from "./docs.js";
import { PROGRAM, VERSION } from "./manifest.js";
import { createImplementations, type ValidatingRenderer } from "./handlers.js";
import {
  OPERATIONS,
  operationNames,
  type Answers,
  type ArgumentsOf,
  type Implementations,
  type OperationName,
  type OutputKind,
} from "./operations.js";

function inputSchemaOf(operation: OperationName) {
  const parameters: Readonly<Record<string, { description: string }>> =
    OPERATIONS[operation].parameters;
  const required = Object.keys(parameters);
  return {
    type: "object" as const,
    properties: Object.fromEntries(
      Object.entries(parameters).map(([name, { description }]) => [
        name,
        { type: "string", description },
      ]),
    ),
    ...(required.length === 0 ? {} : { required }),
  };
}

/** The success text that carries an answer of each output kind. */
const ANSWER_TEXT: { readonly [K in OutputKind]: (answer: Answers[K]) => string } = {
  text: (answer) => answer,
  link: (answer) => JSON.stringify(answer),
};

function answerText<K extends OutputKind>(kind: K, answer: Answers[K]): string {
  return ANSWER_TEXT[kind](answer);
}

function refusal(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

async function callOperation<O extends OperationName>(
  operation: O,
  implementations: Implementations,
  args: Record<string, unknown> | undefined,
): Promise<CallToolResult> {
  // The SDK does not check arguments against the input schema, so a missing
  // one reaches the implementation as "" and gets the implementation's refusal.
  const values = Object.fromEntries(
    Object.keys(OPERATIONS[operation].parameters).map((name) => [name, String(args?.[name] ?? "")]),
  ) as ArgumentsOf<O>;
  const outcome = await implementations[operation](values);
  if (!outcome.ok) return refusal(outcome.refusal);
  return { content: [{ type: "text", text: answerText(OPERATIONS[operation].output, outcome.answer) }] };
}

export function createMcpServer(
  config: Config,
  renderer: ValidatingRenderer,
  aliases: AliasMinter,
): Server {
  const viewerUrl = (config.tailscaleUrl ?? originOf(config)).replace(/\/+$/, "");

  // The built-in session tree is the one hidden source named in discovery
  // text: nothing else tells an agent its scratchpad is previewable.
  const door: Extract<Door, { kind: "mcp" }> = {
    kind: "mcp",
    directories: visibleSources(config.sources).map((s) => s.root),
    sessionsRoot: config.sources.find((s) => s.prefix === CLAUDE_SESSIONS_PREFIX)?.root,
    viewerUrl,
  };

  const server = new Server(
    { name: PROGRAM, version: VERSION },
    { capabilities: { tools: {} }, instructions: renderAgentDoc(door) },
  );
  const implementations = createImplementations(config, viewerUrl, renderer, aliases);

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: operationNames().map((operation) => ({
      name: OPERATIONS[operation].tool,
      description: TOOL_DESCRIPTIONS[operation](door),
      inputSchema: inputSchemaOf(operation),
      annotations: { readOnlyHint: true, openWorldHint: false },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const operation = operationNames().find((o) => OPERATIONS[o].tool === name);
    return operation === undefined
      ? refusal(`Unknown tool: ${name}`)
      : callOperation(operation, implementations, args);
  });

  return server;
}

/**
 * Mount the stateless MCP endpoint at `/mcp`. `renderer` answers undefined
 * until the server can render, and calls made before then get a 503.
 */
export function registerMcpRoutes(
  app: FastifyInstance,
  config: Config,
  aliases: AliasMinter,
  renderer: () => ValidatingRenderer | undefined,
): void {
  app.post(MCP_PATH, async (request, reply) => {
    const ready = renderer();
    if (!ready) {
      void reply.code(503);
      return { jsonrpc: "2.0", error: { code: -32000, message: "Server starting up" }, id: null };
    }

    const server = createMcpServer(config, ready, aliases);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);

    await transport.handleRequest(request.raw, reply.raw, request.body);

    void reply.hijack();
  });

  const methodNotAllowed = async (_request: FastifyRequest, reply: FastifyReply) => {
    void reply.code(405);
    return {
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    };
  };
  app.get(MCP_PATH, methodNotAllowed);
  app.delete(MCP_PATH, methodNotAllowed);
}
