import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AliasTable } from "./aliases.js";
import { CLAUDE_SESSIONS_ROOT, withBuiltinSources } from "./config.js";
import type { ValidatingRenderer } from "./handlers.js";
import { createMcpServer } from "./mcp.js";
import type { RenderResult } from "./renderer.js";
import type { Config } from "./types.js";

/**
 * Records every `render` call so a test can assert the `.html` branch never
 * reaches Playwright — that routing is the bug behind #37, and a stub that
 * only returned a canned result would let a regression pass silently.
 */
class StubRenderer implements ValidatingRenderer {
  calls: { sourceName: string; fileName: string; filePath: string }[] = [];
  result: RenderResult = { status: "ok", html: "<p>ok</p>", mtimeMs: 1 };

  async render(
    sourceName: string,
    fileName: string,
    filePath: string,
  ): Promise<RenderResult> {
    this.calls.push({ sourceName, fileName, filePath });
    return this.result;
  }
}

/**
 * First text block of a tool result, which is all these tools emit. Takes the
 * open shape both `callTool` result variants share, since the legacy
 * `toolResult` variant has no `content` at all.
 */
function textOf(result: Record<string, unknown>): string {
  const blocks = result.content as { type: string; text?: string }[] | undefined;
  const first = blocks?.find((b) => b.type === "text");
  if (!first?.text) throw new Error("tool result carried no text content");
  return first.text;
}

/** A short link to a file in an aliased directory: `<viewer>/s/<id>/<name>`. */
const SHORT_URL = /^http:\/\/127\.0\.0\.1:3333\/s\/([0-9a-hjkmnp-tv-z]{8})\/([^/]+)$/;

function parseShortUrl(url: string): { id: string; name: string } {
  const match = SHORT_URL.exec(url);
  if (!match) throw new Error(`not a short link: ${url}`);
  return { id: match[1], name: match[2] };
}

async function connect(
  config: Config,
  renderer: StubRenderer,
  aliases: AliasTable,
): Promise<Client> {
  const server = createMcpServer(config, renderer, aliases);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "spec", version: "0.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);
  return client;
}

describe("mcp preview", () => {
  let sourceRoot: string;
  let renderer: StubRenderer;
  let client: Client;
  let config: Config;
  let tableDir: string;
  let tableFile: string;
  let aliases: AliasTable;
  let tables = 0;

  beforeAll(async () => {
    sourceRoot = await mkdtemp(path.join(os.tmpdir(), "local-artifacts-mcp-"));
    await writeFile(path.join(sourceRoot, "doc.md"), "# hi\n");
    await writeFile(path.join(sourceRoot, "page.html"), "<h1>hi</h1>\n");
    await writeFile(path.join(sourceRoot, "notes.txt"), "hi\n");
    // Literal dots in a directory name — contained, but a naive `..`
    // substring screen would reject it.
    await mkdir(path.join(sourceRoot, "a..b"));
    await writeFile(path.join(sourceRoot, "a..b", "notes.md"), "# hi\n");

    tableDir = await mkdtemp(path.join(os.tmpdir(), "local-artifacts-mcp-table-"));

    config = {
      sources: [{ prefix: "plans", root: sourceRoot }],
      port: 3333,
      host: "127.0.0.1",
      tailscale: false,
    };
  });

  afterAll(async () => {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(tableDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    renderer = new StubRenderer();
    tableFile = path.join(tableDir, `${++tables}.json`);
    aliases = await AliasTable.load(tableFile, config.sources);
    client = await connect(config, renderer, aliases);
  });

  /** The parsed success object of a `preview` call. */
  async function previewOk(file: string): Promise<{ status: string; url: string; fullUrl: string }> {
    const result = await client.callTool({ name: "preview", arguments: { path: file } });
    expect(result.isError).toBeFalsy();
    return JSON.parse(textOf(result)) as { status: string; url: string; fullUrl: string };
  }

  it("returns a URL for a hosted .html file without invoking the renderer", async () => {
    const body = await previewOk(path.join(sourceRoot, "page.html"));

    expect(body).toEqual({
      status: "ok",
      url: expect.stringMatching(SHORT_URL),
      fullUrl: "http://127.0.0.1:3333/plans/page.html",
    });
    expect(parseShortUrl(body.url).name).toBe("page.html");
    expect(renderer.calls).toEqual([]);
  });

  it("short-links the directory that holds the file", async () => {
    const { id } = parseShortUrl((await previewOk(path.join(sourceRoot, "page.html"))).url);

    expect(aliases.resolve(id)?.root).toBe(sourceRoot);
  });

  it("gives two files in one directory the same id", async () => {
    const page = parseShortUrl((await previewOk(path.join(sourceRoot, "page.html"))).url);
    const doc = parseShortUrl((await previewOk(path.join(sourceRoot, "doc.md"))).url);

    expect(doc.id).toBe(page.id);
    expect(doc.name).toBe("doc");
  });

  it("still renders and validates a .md file, returning its extensionless URL", async () => {
    const body = await previewOk(path.join(sourceRoot, "doc.md"));

    expect(body).toEqual({
      status: "ok",
      url: expect.stringMatching(SHORT_URL),
      fullUrl: "http://127.0.0.1:3333/plans/doc",
    });
    expect(parseShortUrl(body.url).name).toBe("doc");
    expect(renderer.calls).toEqual([
      {
        sourceName: "plans",
        fileName: "doc",
        filePath: path.join(sourceRoot, "doc.md"),
      },
    ]);
  });

  it("surfaces Mermaid errors from the .md branch instead of a URL", async () => {
    renderer.result = {
      status: "error",
      errors: ["Parse error on line 2"],
      mtimeMs: 1,
    };

    const result = await client.callTool({
      name: "preview",
      arguments: { path: path.join(sourceRoot, "doc.md") },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Parse error on line 2");
    // Nothing was minted, so nothing was written.
    await expect(access(tableFile)).rejects.toThrow(/ENOENT/);
  });

  it("rejects an extension that cannot be previewed", async () => {
    const result = await client.callTool({
      name: "preview",
      arguments: { path: path.join(sourceRoot, "notes.txt") },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Only .md and .html files can be previewed");
    expect(renderer.calls).toEqual([]);
  });

  it("blames the extension, not the missing file, for an absent .txt", async () => {
    // Pins extension-before-jail ordering. The existing-`.txt` case above
    // passes under either ordering; only a path that is *both* unsupported
    // and absent distinguishes them, and jail-first would answer ENOENT —
    // implying that creating the file would make the call work.
    const result = await client.callTool({
      name: "preview",
      arguments: { path: path.join(sourceRoot, "no-such.txt") },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Only .md and .html files can be previewed");
    expect(renderer.calls).toEqual([]);
  });

  it("resolves a file whose path contains literal dots in a name", async () => {
    // `path.resolve` has already collapsed real traversals by the time
    // containment is checked, so `a..b/` is a plain directory — it must not
    // be mistaken for an escape attempt.
    const body = await previewOk(path.join(sourceRoot, "a..b", "notes.md"));

    expect(body.fullUrl).toBe("http://127.0.0.1:3333/plans/a..b/notes");
    const { id, name } = parseShortUrl(body.url);
    expect(name).toBe("notes");
    expect(aliases.resolve(id)?.root).toBe(path.join(sourceRoot, "a..b"));
  });

  it("reports a missing file rather than handing back a URL", async () => {
    const result = await client.callTool({
      name: "preview",
      arguments: { path: path.join(sourceRoot, "nope.md") },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("ENOENT");
    expect(renderer.calls).toEqual([]);
  });

  it("rejects `..` segments that climb out of the source", async () => {
    // The complement of the dotted-name case: containment is checked on the
    // resolved path, so a genuine traversal is caught even though nothing
    // screens the relative form for a `..` substring.
    //
    // Concatenated rather than built with `path.join`, which normalises
    // eagerly: it would collapse the climb here in the test and hand the tool
    // a plain out-of-source path, leaving the tool's own resolve — the thing
    // this pins — unexercised.
    const result = await client.callTool({
      name: "preview",
      arguments: { path: `${sourceRoot}/a..b/../../escaped.md` },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not within any configured source");
    expect(renderer.calls).toEqual([]);
  });

  it("rejects a path outside every configured source", async () => {
    const result = await client.callTool({
      name: "preview",
      arguments: { path: path.join(os.tmpdir(), "elsewhere.md") },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not within any configured source");
    expect(renderer.calls).toEqual([]);
  });

  it("declares both hosted formats in the tool descriptions", async () => {
    const { tools } = await client.listTools();

    const preview = tools.find((t) => t.name === "preview");
    expect(preview?.description).toMatch(/^Preview a local Markdown, Mermaid, or HTML file/);
    expect(preview?.description).toContain(".md");
    expect(preview?.description).toContain(".html");
    expect(preview?.inputSchema.properties?.path).toMatchObject({
      description: "Absolute filesystem path to a .md or .html file",
    });

    const listPaths = tools.find((t) => t.name === "list_paths");
    expect(listPaths?.description).toContain(".md");
    expect(listPaths?.description).toContain(".html");
  });

  it("lists a directory that no longer exists as empty", async () => {
    const gone = path.join(tableDir, "gone");
    const withGone = await connect(
      { ...config, sources: [...config.sources, { prefix: "gone", root: gone }] },
      renderer,
      aliases,
    );

    const result = await withGone.callTool({ name: "list_paths", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain(`${gone}/\n  (empty)`);
  });

  it("requires a string `path` argument on `preview`", async () => {
    const { tools } = await client.listTools();

    const preview = tools.find((t) => t.name === "preview");
    expect(preview?.inputSchema).toMatchObject({
      properties: { path: { type: "string" } },
      required: ["path"],
    });
  });

  it("identifies itself as local-artifacts", () => {
    expect(client.getServerVersion()?.name).toBe("local-artifacts");
    expect(client.getInstructions()).toContain("local-artifacts");
  });

  it("tells agents in its instructions that it previews HTML and Artifact pages", () => {
    const instructions = client.getInstructions();

    expect(instructions).toContain("HTML");
    expect(instructions).toContain("Artifact");
    expect(instructions).toContain("`preview`");
    expect(instructions).not.toContain(CLAUDE_SESSIONS_ROOT);
  });

  it("points agents at the session tree only when it is served", async () => {
    const withSessions = await connect(
      { ...config, sources: withBuiltinSources(config.sources) },
      renderer,
      aliases,
    );

    expect(withSessions.getInstructions()).toContain(CLAUDE_SESSIONS_ROOT);
  });
});
