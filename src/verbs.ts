import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import type { ServeFlags } from "./config.js";
import { isOperation, OPERATIONS, operationNames, type OperationName } from "./operations.js";

export const PROGRAM = "local-artifacts";

/** The version the server and the command report to each other over MCP. */
export const VERSION = "0.1.0";

type Flag =
  | { type: "string"; short?: string; value: string }
  | { type: "boolean"; short?: string };

const SERVE = {
  summary: "Start the server. Flags override the config file.",
  flags: {
    port: { type: "string", short: "p", value: "n" },
    host: { type: "string", short: "h", value: "host" },
    tailscale: { type: "boolean", short: "t" },
  },
} as const satisfies { summary: string; flags: Readonly<Record<string, Flag>> };

export type VerbName = OperationName | "serve";

function verbNames(): VerbName[] {
  return [...operationNames(), "serve"];
}

export type Invocation =
  | { verb: OperationName; arguments: Readonly<Record<string, string>> }
  | ({ verb: "serve" } & ServeFlags);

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

/** The exact command line a verb accepts, as an agent should type it. */
export function callLine(verb: VerbName): string {
  const flags = Object.entries(flagsOf(verb)).map(([name, flag]) =>
    flag.type === "string" ? `[--${name} <${flag.value}>]` : `[--${name}]`,
  );
  return [PROGRAM, verb, ...placeholdersOf(verb), ...flags].join(" ");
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

type ServeValues = {
  -readonly [K in keyof typeof SERVE.flags]?: (typeof SERVE.flags)[K] extends { type: "string" }
    ? string
    : boolean;
};

interface VerbArgs {
  values: Record<string, unknown>;
  positionals: string[];
}

/** The flags and positionals `verb` accepts, or undefined when the words do not fit it. */
function argsOf(verb: VerbName, words: readonly string[]): VerbArgs | undefined {
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(flagsOf(verb)).map(([name, flag]) => [name, { type: flag.type, short: flag.short }]),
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

function portOf(text: string | undefined): number | undefined | "invalid" {
  if (text === undefined) return undefined;
  return /^\d+$/.test(text) && Number(text) <= 65535 ? Number(text) : "invalid";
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
    const values = args?.values as ServeValues | undefined;
    const port = portOf(values?.port);
    if (values === undefined || port === "invalid") return refused;
    const { host, tailscale } = values;
    return { kind: "run", invocation: { verb: "serve", port, host, tailscale } };
  }

  const args = argsOf(word, rest);
  if (args === undefined) return refused;
  const toolArguments = Object.fromEntries(
    parametersOf(word).map((name, i) => [name, args.positionals[i]]),
  );
  return { kind: "run", invocation: { verb: word, arguments: toolArguments } };
}
