import { endpointOf, runClient } from "./client.js";
import { CONFIG_PATH, readListenAddress } from "./config.js";
import { PROGRAM } from "./manifest.js";
import { parseCommand } from "./verbs.js";

async function main(): Promise<number> {
  const parsed = parseCommand(process.argv.slice(2));
  switch (parsed.kind) {
    case "help":
      process.stdout.write(`${parsed.text}\n`);
      return 0;
    case "refused":
      process.stderr.write(`${parsed.text}\n`);
      return 2;
  }

  const { invocation } = parsed;
  if (invocation.verb === "serve") {
    // Loaded on demand: fastify, Playwright and the MCP server add about half
    // a second to start-up that the client verbs do not need.
    const { serve } = await import("./serve.js");
    await serve(invocation.flags);
    return 0;
  }
  let endpoint: URL;
  try {
    endpoint = endpointOf(await readListenAddress());
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `${PROGRAM} cannot read the server address from ${CONFIG_PATH}: ${reason}. The file must be JSON, with \`port\` a number and \`host\` a hostname.\n`,
    );
    return 1;
  }
  const server = { endpoint, configPath: CONFIG_PATH };
  return runClient(invocation, server, { out: process.stdout, err: process.stderr });
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
