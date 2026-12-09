import type { Writable } from "node:stream";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { originOf, type ListenAddress } from "./config.js";
import { PROGRAM, VERBS, type Invocation } from "./verbs.js";

export type ClientInvocation = Exclude<Invocation, { verb: "serve" }>;

export function endpointOf(address: ListenAddress): URL {
  return new URL(`${originOf(address)}/mcp`);
}

function textOf(result: Record<string, unknown>): string {
  const blocks = result.content as { type: string; text?: string }[] | undefined;
  return blocks?.find((b) => b.type === "text")?.text ?? "";
}

function previewUrl(text: string): string | undefined {
  try {
    const answer: unknown = JSON.parse(text);
    return typeof answer === "object" && answer !== null && "url" in answer && typeof answer.url === "string"
      ? answer.url
      : undefined;
  } catch {
    return undefined;
  }
}

function causeCode(error: unknown): string | undefined {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if ("code" in e && typeof e.code === "string") return e.code;
  }
  return undefined;
}

function transportFailure(endpoint: URL, error: unknown): string {
  if (causeCode(error) === "ECONNREFUSED") {
    return `${PROGRAM} is not running at ${endpoint.origin}. Start it with \`${PROGRAM} serve\`, which runs in the foreground until stopped.`;
  }
  return `${PROGRAM} at ${endpoint.origin} failed: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Run a client verb against the server at `endpoint` and return the exit
 * code. The answer goes to `out`; a refusal or failure goes to `err`.
 */
export async function runClient(
  invocation: ClientInvocation,
  endpoint: URL,
  { out, err }: { out: Writable; err: Writable },
): Promise<number> {
  const client = new Client({ name: PROGRAM, version: "0.1.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(endpoint));
    const result = await client.callTool({
      name: VERBS[invocation.verb].tool,
      arguments: invocation.verb === "preview" ? { path: invocation.path } : {},
    });
    const text = textOf(result);
    if (result.isError) {
      err.write(`${text}\n`);
      return 1;
    }
    const answer = invocation.verb === "preview" ? previewUrl(text) : text;
    if (answer === undefined) {
      err.write(`${PROGRAM} at ${endpoint.origin} answered without a URL: ${text}\n`);
      return 1;
    }
    out.write(`${answer}\n`);
    return 0;
  } catch (error: unknown) {
    err.write(`${transportFailure(endpoint, error)}\n`);
    return 1;
  } finally {
    await client.close();
  }
}
