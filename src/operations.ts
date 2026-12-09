import type { PreviewSuccess } from "./types.js";

interface Parameter {
  /** The word that stands for the value in the command's call line. */
  placeholder: string;
  description: string;
}

/** What an operation answers, and so how the answer crosses the wire. */
export interface Answers {
  text: string;
  link: PreviewSuccess;
}

export type OutputKind = keyof Answers;

interface OperationRow {
  /** The MCP tool name. */
  tool: string;
  /** What `<verb> --help` prints under the call line. */
  summary: string;
  /** Required string arguments, keyed by tool argument name, in call-line order. */
  parameters: Readonly<Record<string, Parameter>>;
  output: OutputKind;
}

/** Each operation an agent can call, through MCP or through the command, keyed by verb. */
export const OPERATIONS = {
  preview: {
    tool: "preview",
    summary:
      "Print the viewer URL of a .md or .html file. For .md, Mermaid errors print instead of a URL.",
    parameters: {
      path: { placeholder: "abs-path", description: "Absolute filesystem path to a .md or .html file" },
    },
    output: "link",
  },
  list: {
    tool: "list_paths",
    summary: "Print the .md and .html pages ready to preview, by directory.",
    parameters: {},
    output: "text",
  },
} as const satisfies Record<string, OperationRow>;

export type OperationName = keyof typeof OPERATIONS;

export function isOperation(word: string): word is OperationName {
  return Object.hasOwn(OPERATIONS, word);
}

export function operationNames(): OperationName[] {
  return Object.keys(OPERATIONS) as OperationName[];
}

export type ArgumentsOf<O extends OperationName> = {
  readonly [P in keyof (typeof OPERATIONS)[O]["parameters"]]: string;
};

export type AnswerOf<O extends OperationName> = Answers[(typeof OPERATIONS)[O]["output"]];

export type Outcome<O extends OperationName> =
  | { ok: true; answer: AnswerOf<O> }
  | { ok: false; refusal: string };

/** One implementation for each operation, typed by its row. */
export type Implementations = {
  readonly [O in OperationName]: (args: ArgumentsOf<O>) => Promise<Outcome<O>>;
};
