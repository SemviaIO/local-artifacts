# local-artifacts

A local preview host for you and your agent of choice: rendered Markdown with Mermaid diagrams, and HTML pages — mockups, designs, reports, and Claude Code Artifact pages — viewed in the browser while the files stay on disk.

## Features

- Renders Mermaid diagrams with dark theme support
- GitHub-style markdown rendering with syntax highlighting
- HTML preview: Claude Code Artifact pages render as they do on claude.ai — a fragment page is wrapped into standards mode, and sibling CSS, JS, images, fonts and JSON load by relative path
- Serves the Claude Code session tree, so a page in a session scratchpad is previewable without copying it anywhere
- Config-driven source directories (serve multiple folders)
- Recursive directory browsing — point a source at a tree and navigate it lazily, one directory per request
- Live reload via Server-Sent Events (SSE) — Markdown pages update when the file changes, HTML pages when anything in their directory changes
- Tailscale integration for secure remote access
- Two doors for agents: the `local-artifacts preview <abs-path>` command for any harness with a shell, and an MCP server for clients without one
- Mermaid syntax validation with error feedback
- Dark theme UI styled after GitHub

## Quick start

```bash
bash scripts/setup.sh   # install, build, git hooks, `local-artifacts` on the PATH
local-artifacts serve
```

Open <http://localhost:3333/> in your browser.

The server serves `.md` files (rendered on demand) and `.html` pages (rendered natively by the
browser, with their sibling assets) from the configured source directories.
No build step is needed for content -- write a file, open the URL, and it appears.

## Migrating from agent-md-server

This project was called `agent-md-server`. A machine running the old LaunchAgent migrates once, in this order:

```bash
# 1. Rename the GitHub repo (once, by the org owner).
gh repo rename local-artifacts --repo SemviaIO/agent-md-server --yes
gh repo edit SemviaIO/local-artifacts --description "Local preview host for Markdown, HTML and Claude Code Artifact pages"

# 2. Pull main in the deployment checkout. The post-merge hook rebuilds, then
#    fails to kickstart io.semvia.local-artifacts; that is expected until step 4.
cd ~/projects/SemviaIO/agent-md-server && git pull

# 3. Move the checkout and repoint origin. Run `git worktree repair` only if
#    the checkout has linked worktrees (finishing or removing them first is simpler).
cd .. && mv agent-md-server local-artifacts && cd local-artifacts
git remote set-url origin https://github.com/SemviaIO/local-artifacts.git
git worktree repair

# 4. Swap the LaunchAgent, move ~/.config/agent-md-server, re-register the MCP server.
bash scripts/migrate-from-agent-md-server.sh
```

The script unloads and removes `io.semvia.agent-md-server`, loads `io.semvia.local-artifacts` from this checkout, moves `~/.config/agent-md-server` to `~/.config/local-artifacts` (rewriting `/tmp/agent-md-server` in `config.json`), and swaps the `agent-md-server` MCP registration for `local-artifacts`. It is safe to re-run, and exits non-zero unless only the new LaunchAgent is serving <http://127.0.0.1:3333/>. Run it from a GUI login session: `launchctl bootstrap` fails over SSH. `/tmp/agent-md-server` is left alone; delete it when you like.

## Configuration

The config file lives at `~/.config/local-artifacts/config.json`.

```json
{
  "sources": [
    {"prefix": "plans", "root": "~/plans"},
    {"prefix": "claude/plans", "root": "~/.claude/plans", "hidden": true},
    {"prefix": "temp", "root": "/tmp/local-artifacts"}
  ],
  "port": 3333,
  "host": "127.0.0.1",
  "tailscale": false
}
```

All fields are optional.
Defaults are applied when the config file is missing or a field is omitted.

### Sources

Each source is an object with a URL `prefix` and a filesystem `root`, matching `@fastify/static` conventions.

- `prefix` — one or more `[a-z0-9-]` segments joined by `/`. Each segment becomes a URL path segment — e.g. `claude/plans` is served at `/claude/plans/`.
- `root` — filesystem directory. Supports `~` expansion to the home directory. Created automatically if it does not exist.
- `hidden` — optional boolean (default `false`). When `true`, the source is served normally but omitted from MCP tool descriptions, `list_paths`, and the browser root index (the built-in `claude-sessions` source is still named in the MCP text). Use for fallback directories you want available by absolute-path lookup without advertising them.

Two sources cannot have overlapping prefixes (e.g. `plans` and `plans/foo` would collide) — the server exits at boot with a clear error if this happens. The prefix `s` (and anything under it) is reserved for short links.

Default sources when no config file is present:

| Prefix | Root | Hidden |
|--------|------|:-:|
| `plans` | `~/plans` | |
| `claude/plans` | `~/.claude/plans` | ✓ |
| `temp` | `/tmp/local-artifacts` | |

One source is built in and always served, whether or not `sources` is set:

| Prefix | Root | Hidden |
|--------|------|:-:|
| `claude-sessions` | `/private/tmp/claude-<uid>` on macOS (`/tmp/claude-<uid>` on Linux) | ✓ |

This is the Claude Code session tree, which holds every session's scratchpad, so pages the Artifact tool writes there are previewable in place. The root is the realpath of `/tmp`, matching how Claude Code prints scratchpad paths; pass paths to `preview` in that form. The server does not create this directory — Claude Code does. A user source cannot use the `claude-sessions` prefix.

> **Note:** In v0.1.0 the `sources` field changed from a `{name: path}` map to a list of `{prefix, root, hidden?}` objects. The old shape is rejected at boot with an error pointing to the new shape.

## Server flags

`local-artifacts serve` flags override values from the config file.

| Flag | Short | Description | Default |
|------|-------|-------------|---------|
| `--port` | `-p` | Port to listen on | `3333` |
| `--host` | `-h` | Host to bind to | `127.0.0.1` |
| `--tailscale` | `-t` | Enable Tailscale serve | `false` |

Example:

```bash
local-artifacts serve --port 8080 --tailscale
```

A bare `local-artifacts` prints the usage lines and exits non-zero.

## Command

The command is a client of the running server, so an agent in any harness with a shell can preview a page with no MCP registration. It asks the server's `/mcp` endpoint, at the host and port in the config file, and prints what the MCP tools answer. `serve` flags do not reach the command: to run the server on another port or host, set `port` or `host` in the config file.

| Command | Prints |
|---|---|
| `local-artifacts preview <abs-path>` | The `url` the MCP `preview` tool returns. A refusal (Mermaid errors, a relative path, a path outside the sources, a wrong file type) prints the MCP text on stderr and exits non-zero. |
| `local-artifacts list` | The `list_paths` text. |

A wrong argument prints the usage line, and `<verb> --help` prints the call line and a summary. With no server at the configured address, the command says so and names `local-artifacts serve`; it does not start one.

`skills/local-artifacts/SKILL.md` teaches the command to an agent in the Agent Skills format. Claude Code, Codex and Gemini CLI read it from their skills directory, for example `~/.claude/skills/local-artifacts/SKILL.md`. Neither this repo nor `scripts/setup.sh` installs it there; link or copy the file into the harness's skills directory. The skill and the MCP `instructions` come from one source, `src/docs.ts`; after a change there, run `pnpm render:skill`, or the test suite fails.

## MCP integration

The server exposes an MCP endpoint at `/mcp` over HTTP (Streamable HTTP transport).
Any MCP-compatible agent (Claude Code, Cursor, etc.) can connect to it.

```bash
# Claude Code
claude mcp add --transport http --scope user local-artifacts http://127.0.0.1:3333/mcp
```

The server also sends MCP `instructions` describing it as a local preview host for Markdown and HTML, so agents find it when they need to preview a page. They come from the same source as the shipped skill.

### MCP tools

| Tool | Input | Returns |
|------|-------|---------|
| `preview` | `path`: absolute path to a `.md` or `.html` file under a source | `{"status": "ok", "url": "...", "fullUrl": "..."}`. `url` is a short link, `/s/<id>/<name>`; `fullUrl` is the same page at its full path. For `.md`, Mermaid diagrams are validated first; a parse failure returns the errors instead of a URL. `.html` returns immediately. |
| `list_paths` | none | The `.md` and `.html` files at the top level of each visible source, as absolute paths grouped by directory. |

Both tools are read-only. Hidden sources resolve through `preview` but are left out of `list_paths` and the tool descriptions, except the built-in `claude-sessions` root, which the instructions and the `preview` description name so agents know their scratchpad is previewable.

### Short links

A short link is an alias for a directory: `/s/<id>/<rest>` serves what `/<source>/<directory>/<rest>` serves, with the same viewer, sibling assets, listings and live reload. `preview` mints one for the directory that holds the file, so every file in one directory shares an id. The id is the first eight characters of the lowercase Crockford base32 SHA-256 of the directory's absolute path, so the same directory always gets the same link; if two directories collide, the later id grows by one character.

The table lives in `~/.config/local-artifacts/short-links.json` and survives a restart. On start the server drops each entry whose directory is gone or is no longer inside a configured source. A short link reaches only its own directory, so a page that links to `../other` works at its full path but not at its short link.

### Previewing Claude Code Artifact pages

Write the page (and any CSS, JS, images, fonts or JSON it references by relative path) to the session scratchpad, then call `preview` on the page's absolute path. The page renders as the Artifact tool's published version would: a main page with no `<!doctype` is served inside `<!doctype html>`, `<meta charset="utf-8">` and a viewport meta, as claude.ai does at publish time. Editing the page or any file in its directory reloads the open tab. `window.claude.*` runtime capabilities and typed Artifacts (Slides, Design) are claude.ai-only and not available locally.

## Tailscale

With `--tailscale` (or `"tailscale": true` in the config file), on startup the server
runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>` to expose itself on your
tailnet over HTTPS, and advertises the resulting `https://<host>/` URL via the MCP tools.
This lets you view rendered documents from any device on your Tailscale network.

The serve rule is (re)established on every startup. `tailscale serve` persists its rule in
tailscaled, but reboots, Tailscale app updates, and `tailscale serve reset` can wipe it —
re-running on startup keeps the exposure self-healing, so the advertised URL never points
at a dead listener. The rule is intentionally left in place on exit so the long-running
(launchd) deployment stays reachable across restarts.

The `tailscale` CLI is located by probing known install paths (Homebrew, `/usr/local/bin`,
the Tailscale.app bundle), since launchd's PATH does not include them. If it cannot be found
or the command fails (for example, no GUI/XPC session is available), the server continues
without it and prints a warning; the advertised URL then works only if a serve rule was
configured out of band.

## Security

The server answers only requests addressed to its own hostnames: `localhost`, `127.0.0.1`,
the `--host` it binds to, and the tailnet hostname once Tailscale is set up. Any other `Host`
header gets a 403 before a route runs. This blocks DNS rebinding, where a web page points its
own hostname at `127.0.0.1` to read your files and the MCP endpoint as same-origin.

A short link is jailed to its own directory, which is inside a configured source, so it reaches less than the full path does.

A non-loopback `--host` must be the exact hostname clients put in the URL. Binding a wildcard
address (`0.0.0.0`, `::`) leaves LAN clients, which address the server by an interface IP,
with a 403.

## URL scheme

```
/                              Index (lists all sources)
/:source/                      Listing for a source root
/:source/sub/                  Listing for a sub-directory
/:source/foo                   Rendered markdown (clean URL, no .md)
/:source/sub/foo               Rendered markdown for a nested file
/:source/page.html             Hosted HTML page (skeleton for fragments, live-reload script)
/:source/sub/style.css         Sibling asset of a hosted page (css, js, mjs, json, svg, png,
                               jpg, jpeg, webp, gif, ico, woff, woff2)
/api/:source/                  JSON listing (files + directories)
/api/:source/sub/              JSON listing for a sub-directory
/api/:source/foo.md            Raw markdown content
/api/:source/sub/foo.md        Raw markdown for a nested file
/api/:source/page.html         Raw HTML content
/events/:source/foo.md         SSE stream (emits on file change)
/events/:source/sub/foo.md     SSE stream for a nested file
/events/:source/page.html      SSE stream (emits on any change in the page's directory tree)
/s/:id/...                     Short link: as /:source/... for the aliased directory
/api/s/:id/...                 As /api/:source/... for the aliased directory
/events/s/:id/...              As /events/:source/... for the aliased directory
```

`:source` may itself be a multi-segment prefix (e.g. `claude/plans`), in which case the URLs include each segment — `/claude/plans/foo`, `/api/claude/plans/foo.md`, etc.

Sub-paths under a source are resolved lazily: each listing request reads exactly the directory it lists, with no upfront scan. Listings include `.md` files, `.html` files, and subdirectories (entries carry a `kind: "file" | "dir"` field). Sibling assets are served by URL but never listed. `.html` pages are rendered natively by the browser, without the markdown viewer shell. The viewer route wraps a page at response time, never on disk: a page without a doctype gets a minimal standards-mode skeleton, and every page gets an inline script that reloads it from `/events/`. Because hosted HTML carries its own inline scripts and styles, the strict nonce-based Content-Security-Policy is dropped for HTML responses. Asset responses keep it, plus `X-Content-Type-Options: nosniff`. A request for a missing asset-shaped name that is the clean URL of a markdown file (`schema.json` for `schema.json.md`) gets the viewer. Page live reload ignores changes inside the denylisted directories below. The following directory names are silently omitted from listings as a noise filter, so a source can safely point at a dev tree like `~/projects`:

```
node_modules, .git, dist, build, target, .next, .venv, __pycache__
```

The denylist is a discovery filter only — direct URLs into those directories still resolve via the same `resolveSafePath` jail used by every other read, assets included.

The `/api/` endpoints return JSON (listings) or raw file content (`.md` as `text/markdown`, `.html` as `text/html`, with no skeleton or script).
The `/events/` endpoint opens a persistent SSE connection that sends a `changed` event whenever the file (for `.html`, anything under its directory) is modified on disk.
The HTML views use these APIs internally -- the browser fetches markdown via `/api/`, renders it client-side, and subscribes to `/events/` for live updates.

## Development

```bash
pnpm dev        # Run the server with tsx
pnpm test       # Run the vitest suite
pnpm build      # Build for production
pnpm preflight  # typecheck + test + build — the gate before pushing
```

Requires Node.js >= 22.

On success `preflight` stamps `.preflight-ok` with the validated commit
(gitignored), which the `/ship` push guard reads before allowing a push. The
gates run against the working tree, so the stamp is only written when that tree
is clean — otherwise the sentinel would name a commit whose content was never
what passed. A dirty tree still runs the gates and still reports their result;
it just doesn't earn a stamp.

Tests live beside the code they cover as `src/*.spec.ts` and run in-process:
the MCP suite drives the real tool handlers over
`InMemoryTransport.createLinkedPair()`, and the HTTP suite uses Fastify's
`inject()`. No browser is launched, so the suite stays fast.

### Git hooks

The repo uses checked-in git hooks in `.githooks/`. The setup script configures this automatically, but you can also run it manually:

```bash
git config core.hooksPath .githooks
```

**`post-merge`** — When you pull changes on the `main` branch, automatically rebuilds and restarts the launchd service (`io.semvia.local-artifacts`).

## License

MIT
