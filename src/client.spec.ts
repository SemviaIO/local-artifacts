import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AliasTable } from "./aliases.js";
import { runClient } from "./client.js";
import type { ValidatingRenderer } from "./handlers.js";
import { registerMcpRoutes } from "./mcp.js";
import { createApp } from "./server.js";
import type { Config } from "./types.js";
import { parseCommand } from "./verbs.js";

const okRenderer: ValidatingRenderer = {
  render: async () => ({ status: "ok", html: "<p>ok</p>", mtimeMs: 1 }),
};

function sink(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  return { stream, text: () => chunks.join("") };
}

async function command(argv: string[], endpoint: URL) {
  const parsed = parseCommand(argv);
  if (parsed.kind !== "run" || parsed.invocation.verb === "serve") {
    throw new Error(`not a client call: ${argv.join(" ")}`);
  }
  const invocation = parsed.invocation;
  const out = sink();
  const err = sink();
  const server = { endpoint, configPath: "/home/someone/.config/local-artifacts/config.json" };
  const code = await runClient(invocation, server, { out: out.stream, err: err.stream });
  return { code, out: out.text(), err: err.text() };
}

describe("the command and MCP", () => {
  let sourceRoot: string;
  let tableDir: string;
  let app: FastifyInstance;
  let endpoint: URL;
  let mcp: Client;

  beforeAll(async () => {
    sourceRoot = await mkdtemp(path.join(os.tmpdir(), "local-artifacts-client-"));
    await writeFile(path.join(sourceRoot, "doc.md"), "# hi\n");
    await writeFile(path.join(sourceRoot, "page.html"), "<h1>hi</h1>\n");
    // The listing orders files by mtime, and two files written back to back can share one.
    await utimes(path.join(sourceRoot, "doc.md"), 1_000, 1_000);
    await utimes(path.join(sourceRoot, "page.html"), 2_000, 2_000);
    tableDir = await mkdtemp(path.join(os.tmpdir(), "local-artifacts-client-table-"));

    const config: Config = {
      sources: [{ prefix: "plans", root: sourceRoot }],
      port: 0,
      host: "127.0.0.1",
      tailscale: false,
    };
    const aliases = await AliasTable.load(path.join(tableDir, "short-links.json"), config.sources);
    app = createApp(config, aliases);
    registerMcpRoutes(app, config, aliases, () => okRenderer);
    await app.listen({ port: 0, host: config.host });
    config.port = (app.server.address() as net.AddressInfo).port;
    endpoint = new URL(`http://127.0.0.1:${config.port}/mcp`);

    mcp = new Client({ name: "spec", version: "0.0.0" });
    await mcp.connect(new StreamableHTTPClientTransport(endpoint));
  });

  afterAll(async () => {
    await mcp.close();
    await app.close();
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(tableDir, { recursive: true, force: true });
  });

  async function mcpText(name: string, args: Record<string, unknown>) {
    const result = await mcp.callTool({ name, arguments: args });
    const blocks = result.content as { type: string; text: string }[];
    return { isError: result.isError === true, text: blocks[0].text };
  }

  it("give one answer for the same arguments", async () => {
    for (const file of ["doc.md", "page.html"]) {
      const filePath = path.join(sourceRoot, file);
      const fromMcp = await mcpText("preview", { path: filePath });
      const { url } = JSON.parse(fromMcp.text) as { url: string };

      expect(await command(["preview", filePath], endpoint)).toEqual({
        code: 0,
        out: `${url}\n`,
        err: "",
      });
    }

    const refusal = await mcpText("preview", { path: "doc.md" });
    expect(refusal.isError).toBe(true);
    expect(await command(["preview", "doc.md"], endpoint)).toEqual({
      code: 1,
      out: "",
      err: `${refusal.text}\n`,
    });

    const listing = await mcpText("list_paths", {});
    expect(await command(["list"], endpoint)).toEqual({
      code: 0,
      out: `${listing.text}\n`,
      err: "",
    });
  });
});

describe("the command with no server", () => {
  it("says the server is not running, where its address came from, and how to start it", async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const { port } = probe.address() as net.AddressInfo;
    await new Promise((resolve) => probe.close(resolve));

    const result = await command(["list"], new URL(`http://127.0.0.1:${port}/mcp`));

    expect(result.code).not.toBe(0);
    expect(result.err).toBe(
      `local-artifacts is not running at http://127.0.0.1:${port}. The command looks for it at the host and port in /home/someone/.config/local-artifacts/config.json, or at the defaults where that file sets none. Start it with \`local-artifacts serve\`, which runs in the foreground until stopped.\n`,
    );
  });
});

describe("the command while the server starts", () => {
  it("says the server is starting up", async () => {
    const tableDir = await mkdtemp(path.join(os.tmpdir(), "local-artifacts-client-table-"));
    const config: Config = { sources: [], port: 0, host: "127.0.0.1", tailscale: false };
    const aliases = await AliasTable.load(path.join(tableDir, "short-links.json"), config.sources);
    const app = createApp(config, aliases);
    registerMcpRoutes(app, config, aliases, () => undefined);
    await app.listen({ port: 0, host: config.host });
    const { port } = app.server.address() as net.AddressInfo;

    try {
      const result = await command(["list"], new URL(`http://127.0.0.1:${port}/mcp`));

      expect(result).toEqual({
        code: 1,
        out: "",
        err: `local-artifacts at http://127.0.0.1:${port} is still starting up. Run the command again in a few seconds.\n`,
      });
    } finally {
      await app.close();
      await rm(tableDir, { recursive: true, force: true });
    }
  });
});

describe("a refused call", () => {
  it.each([[["preview"]], [["preview", "/a.md", "/b.md"]], [["preview", "-x", "/a.md"]]])(
    "prints the usage line for %j",
    (argv) => {
      expect(parseCommand(argv)).toEqual({
        kind: "refused",
        text: "Usage: local-artifacts preview <abs-path>",
      });
    },
  );

  it("prints the usage lines with no verb", () => {
    const parsed = parseCommand([]);

    expect(parsed.kind).toBe("refused");
    expect(parsed.kind === "refused" && parsed.text.split("\n")).toEqual(
      expect.arrayContaining(["Usage:", "  local-artifacts preview <abs-path>"]),
    );
  });
});

describe("serve", () => {
  it("passes its flags on as typed values", () => {
    expect(parseCommand(["serve", "--port", "8080", "-h", "0.0.0.0", "--tailscale"])).toEqual({
      kind: "run",
      invocation: { verb: "serve", flags: { port: 8080, host: "0.0.0.0", tailscale: true } },
    });
  });

  it.each([["abc"], ["70000"]])("refuses --port %s with its usage line", (port) => {
    expect(parseCommand(["serve", "--port", port])).toEqual({
      kind: "refused",
      text: "Usage: local-artifacts serve [--port <n>] [--host <host>] [--tailscale]",
    });
  });
});
