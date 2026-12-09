import { realpathSync } from "node:fs";
import { isIP } from "node:net";
import node_fs from "node:fs/promises";
import node_os from "node:os";
import node_path from "node:path";

import type { Config, SourceConfig } from "./types.js";
import type { ServeFlags } from "./verbs.js";

const VALID_PREFIX = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

const VALID_HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

const CONFIG_DIR = node_path.join(node_os.homedir(), ".config", "local-artifacts");

export const CONFIG_PATH = node_path.join(CONFIG_DIR, "config.json");

/** The short-link table: one JSON object of id → directory. */
export const SHORT_LINKS_PATH = node_path.join(CONFIG_DIR, "short-links.json");

const DEFAULT_SOURCES: SourceConfig[] = [
  { prefix: "plans", root: "~/plans" },
  { prefix: "claude/plans", root: "~/.claude/plans", hidden: true },
  { prefix: "temp", root: "/tmp/local-artifacts" },
];

/** The sources an agent is told about; hidden ones still resolve by absolute path. */
export function visibleSources(sources: readonly SourceConfig[]): SourceConfig[] {
  return sources.filter((s) => !s.hidden);
}

/** The visible default roots as written, `~` unexpanded, so the text names no one machine. */
export function defaultVisibleRoots(): string[] {
  return visibleSources(DEFAULT_SOURCES).map((s) => s.root);
}

/**
 * Claude Code's per-user session tree, which holds every session's
 * scratchpad and so every Artifact page written before publishing. Spelled
 * the way Claude Code prints scratchpad paths (`/private/tmp/claude-501` on
 * macOS), since the preview tool matches paths lexically.
 */
export const CLAUDE_SESSIONS_ROOT = node_path.join(
  realpathSync("/tmp"),
  // POSIX-only, like the session tree itself.
  `claude-${process.getuid!()}`,
);

export const CLAUDE_SESSIONS_PREFIX = "claude-sessions";

/** URL segment that holds every short link: `/s/<id>/<rest>`. */
export const ALIAS_NAMESPACE = "s";

/**
 * Always served, whatever the config file says: a config that sets
 * `sources` replaces the defaults, so a default entry would vanish from
 * exactly the deployments that have a config file.
 */
const CLAUDE_SESSIONS_SOURCE: SourceConfig = {
  prefix: CLAUDE_SESSIONS_PREFIX,
  root: CLAUDE_SESSIONS_ROOT,
  hidden: true,
};

const DEFAULT_PORT = 3333;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_TAILSCALE = false;

interface RawSource {
  prefix?: unknown;
  root?: unknown;
  hidden?: unknown;
}

interface RawConfig {
  sources?: unknown;
  port?: unknown;
  host?: unknown;
  tailscale?: boolean;
}

function resolveTilde(filePath: string) {
  if (filePath.startsWith("~/")) {
    return node_path.join(node_os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function validatePrefix(prefix: string) {
  if (!VALID_PREFIX.test(prefix)) {
    throw new Error(
      `Invalid source prefix "${prefix}": must be one or more [a-z0-9-] segments joined by "/" (e.g. "plans" or "claude/plans")`,
    );
  }
}

function validateSourceSet(prefixes: string[]) {
  // The short-link namespace overlaps any source that claims it.
  for (const prefix of prefixes) {
    if (prefix === ALIAS_NAMESPACE || prefix.startsWith(ALIAS_NAMESPACE + "/")) {
      throw new Error(
        `Source prefix "${prefix}" is reserved: /${ALIAS_NAMESPACE}/ serves short links`,
      );
    }
  }

  // Reject overlapping prefixes — one cannot be a path-prefix of another.
  // e.g. "plans" + "plans/foo" would produce Fastify route collisions between
  // "/plans/:file" (file under outer) and "/plans/foo/" (listing for inner).
  for (let i = 0; i < prefixes.length; i++) {
    for (let j = i + 1; j < prefixes.length; j++) {
      const [a, b] = [prefixes[i], prefixes[j]];
      if (
        a === b ||
        a.startsWith(b + "/") ||
        b.startsWith(a + "/")
      ) {
        throw new Error(
          `Overlapping source prefixes "${a}" and "${b}": one cannot be a path-prefix of the other`,
        );
      }
    }
  }
}

export function parseSources(raw: unknown): SourceConfig[] {
  if (raw === undefined) {
    return DEFAULT_SOURCES.map((s) => ({ ...s, root: resolveTilde(s.root) }));
  }

  if (!Array.isArray(raw)) {
    throw new Error(
      `Invalid "sources": expected an array of {prefix, root, hidden?} objects. ` +
        `The map shape ({"plans": "~/plans"}) was removed in favor of a list. ` +
        `Example: [{"prefix": "plans", "root": "~/plans"}, {"prefix": "claude/plans", "root": "~/.claude/plans", "hidden": true}]`,
    );
  }

  const sources: SourceConfig[] = raw.map((entry: unknown, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(
        `Invalid "sources[${index}]": expected an object with {prefix, root, hidden?}`,
      );
    }
    const src = entry as RawSource;
    if (typeof src.prefix !== "string") {
      throw new Error(
        `Invalid "sources[${index}].prefix": expected string, got ${typeof src.prefix}`,
      );
    }
    if (typeof src.root !== "string") {
      throw new Error(
        `Invalid "sources[${index}].root": expected string, got ${typeof src.root}`,
      );
    }
    if (src.hidden !== undefined && typeof src.hidden !== "boolean") {
      throw new Error(
        `Invalid "sources[${index}].hidden": expected boolean, got ${typeof src.hidden}`,
      );
    }
    validatePrefix(src.prefix);
    const result: SourceConfig = {
      prefix: src.prefix,
      root: resolveTilde(src.root),
    };
    if (src.hidden === true) result.hidden = true;
    return result;
  });

  validateSourceSet(sources.map((s) => s.prefix));
  return sources;
}

/**
 * Append the built-in sources to the user's. A user prefix that collides
 * with a built-in one fails the same overlap check as any other pair.
 */
export function withBuiltinSources(sources: SourceConfig[]): SourceConfig[] {
  const all = [...sources, CLAUDE_SESSIONS_SOURCE];
  validateSourceSet(all.map((s) => s.prefix));
  return all;
}

async function readConfigFile(): Promise<RawConfig | undefined> {
  try {
    const content = await node_fs.readFile(CONFIG_PATH, "utf-8");
    return JSON.parse(content) as RawConfig;
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return undefined;
    }
    throw error;
  }
}

async function ensureDirectories(sources: SourceConfig[]) {
  await Promise.all(
    sources.map((source) =>
      node_fs.mkdir(source.root, { recursive: true }),
    ),
  );
}

export interface ListenAddress {
  host: string;
  port: number;
}

/** Where the server mounts its MCP endpoint, below its origin. */
export const MCP_PATH = "/mcp";

/** The HTTP origin that reaches a server listening at `address`. */
export function originOf({ host, port }: ListenAddress): string {
  const literal = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${literal}:${port}`;
}

/** The URL of the MCP endpoint of a server listening at `address`. */
export function endpointOf(address: ListenAddress): URL {
  return new URL(`${originOf(address)}${MCP_PATH}`);
}

/**
 * `raw` as a port to listen on and dial, or undefined when it is not one.
 * Port 0 is refused: the server would bind a random port that no client knows.
 */
export function portOf(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 65535
    ? raw
    : undefined;
}

/** `raw` as a host to listen on and dial, or undefined when it is not one. */
export function hostOf(raw: unknown): string | undefined {
  return typeof raw === "string" && (isIP(raw) !== 0 || VALID_HOSTNAME.test(raw)) ? raw : undefined;
}

function listenAddressOf(raw: RawConfig | undefined): ListenAddress {
  const host = hostOf(raw?.host ?? DEFAULT_HOST);
  if (host === undefined) {
    throw new Error(`Invalid "host": expected a hostname or IP address, got ${JSON.stringify(raw?.host)}`);
  }
  const port = portOf(raw?.port ?? DEFAULT_PORT);
  if (port === undefined) {
    throw new Error(`Invalid "port": expected an integer from 1 to 65535, got ${JSON.stringify(raw?.port)}`);
  }
  return { host, port };
}

/** Where the server listens when no flag says otherwise. */
export async function readListenAddress(): Promise<ListenAddress> {
  return listenAddressOf(await readConfigFile());
}

export async function loadConfig(flags: ServeFlags): Promise<Config> {
  const raw = await readConfigFile();
  const address = listenAddressOf(raw);

  const userSources = parseSources(raw?.sources);
  const sources = withBuiltinSources(userSources);
  if (userSources.length === 0) {
    console.warn(
      "No sources configured; only the root index and built-in sources will be served.",
    );
  }
  // Only user roots are created: the session tree belongs to Claude Code,
  // which creates it with its own permissions.
  await ensureDirectories(userSources);

  return {
    sources,
    ...address,
    tailscale: raw?.tailscale ?? DEFAULT_TAILSCALE,
    ...definedOf(flags),
  };
}

/** `value` without its keys that hold undefined, so a spread of it overrides only what it sets. */
function definedOf<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}
