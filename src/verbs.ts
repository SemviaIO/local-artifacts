import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import { hostOf, portOf } from "./config.js";
import { PROGRAM } from "./manifest.js";
import { OPERATIONS, operationNames, type OperationName } from "./operations.js";
import type { Config } from "./types.js";

/** What a flag's value is, once read from its word. */
interface FlagValues {
  port: number;
  host: string;
  switch: boolean;
}

type Flag = {
  [K in keyof FlagValues]: K extends "switch"
    ? { kind: K; short: string }
    : { kind: K; short: string; placeholder: string };
}[keyof FlagValues];

/** A flag whose value has type `V`. */
type FlagFor<V> = Extract<
  Flag,
  { kind: { [K in keyof FlagValues]: FlagValues[K] extends V ? K : never }[keyof FlagValues] }
>;

/** The value of a flag of each kind, or undefined when the word is not one. */
const FLAG_READERS: { [K in keyof FlagValues]: (raw: unknown) => FlagValues[K] | undefined } = {
  port: (raw) => (typeof raw === "string" && /^\d+$/.test(raw) ? portOf(Number(raw)) : undefined),
  host: hostOf,
  switch: (raw) => (typeof raw === "boolean" ? raw : undefined),
};

const SERVE = {
  summary: "Start the server. Flags override the config file.",
  flags: {
    port: { kind: "port", short: "p", placeholder: "n" },
    host: { kind: "host", short: "h", placeholder: "host" },
    tailscale: { kind: "switch", short: "t" },
  },
} as const satisfies {
  summary: string;
  flags: { readonly [K in keyof Config]?: FlagFor<Config[K]> };
};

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

/** What the command line of a verb holds: its positional parameters and its flags. */
interface Declaration {
  summary: string;
  parameters: Readonly<Record<string, { placeholder: string }>>;
  flags: Readonly<Record<string, Flag>>;
}

function declarationOf(verb: VerbName): Declaration {
  return verb === "serve" ? { ...SERVE, parameters: {} } : { ...OPERATIONS[verb], flags: {} };
}

/** The command line that runs `verb` with no optional flag. */
export function bareCallLine(verb: VerbName): string {
  const placeholders = Object.values(declarationOf(verb).parameters).map(
    (p) => `<${p.placeholder}>`,
  );
  return [PROGRAM, verb, ...placeholders].join(" ");
}

/** The exact command line a verb accepts, as an agent should type it. */
export function callLine(verb: VerbName): string {
  const flags = Object.entries(declarationOf(verb).flags).map(([name, flag]) =>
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
  return `${callLine(verb)}\n${declarationOf(verb).summary}`;
}

function isVerb(word: string): word is VerbName {
  return verbNames().some((verb) => verb === word);
}

interface VerbArgs {
  values: Record<string, unknown>;
  positionals: string[];
}

/** The flags and positionals `verb` accepts, or undefined when the words do not fit it. */
function argsOf(verb: VerbName, words: readonly string[]): VerbArgs | undefined {
  const { parameters, flags } = declarationOf(verb);
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(flags).map(([name, flag]) => [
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
    return positionals.length === Object.keys(parameters).length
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
    Object.keys(declarationOf(word).parameters).map((name, i) => [name, args.positionals[i]]),
  );
  return { kind: "run", invocation: { verb: word, arguments: toolArguments } };
}
