import type { Writable } from "node:stream";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { MCP_PATH, originOf, type ListenAddress } from "./config.js";
import { PROGRAM, VERSION } from "./manifest.js";
import { OPERATIONS, type OperationName, type OutputKind } from "./operations.js";
import type { PreviewSuccess } from "./types.js";
import { bareCallLine, type Invocation } from "./verbs.js";

export type ClientInvocation = Extract<Invocation, { verb: OperationName }>;

/** Where the command finds the server, and the config file that said so. */
export interface ServerLocation {
  endpoint: URL;
  configPath: string;
}

export function endpointOf(address: ListenAddress): URL {
  return new URL(`${originOf(address)}${MCP_PATH}`);
}

function textOf(result: CallToolResult): string {
  const block = result.content.find((b) => b.type === "text");
  return block?.type === "text" ? block.text : "";
}

/**
 * What the command prints from the success text of each output kind, or
 * undefined when the text is not an answer of that kind. The running server
 * can be another build than the command, so a `link` answer is checked, not trusted.
 */
const PRINTED_ANSWER: { readonly [K in OutputKind]: (text: string) => string | undefined } = {
  text: (text) => text,
  link: (text) => {
    let answer: Partial<Record<keyof PreviewSuccess, unknown>>;
    try {
      answer = JSON.parse(text);
    } catch {
      return undefined;
    }
    return answer?.status === "ok" &&
      typeof answer.url === "string" &&
      typeof answer.fullUrl === "string"
      ? answer.url
      : undefined;
  },
};

function causeCode(error: unknown): string | undefined {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if ("code" in e && typeof e.code === "string") return e.code;
  }
  return undefined;
}

function transportFailure({ endpoint, configPath }: ServerLocation, error: unknown): string {
  if (causeCode(error) === "ECONNREFUSED") {
    return `${PROGRAM} is not running at ${endpoint.origin}. The command looks for it at the host and port in ${configPath}, or at the defaults where that file sets none. Start it with \`${bareCallLine("serve")}\`, which runs in the foreground until stopped.`;
  }
  if (error instanceof StreamableHTTPError && error.code === 503) {
    return `${PROGRAM} at ${endpoint.origin} is still starting up. Run the command again in a few seconds.`;
  }
  return `${PROGRAM} at ${endpoint.origin} failed: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Run a client verb against the server at `server` and return the exit
 * code. The answer goes to `out`; a refusal or failure goes to `err`.
 */
export async function runClient(
  invocation: ClientInvocation,
  server: ServerLocation,
  { out, err }: { out: Writable; err: Writable },
): Promise<number> {
  const client = new Client({ name: PROGRAM, version: VERSION });
  try {
    await client.connect(new StreamableHTTPClientTransport(server.endpoint));
    const { verb } = invocation;
    const result = await client.request(
      { method: "tools/call", params: { name: OPERATIONS[verb].tool, arguments: invocation.arguments } },
      CallToolResultSchema,
    );
    const text = textOf(result);
    if (result.isError) {
      err.write(`${text}\n`);
      return 1;
    }
    const answer = PRINTED_ANSWER[OPERATIONS[verb].output](text);
    if (answer === undefined) {
      err.write(`${PROGRAM} at ${server.endpoint.origin} sent an answer it cannot read: ${text}\n`);
      return 1;
    }
    out.write(`${answer}\n`);
    return 0;
  } catch (error: unknown) {
    err.write(`${transportFailure(server, error)}\n`);
    return 1;
  } finally {
    await client.close();
  }
}
