---
name: local-artifacts
description: "Preview a local Markdown (Mermaid diagrams validated) or HTML page in the browser and get its viewer URL: write the file under a served directory (by default ~/plans or /tmp/local-artifacts), then run `local-artifacts preview <abs-path>`. Use it to show the user a plan, diagram, mockup or report, or a page that should stay local instead of being published as an Artifact."
---

local-artifacts is a local preview host. It serves Markdown (Mermaid diagrams rendered and validated) and HTML pages (mockups, designs, reports, Claude Code Artifact pages) to a browser, with live reload. Multi-file HTML works: CSS, JS, images, fonts and JSON beside the page are served too, and a fragment page with no doctype is wrapped into standards mode, as claude.ai does at publish time.

Workflow: write the file to disk, then run `local-artifacts preview <abs-path>` and open or share the URL it prints. For Markdown, Mermaid errors print instead of a URL and the exit is non-zero: fix the file and run it again. Editing the file reloads the open page; for HTML, so does editing anything in its directory.

Previewable directories by default: ~/plans, /tmp/local-artifacts. Also Claude Code session scratchpads: pass their paths exactly as Claude Code prints them. `local-artifacts list` prints the directories this server serves, each with the pages ready to preview.

Prefer this over publishing with the Artifact tool when the page should stay local and private, the file should stay on disk, you want live reload while iterating, or the page is not ready to publish. `window.claude.*` runtime capabilities are not available here.
