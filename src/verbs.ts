import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import type { ServeFlags } from "./config.js";
import { TOOL } from "./types.js";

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
    tool: TOOL.preview,
    positionals: ["abs-path"],
    flags: {},
  },
  list: {
    summary: "Print the .md and .html pages ready to preview, by directory.",
    tool: TOOL.listPaths,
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

type FlagValues<V extends VerbName> = {
  -readonly [K in keyof (typeof VERBS)[V]["flags"]]?: (typeof VERBS)[V]["flags"][K] extends {
    type: "string";
  }
    ? string
    : boolean;
};

interface VerbArgs<V extends VerbName> {
  values: FlagValues<V>;
  positionals: string[];
}

/** The flags and positionals the row of `verb` accepts, or undefined when the words do not fit it. */
function argsOf<V extends VerbName>(verb: V, words: readonly string[]): VerbArgs<V> | undefined {
  const row: VerbRow = VERBS[verb];
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(row.flags).map(([name, flag]) => [name, { type: flag.type, short: flag.short }]),
  );
  try {
    const { values, positionals } = parseArgs({
      args: [...words],
      options,
      allowPositionals: true,
      strict: true,
    });
    return positionals.length === row.positionals.length
      ? { values: values as FlagValues<V>, positionals }
      : undefined;
  } catch {
    return undefined;
  }
}

function portOf(text: string | undefined): number | undefined | "invalid" {
  if (text === undefined) return undefined;
  return /^\d+$/.test(text) && Number(text) <= 65535 ? Number(text) : "invalid";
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
  const refused: Parsed = { kind: "refused", text: usageOf(word) };

  switch (word) {
    case "preview": {
      const args = argsOf(word, rest);
      return args
        ? { kind: "run", invocation: { verb: "preview", path: args.positionals[0] } }
        : refused;
    }
    case "list":
      return argsOf(word, rest) ? { kind: "run", invocation: { verb: "list" } } : refused;
    case "serve": {
      const args = argsOf(word, rest);
      const port = portOf(args?.values.port);
      if (args === undefined || port === "invalid") return refused;
      const { host, tailscale } = args.values;
      return { kind: "run", invocation: { verb: "serve", port, host, tailscale } };
    }
  }
}
