import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import type { ServeFlags } from "./config.js";

export const PROGRAM = "local-artifacts";

type Flag =
  | { type: "string"; short?: string; value: string }
  | { type: "boolean"; short?: string };

interface VerbRow {
  summary: string;
  /** The MCP tool the verb calls on the running server. */
  tool?: string;
  positionals: readonly string[];
  flags: Readonly<Record<string, Flag>>;
}

export const VERBS = {
  preview: {
    summary:
      "Print the viewer URL of a .md or .html file. For .md, Mermaid errors print instead of a URL.",
    tool: "preview",
    positionals: ["abs-path"],
    flags: {},
  },
  list: {
    summary: "Print the .md and .html pages ready to preview, by directory.",
    tool: "list_paths",
    positionals: [],
    flags: {},
  },
  serve: {
    summary: "Start the server. Flags override the config file.",
    positionals: [],
    flags: {
      port: { type: "string", short: "p", value: "n" },
      host: { type: "string", short: "h", value: "host" },
      tailscale: { type: "boolean", short: "t" },
    },
  },
} as const satisfies Record<string, VerbRow>;

export type VerbName = keyof typeof VERBS;

export type ClientVerb = {
  [V in VerbName]: (typeof VERBS)[V] extends { tool: string } ? V : never;
}[VerbName];

export type Invocation =
  | { verb: "preview"; path: string }
  | { verb: "list" }
  | ({ verb: "serve" } & ServeFlags);

export type Parsed =
  | { kind: "run"; invocation: Invocation }
  | { kind: "help"; text: string }
  | { kind: "refused"; text: string };

/** The exact command line a verb accepts, as an agent should type it. */
export function callLine(verb: VerbName): string {
  const row: VerbRow = VERBS[verb];
  const flags = Object.entries(row.flags).map(([name, flag]) =>
    flag.type === "string" ? `[--${name} <${flag.value}>]` : `[--${name}]`,
  );
  return [PROGRAM, verb, ...row.positionals.map((p) => `<${p}>`), ...flags].join(" ");
}

function usageOf(verb: VerbName): string {
  return `Usage: ${callLine(verb)}`;
}

function usageOfAll(): string {
  const lines = (Object.keys(VERBS) as VerbName[]).map((verb) => `  ${callLine(verb)}`);
  return ["Usage:", ...lines].join("\n");
}

function helpOf(verb: VerbName): string {
  return `${callLine(verb)}\n${VERBS[verb].summary}`;
}

function isVerb(word: string): word is VerbName {
  return Object.hasOwn(VERBS, word);
}

/** Turn the words after the program name into an invocation, or into the text to print instead. */
export function parseCommand(argv: readonly string[]): Parsed {
  const [word, ...rest] = argv;
  if (word === "--help") {
    const text = (Object.keys(VERBS) as VerbName[]).map(helpOf).join("\n\n");
    return { kind: "help", text };
  }
  if (word === undefined || !isVerb(word)) {
    return { kind: "refused", text: usageOfAll() };
  }
  if (rest.includes("--help")) {
    return { kind: "help", text: helpOf(word) };
  }

  const row: VerbRow = VERBS[word];
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(row.flags).map(([name, flag]) => [name, { type: flag.type, short: flag.short }]),
  );
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...rest],
      options,
      allowPositionals: true,
      strict: true,
    }) as { values: Record<string, string | boolean | undefined>; positionals: string[] });
  } catch {
    return { kind: "refused", text: usageOf(word) };
  }
  if (positionals.length !== row.positionals.length) {
    return { kind: "refused", text: usageOf(word) };
  }

  switch (word) {
    case "preview":
      return { kind: "run", invocation: { verb: "preview", path: positionals[0] } };
    case "list":
      return { kind: "run", invocation: { verb: "list" } };
    case "serve": {
      const { port, host, tailscale } = values;
      if (typeof port === "string" && !(/^\d+$/.test(port) && Number(port) <= 65535)) {
        return { kind: "refused", text: usageOf(word) };
      }
      return {
        kind: "run",
        invocation: {
          verb: "serve",
          port: typeof port === "string" ? Number(port) : undefined,
          host: typeof host === "string" ? host : undefined,
          tailscale: typeof tailscale === "boolean" ? tailscale : undefined,
        },
      };
    }
  }
}
