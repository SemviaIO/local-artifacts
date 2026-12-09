import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import type { ServeFlags } from "./config.js";
import { isPreviewSuccess, TOOL } from "./types.js";

export const PROGRAM = "local-artifacts";

/** The version the server and the command report to each other over MCP. */
export const VERSION = "0.1.0";

type Flag =
  | { type: "string"; short?: string; value: string }
  | { type: "boolean"; short?: string };

interface Positional {
  name: string;
  /** The tool argument the word fills. */
  argument: string;
}

interface VerbRow {
  summary: string;
  /** The MCP tool the verb calls on the running server. */
  tool?: string;
  /** What the verb prints from the tool's success text, or undefined when the text holds no answer. */
  answer?: (text: string) => string | undefined;
  positionals: readonly Positional[];
  flags: Readonly<Record<string, Flag>>;
}

function urlOf(text: string): string | undefined {
  try {
    const answer: unknown = JSON.parse(text);
    return isPreviewSuccess(answer) ? answer.url : undefined;
  } catch {
    return undefined;
  }
}

export const VERBS = {
  preview: {
    summary:
      "Print the viewer URL of a .md or .html file. For .md, Mermaid errors print instead of a URL.",
    tool: TOOL.preview,
    answer: urlOf,
    positionals: [{ name: "abs-path", argument: "path" }],
    flags: {},
  },
  list: {
    summary: "Print the .md and .html pages ready to preview, by directory.",
    tool: TOOL.listPaths,
    answer: (text) => text,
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
  | { verb: ClientVerb; arguments: Readonly<Record<string, string>> }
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
  return [PROGRAM, verb, ...row.positionals.map((p) => `<${p.name}>`), ...flags].join(" ");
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

  if (word === "serve") {
    const args = argsOf(word, rest);
    const port = portOf(args?.values.port);
    if (args === undefined || port === "invalid") return refused;
    const { host, tailscale } = args.values;
    return { kind: "run", invocation: { verb: "serve", port, host, tailscale } };
  }

  const args = argsOf(word, rest);
  if (args === undefined) return refused;
  const row: VerbRow = VERBS[word];
  const toolArguments = Object.fromEntries(
    row.positionals.map((p, i) => [p.argument, args.positionals[i]]),
  );
  return { kind: "run", invocation: { verb: word, arguments: toolArguments } };
}
