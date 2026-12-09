import { readFileSync } from "node:fs";

// Read at run time: `rootDir` keeps a JSON import of the manifest out of the
// build, and a bundler define does not reach tsx or vitest. Every runner loads
// this module one directory below the manifest.
const manifest: { name: string; version: string } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
);

export const PROGRAM = manifest.name;

/** The version the server and the command report to each other over MCP. */
export const VERSION = manifest.version;
