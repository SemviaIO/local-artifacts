import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultVisibleRoots } from "./config.js";
import { PROGRAM } from "./manifest.js";
import { OPERATIONS, type OperationName } from "./operations.js";
import { callLine } from "./verbs.js";

/** Who reads the agent doc, and what that reader can be told. */
export type Door =
  | { kind: "mcp"; directories: string[]; sessionsRoot?: string; viewerUrl: string }
  | { kind: "command"; directories: string[] };

type McpDoor = Extract<Door, { kind: "mcp" }>;

/** How an agent at `door` invokes `verb`, as inline code. */
function call(door: Door, verb: OperationName): string {
  return door.kind === "mcp" ? `\`${OPERATIONS[verb].tool}\`` : `\`${callLine(verb)}\``;
}

/** The MCP tool description of each operation. */
export const TOOL_DESCRIPTIONS: { readonly [O in OperationName]: (door: McpDoor) => string } = {
  preview: (door) =>
    `Preview a local Markdown, Mermaid, or HTML file (mockups, designs, reports, Claude Code Artifact pages) in the browser: returns "url", a short viewer link, and "fullUrl", the same page at its full path; both live-reload on edit. HTML (.html) returns immediately; its sibling CSS, JS, images and fonts are served, and a fragment with no doctype is wrapped into standards mode. Markdown (.md) is rendered first and its Mermaid diagrams validated — on failure you get an error with details instead of a URL, so fix the file and call again. Directories: ${door.directories.join(", ")}${door.sessionsRoot === undefined ? "" : `, and Claude Code session scratchpads under ${door.sessionsRoot}`}. Viewer: ${door.viewerUrl}`,
  list: (door) =>
    `List the Markdown and HTML pages (.md, .html) ready to preview at the top level of each advertised directory, as absolute filesystem paths grouped by directory. Pass one to ${call(door, "preview")} for its URL.`,
};

function workflow(door: Door): string {
  const reload =
    "Editing the file reloads the open page; for HTML, so does editing anything in its directory.";
  if (door.kind === "mcp") {
    return `Workflow: write the file to disk, then call ${call(door, "preview")} with its absolute path and open or share the \`url\` it returns. \`url\` is a short link to the file's directory; \`fullUrl\` is the same page at its full path. ${reload}`;
  }
  return `Workflow: write the file to disk, then run ${call(door, "preview")} and open or share the URL it prints. For Markdown, Mermaid errors print instead of a URL and the exit is non-zero: fix the file and run it again. ${reload}`;
}

function directories(door: Door): string {
  if (door.kind === "command") {
    return `Previewable directories by default: ${door.directories.join(", ")}. Also Claude Code session scratchpads: pass their paths exactly as Claude Code prints them. ${call(door, "list")} prints the directories this server serves, each with the pages ready to preview.`;
  }
  const listed = `Previewable directories: ${door.directories.join(", ")}.`;
  return door.sessionsRoot === undefined
    ? listed
    : `${listed} Also the Claude Code session tree ${door.sessionsRoot}, which holds every session's scratchpad. Pass scratchpad paths exactly as Claude Code prints them.`;
}

/** The text that tells an agent what local-artifacts is and how to use it through `door`. */
export function renderAgentDoc(door: Door): string {
  return [
    `${PROGRAM} is a local preview host. It serves Markdown (Mermaid diagrams rendered and validated) and HTML pages (mockups, designs, reports, Claude Code Artifact pages) to a browser, with live reload. Multi-file HTML works: CSS, JS, images, fonts and JSON beside the page are served too, and a fragment page with no doctype is wrapped into standards mode, as claude.ai does at publish time.`,
    workflow(door),
    directories(door),
    "Prefer this over publishing with the Artifact tool when the page should stay local and private, the file should stay on disk, you want live reload while iterating, or the page is not ready to publish. `window.claude.*` runtime capabilities are not available here.",
    ...(door.kind === "mcp" ? [`Viewer: ${door.viewerUrl}`] : []),
  ].join("\n\n");
}

/** Where the checked-in skill lives; `pnpm render:skill` writes it. */
export const SKILL_PATH = fileURLToPath(
  new URL("../skills/local-artifacts/SKILL.md", import.meta.url),
);

/** The Agent Skills `SKILL.md` that teaches the command, for any machine. */
export function renderSkill(): string {
  // Agent Skills requires a skill's `name` to match its directory name.
  const directory = path.basename(path.dirname(SKILL_PATH));
  if (directory !== PROGRAM) {
    throw new Error(`The skill's directory ${directory} must match its name ${PROGRAM}`);
  }
  const door: Door = { kind: "command", directories: defaultVisibleRoots() };
  const description = `Preview a local Markdown (Mermaid diagrams validated) or HTML page in the browser and get its viewer URL: write the file under a served directory (by default ${door.directories.join(" or ")}), then run \`${callLine("preview")}\`. Use it to show the user a plan, diagram, mockup or report, or a page that should stay local instead of being published as an Artifact.`;
  return `---
name: ${PROGRAM}
description: ${JSON.stringify(description)}
---

${renderAgentDoc(door)}
`;
}
