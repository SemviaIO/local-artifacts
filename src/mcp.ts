import path from "node:path";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { AliasMinter } from "./aliases.js";
import { TOOL, type Config, type PreviewSuccess, type SourceConfig } from "./types.js";
import { CLAUDE_SESSIONS_PREFIX, MCP_PATH, originOf, visibleSources } from "./config.js";
import { renderAgentDoc } from "./docs.js";
import {
  isServedFile,
  listFiles,
  resolvePathToSource,
  resolveSafePath,
} from "./fs.js";
import type { Renderer } from "./renderer.js";
import { PROGRAM, VERSION } from "./verbs.js";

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
  const baseUrl = originOf(config);

  function viewerUrl(): string {
    return (config.tailscaleUrl ?? baseUrl).replace(/\/+$/, "");
  }

  const advertised = visibleSources(config.sources);
  const directories = advertised.map((s) => s.root);

  // The built-in session tree is the one hidden source named in discovery
  // text: nothing else tells an agent its scratchpad is previewable.
  const sessionsRoot = config.sources.find(
    (s) => s.prefix === CLAUDE_SESSIONS_PREFIX,
  )?.root;

  const instructions = renderAgentDoc({
    kind: "mcp",
    directories,
    sessionsRoot,
    viewerUrl: viewerUrl(),
  });

  const server = new Server(
    { name: PROGRAM, version: VERSION },
    { capabilities: { tools: {} }, instructions },
  );

  function pathNotInSourceError(): { content: { type: string; text: string }[]; isError: true } {
    return {
      content: [{
        type: "text",
        text: `Path is not within any configured source directory. Configured directories: ${directories.join(", ")}`,
      }],
      isError: true,
    };
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: TOOL.preview,
        description:
          `Preview a local Markdown, Mermaid, or HTML file (mockups, designs, reports, Claude Code Artifact pages) in the browser: returns "url", a short viewer link, and "fullUrl", the same page at its full path; both live-reload on edit. HTML (.html) returns immediately; its sibling CSS, JS, images and fonts are served, and a fragment with no doctype is wrapped into standards mode. Markdown (.md) is rendered first and its Mermaid diagrams validated — on failure you get an error with details instead of a URL, so fix the file and call again. Directories: ${directories.join(", ")}${sessionsRoot === undefined ? "" : `, and Claude Code session scratchpads under ${sessionsRoot}`}. Viewer: ${viewerUrl()}`,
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
        name: TOOL.listPaths,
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
      case TOOL.preview: {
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

      case TOOL.listPaths: {
        const sections: string[] = [];
        for (const source of advertised) {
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
  app.post(MCP_PATH, async (request, reply) => {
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
  app.get(MCP_PATH, methodNotAllowed);
  app.delete(MCP_PATH, methodNotAllowed);
}
