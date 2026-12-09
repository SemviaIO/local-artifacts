import path from "node:path";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { AliasMinter } from "./aliases.js";
import type { Config, PreviewSuccess, SourceConfig } from "./types.js";
import { CLAUDE_SESSIONS_PREFIX } from "./config.js";
import {
  isServedFile,
  listFiles,
  resolvePathToSource,
  resolveSafePath,
} from "./fs.js";
import type { Renderer } from "./renderer.js";

/**
 * The MCP layer only ever calls `render`, so it depends on that slice rather
 * than the concrete class. Tests substitute a stub to prove the `.html`
 * branch never reaches Playwright.
 */
export type ValidatingRenderer = Pick<Renderer, "render">;

export function createMcpServer(
  config: Config,
  renderer: ValidatingRenderer,
  aliases: AliasMinter,
): Server {
  const baseUrl = `http://${config.host}:${config.port}`;

  function viewerUrl(): string {
    return (config.tailscaleUrl ?? baseUrl).replace(/\/+$/, "");
  }

  // Visible sources are surfaced in tool descriptions and `list_paths`.
  // Hidden sources are excluded from these discovery surfaces, except the
  // built-in session tree below, but remain resolvable via `preview` when
  // given an absolute path under them.
  const visibleSources = config.sources.filter((s) => !s.hidden);

  function sourceListDescription(): string {
    return visibleSources.map((s) => s.root).join(", ");
  }

  // The built-in session tree is the one hidden source named in discovery
  // text: nothing else tells an agent its scratchpad is previewable.
  const sessionsRoot = config.sources.find(
    (s) => s.prefix === CLAUDE_SESSIONS_PREFIX,
  )?.root;

  const instructions = [
    "local-artifacts is a local preview host. It serves Markdown (Mermaid diagrams rendered and validated) and HTML pages (mockups, designs, reports, Claude Code Artifact pages) to a browser, with live reload. Multi-file HTML works: CSS, JS, images, fonts and JSON beside the page are served too, and a fragment page with no doctype is wrapped into standards mode, as claude.ai does at publish time.",
    "Workflow: write the file to disk, then call `preview` with its absolute path and open or share the `url` it returns. `url` is a short link to the file's directory; `fullUrl` is the same page at its full path. Editing the file reloads the open page; for HTML, so does editing anything in its directory.",
    `Previewable directories: ${sourceListDescription()}.` +
      (sessionsRoot === undefined
        ? ""
        : ` Also the Claude Code session tree ${sessionsRoot}, which holds every session's scratchpad. Pass scratchpad paths exactly as Claude Code prints them.`),
    "Prefer this over publishing with the Artifact tool when the page should stay local and private, the file should stay on disk, you want live reload while iterating, or the page is not ready to publish. `window.claude.*` runtime capabilities are not available here.",
    `Viewer: ${viewerUrl()}`,
  ].join("\n\n");

  const server = new Server(
    { name: "local-artifacts", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions },
  );

  function pathNotInSourceError(): { content: { type: string; text: string }[]; isError: true } {
    return {
      content: [{
        type: "text",
        text: `Path is not within any configured source directory. Configured directories: ${sourceListDescription()}`,
      }],
      isError: true,
    };
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "preview",
        description:
          `Preview a local Markdown, Mermaid, or HTML file (mockups, designs, reports, Claude Code Artifact pages) in the browser: returns "url", a short viewer link, and "fullUrl", the same page at its full path; both live-reload on edit. HTML (.html) returns immediately; its sibling CSS, JS, images and fonts are served, and a fragment with no doctype is wrapped into standards mode. Markdown (.md) is rendered first and its Mermaid diagrams validated — on failure you get an error with details instead of a URL, so fix the file and call again. Directories: ${sourceListDescription()}${sessionsRoot === undefined ? "" : `, and Claude Code session scratchpads under ${sessionsRoot}`}. Viewer: ${viewerUrl()}`,
        inputSchema: {
          type: "object" as const,
          properties: {
            path: {
              type: "string",
              description: "Absolute filesystem path to a .md or .html file",
            },
          },
          required: ["path"],
        },
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
      {
        name: "list_paths",
        description:
          "List the Markdown and HTML pages (.md, .html) ready to preview at the top level of each advertised directory, as absolute filesystem paths grouped by directory. Pass one to `preview` for its URL.",
        inputSchema: {
          type: "object" as const,
          properties: {},
        },
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    switch (name) {
      case "preview": {
        const filePath = String(args?.path ?? "");
        if (!path.isAbsolute(filePath)) {
          return {
            content: [{ type: "text", text: "Path must be absolute" }],
            isError: true,
          };
        }

        const match = resolvePathToSource(config.sources, filePath);
        if (!match) return pathNotInSourceError();

        // Extension shape is an argument error, so it is answered before any
        // filesystem work — otherwise a nonexistent `.txt` would come back as
        // ENOENT, implying that creating the file would make the call work.
        if (!isServedFile(match.relative)) {
          return {
            content: [{ type: "text", text: "Only .md and .html files can be previewed" }],
            isError: true,
          };
        }

        // Validate the file exists and isn't a symlink escape
        try {
          await resolveSafePath(match.source.root, match.relative);
        } catch (e) {
          return {
            content: [{ type: "text", text: (e as Error).message }],
            isError: true,
          };
        }

        const isMarkdown = match.relative.endsWith(".md");

        // `.md` is viewed at its extensionless URL; `.html` is served raw at
        // its own name.
        const viewName = isMarkdown
          ? match.relative.slice(0, -3)
          : match.relative;
        const fullUrl = `${viewerUrl()}/${match.source.prefix}/${viewName}`;

        // Only markdown is rendered and validated. Hosted HTML has no
        // viewer shell and so no `[data-render-status]` sentinel for the
        // renderer to wait on, and no Mermaid to validate — routing it
        // through Playwright is what made the tool time out (#37).
        // Its URL falls straight through to the shared success return below,
        // on the strength of the jail check above having proved the file
        // exists.
        if (isMarkdown) {
          // Resolved lexically, not taken from `resolveSafePath`'s return:
          // that value is realpathed, and a source root reached through a
          // symlink (macOS `/var` -> `/private/var`) then names a path other
          // than the one configured. The renderer keys its mtime cache on
          // this string, so it stays in the configured root's vocabulary.
          const safePath = path.resolve(match.source.root, match.relative);
          const result = await renderer.render(match.source.prefix, viewName, safePath);

          if (result.status === "error") {
            const errorList = result.errors
              .map((e, i) => `  ${i + 1}. ${e}`)
              .join("\n");
            return {
              content: [{ type: "text", text: `Mermaid rendering errors — fix and call preview again:\n${errorList}` }],
              isError: true,
            };
          }
        }

        // The short link names the file's directory, so every file in one
        // directory shares an id. Minted only here, once the file has passed
        // validation.
        let short: SourceConfig;
        try {
          short = await aliases.mint(path.dirname(path.resolve(filePath)));
        } catch (e) {
          return {
            content: [{ type: "text", text: `Could not create a short link: ${(e as Error).message}` }],
            isError: true,
          };
        }
        const url = `${viewerUrl()}/${short.prefix}/${path.basename(viewName)}`;

        // One success shape for both formats, so callers parse one thing.
        const success: PreviewSuccess = { status: "ok", url, fullUrl };
        return {
          content: [{ type: "text", text: JSON.stringify(success) }],
        };
      }

      case "list_paths": {
        const sections: string[] = [];
        for (const source of visibleSources) {
          // listFiles now returns dir entries too; this tool's contract
          // is "all hosted files… as absolute paths", so filter to files
          // only. Recursing into subdirectories is a follow-up.
          const entries = await listFiles(source.root);
          const dir = path.resolve(source.root);
          const paths = entries
            .filter((e) => e.kind === "file")
            .map((f) => path.join(dir, f.path));
          sections.push(
            `${dir}/\n${paths.length === 0 ? "  (empty)" : paths.map((p) => `  ${p}`).join("\n")}`,
          );
        }
        return {
          content: [{ type: "text", text: sections.join("\n\n") }],
        };
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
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
  app.post("/mcp", async (request, reply) => {
    const ready = renderer();
    if (!ready) {
      void reply.code(503);
      return { jsonrpc: "2.0", error: { code: -32000, message: "Server starting up" }, id: null };
    }

    const body = request.body as Record<string, unknown>;

    const server = createMcpServer(config, ready, aliases);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);

    await transport.handleRequest(request.raw, reply.raw, body);

    request.raw.on("close", () => {
      void transport.close();
      void server.close();
    });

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
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);
}
