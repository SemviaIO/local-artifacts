import { readFileSync } from "node:fs";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import { isOperation, OPERATIONS, operationNames, type OperationName } from "./operations.js";

// Read at run time: `rootDir` keeps a JSON import of the manifest out of the
// build, and a bundler define does not reach tsx or vitest. Every runner loads
// this module one directory below the manifest.
const manifest: { name: string; version: string } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
);

export const PROGRAM = manifest.name;

/** The version the server and the command report to each other over MCP. */
export const VERSION = manifest.version;

/** What a flag's value is, once read from its word. */
interface FlagValues {
  port: number;
  text: string;
  switch: boolean;
}

type Flag =
  | { kind: "port" | "text"; short: string; placeholder: string }
  | { kind: "switch"; short: string };

/** The value of a flag of each kind, or undefined when the word is not one. */
const FLAG_READERS: { [K in keyof FlagValues]: (raw: unknown) => FlagValues[K] | undefined } = {
  port: (raw) =>
    typeof raw === "string" && /^\d+$/.test(raw) && Number(raw) <= 65535 ? Number(raw) : undefined,
  text: (raw) => (typeof raw === "string" ? raw : undefined),
  switch: (raw) => (typeof raw === "boolean" ? raw : undefined),
};

const SERVE = {
  summary: "Start the server. Flags override the config file.",
  flags: {
    port: { kind: "port", short: "p", placeholder: "n" },
    host: { kind: "text", short: "h", placeholder: "host" },
    tailscale: { kind: "switch", short: "t" },
  },
} as const satisfies { summary: string; flags: Readonly<Record<string, Flag>> };

/** Overrides `serve` takes on its command line; each beats the config file. */
export type ServeFlags = {
  -readonly [K in keyof typeof SERVE.flags]?: FlagValues[(typeof SERVE.flags)[K]["kind"]];
};

export type VerbName = OperationName | "serve";

function verbNames(): VerbName[] {
  return [...operationNames(), "serve"];
}

export type Invocation =
  | { verb: OperationName; arguments: Readonly<Record<string, string>> }
  | { verb: "serve"; flags: ServeFlags };

export type Parsed =
  | { kind: "run"; invocation: Invocation }
  | { kind: "help"; text: string }
  | { kind: "refused"; text: string };

function parametersOf(verb: VerbName): readonly string[] {
  return verb === "serve" ? [] : Object.keys(OPERATIONS[verb].parameters);
}

function placeholdersOf(verb: VerbName): string[] {
  if (verb === "serve") return [];
  const parameters: Readonly<Record<string, { placeholder: string }>> = OPERATIONS[verb].parameters;
  return Object.values(parameters).map((p) => `<${p.placeholder}>`);
}

function flagsOf(verb: VerbName): Readonly<Record<string, Flag>> {
  return verb === "serve" ? SERVE.flags : {};
}

/** The command line that runs `verb` with no optional flag. */
export function bareCallLine(verb: VerbName): string {
  return [PROGRAM, verb, ...placeholdersOf(verb)].join(" ");
}

/** The exact command line a verb accepts, as an agent should type it. */
export function callLine(verb: VerbName): string {
  const flags = Object.entries(flagsOf(verb)).map(([name, flag]) =>
    flag.kind === "switch" ? `[--${name}]` : `[--${name} <${flag.placeholder}>]`,
  );
  return [bareCallLine(verb), ...flags].join(" ");
}

function usageOf(verb: VerbName): string {
  return `Usage: ${callLine(verb)}`;
}

function usageOfAll(): string {
  const lines = verbNames().map((verb) => `  ${callLine(verb)}`);
  return ["Usage:", ...lines].join("\n");
}

function helpOf(verb: VerbName): string {
  const summary = verb === "serve" ? SERVE.summary : OPERATIONS[verb].summary;
  return `${callLine(verb)}\n${summary}`;
}

function isVerb(word: string): word is VerbName {
  return word === "serve" || isOperation(word);
}

interface VerbArgs {
  values: Record<string, unknown>;
  positionals: string[];
}

/** The flags and positionals `verb` accepts, or undefined when the words do not fit it. */
function argsOf(verb: VerbName, words: readonly string[]): VerbArgs | undefined {
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(flagsOf(verb)).map(([name, flag]) => [
      name,
      { type: flag.kind === "switch" ? "boolean" : "string", short: flag.short },
    ]),
  );
  try {
    const { values, positionals } = parseArgs({
      args: [...words],
      options,
      allowPositionals: true,
      strict: true,
    });
    return positionals.length === parametersOf(verb).length
      ? { values, positionals }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The `serve` flags in `values`, or undefined when one holds a value its kind refuses. */
function serveFlagsOf(values: Record<string, unknown>): ServeFlags | undefined {
  const flags: Record<string, unknown> = {};
  for (const [name, flag] of Object.entries<Flag>(SERVE.flags)) {
    if (values[name] === undefined) continue;
    const value = FLAG_READERS[flag.kind](values[name]);
    if (value === undefined) return undefined;
    flags[name] = value;
  }
  return flags as ServeFlags;
}

/** Turn the words after the program name into an invocation, or into the text to print instead. */
export function parseCommand(argv: readonly string[]): Parsed {
  const [word, ...rest] = argv;
  if (word === "--help") {
    const text = verbNames().map(helpOf).join("\n\n");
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
    const flags = args === undefined ? undefined : serveFlagsOf(args.values);
    return flags === undefined ? refused : { kind: "run", invocation: { verb: "serve", flags } };
  }

  const args = argsOf(word, rest);
  if (args === undefined) return refused;
  const toolArguments = Object.fromEntries(
    parametersOf(word).map((name, i) => [name, args.positionals[i]]),
  );
  return { kind: "run", invocation: { verb: word, arguments: toolArguments } };
}
