import { fileURLToPath } from "node:url";

import { defaultVisibleRoots } from "./config.js";
import { callLine, PROGRAM, VERBS, type ClientVerb } from "./verbs.js";

/** Who reads the agent doc, and what that reader can be told. */
export type Door =
  | { kind: "mcp"; directories: string[]; sessionsRoot?: string; viewerUrl: string }
  | { kind: "command"; directories: string[] };

/** How an agent at `door` invokes `verb`, as inline code. */
function call(door: Door, verb: ClientVerb): string {
  return door.kind === "mcp" ? `\`${VERBS[verb].tool}\`` : `\`${callLine(verb)}\``;
}

function workflow(door: Door): string {
  const reload =
    "Editing the file reloads the open page; for HTML, so does editing anything in its directory.";
  if (door.kind === "mcp") {
    return `Workflow: write the file to disk, then call ${call(door, "preview")} with its absolute path and open or share the \`url\` it returns. \`url\` is a short link to the file's directory; \`fullUrl\` is the same page at its full path. ${reload}`;
  }
  return `Workflow: write the file to disk, then run ${call(door, "preview")} and open or share the URL it prints. For Markdown, Mermaid errors print instead of a URL and the exit is non-zero: fix the file and run it again. ${reload}`;
}

function directories(door: Door): string {
  const listed = `Previewable directories: ${door.directories.join(", ")}.`;
  if (door.kind === "command") {
    return `${listed} Also Claude Code session scratchpads: pass their paths exactly as Claude Code prints them. ${call(door, "list")} prints the pages ready to preview.`;
  }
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
  const door: Door = { kind: "command", directories: defaultVisibleRoots() };
  const description = `Preview a local Markdown (Mermaid diagrams validated) or HTML page in the browser and get its viewer URL: write the file under ${door.directories.join(" or ")}, then run \`${callLine("preview")}\`. Use it to show the user a plan, diagram, mockup or report, or a page that should stay local instead of being published as an Artifact.`;
  return `---
name: ${PROGRAM}
description: ${JSON.stringify(description)}
---

${renderAgentDoc(door)}
`;
}
