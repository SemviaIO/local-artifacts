import { execFile } from "node:child_process";
import dns from "node:dns";
import { existsSync } from "node:fs";
import os from "node:os";
import { promisify } from "node:util";

import { AliasTable } from "./aliases.js";
import { endpointOf, loadConfig, originOf, SHORT_LINKS_PATH } from "./config.js";
import { registerMcpRoutes } from "./mcp.js";
import { Renderer } from "./renderer.js";
import { createApp } from "./server.js";
import type { ServeFlags } from "./config.js";
import { PROGRAM } from "./manifest.js";

const execFileAsync = promisify(execFile);

// The renderer, and so every `/mcp` call, waits on `tailscale serve`, which can
// hang under launchd with no GUI/XPC session.
const TAILSCALE_SERVE_TIMEOUT_MS = 10_000;

/**
 * launchd's PATH is bare (/usr/bin:/bin:/usr/sbin:/sbin), so the `tailscale`
 * CLI is not discoverable by name. Probe known install locations, mirroring
 * how run.sh probes for volta.
 */
const TAILSCALE_BIN_CANDIDATES = [
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

export async function serve(flags: ServeFlags): Promise<void> {
  const config = await loadConfig(flags);
  const aliases = await AliasTable.load(SHORT_LINKS_PATH, config.sources);
  const app = createApp(config, aliases);

  // Late-bound renderer — set after listen() so Playwright can reach the server.
  let renderer: Renderer | undefined;

  registerMcpRoutes(app, config, aliases, () => renderer);

  await app.listen({ port: config.port, host: config.host });

  const origin = originOf(config);
  console.log(`${PROGRAM} running at ${origin}/`);
  console.log(`MCP endpoint: ${endpointOf(config).href}`);
  for (const source of config.sources) {
    const tag = source.hidden ? " (hidden)" : "";
    console.log(`  ${source.prefix} → ${source.root}${tag}`);
  }

  if (config.tailscale) {
    // Assigned before `tailscale serve` runs: the host guard admits the
    // tailnet hostname from this point, so a serve rule persisted from an
    // earlier run forwards working requests even if the CLI is slow or hangs.
    config.tailscaleUrl = await resolveTailscaleUrl();
    if (config.tailscaleUrl) {
      console.log(`Tailscale: ${config.tailscaleUrl}`);
      // (Re)establish the tailnet HTTPS proxy on every startup. `tailscale serve`
      // persists its rule in tailscaled, but reboots / app updates / `serve reset`
      // can wipe it -- re-running here keeps the exposure self-healing so the
      // advertised URL never points at a dead listener.
      await ensureServeProxy(config.port);
    }
  }

  // Playwright runs on this machine, so it takes the local origin, not the tailnet one.
  renderer = new Renderer(origin);
  console.log("Playwright renderer ready");
}

/** The tailnet URL of this machine, or undefined when Tailscale is not up. */
async function resolveTailscaleUrl(): Promise<string | undefined> {
  try {
    const tailscaleIp = findTailscaleIp();
    if (!tailscaleIp) {
      console.warn("Warning: No Tailscale interface found. Continuing without Tailscale.");
      return undefined;
    }

    // Reverse DNS lookup via Tailscale's MagicDNS to get the hostname. This
    // derives the URL without `tailscale status`, which can need GUI/XPC under
    // launchd.
    const resolver = new dns.promises.Resolver();
    resolver.setServers(["100.100.100.100"]);
    const hostnames = await resolver.reverse(tailscaleIp);
    const dnsName = hostnames[0]?.replace(/\.$/, "");
    if (!dnsName) {
      return undefined;
    }

    return `https://${dnsName}/`;
  } catch (error: unknown) {
    console.warn("Warning: Tailscale setup failed:", String(error));
  }
  return undefined;
}

/**
 * Runs `tailscale serve --bg` to proxy the tailnet HTTPS endpoint (:443) to the
 * local server. Best-effort: if the CLI is missing or fails (e.g. no GUI/XPC
 * session under launchd), the server still serves locally and advertises the
 * URL, which keeps working as long as a serve rule was configured out of band.
 */
async function ensureServeProxy(port: number): Promise<void> {
  const bin = TAILSCALE_BIN_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!bin) {
    console.warn(
      "Warning: tailscale CLI not found; skipping `tailscale serve`. The advertised URL only works if a serve rule is configured manually.",
    );
    return;
  }
  try {
    await execFileAsync(bin, ["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`], {
      timeout: TAILSCALE_SERVE_TIMEOUT_MS,
    });
    console.log(`Tailscale serve: tailnet :443 → http://127.0.0.1:${port}`);
  } catch (error: unknown) {
    console.warn("Warning: `tailscale serve` failed:", String(error));
  }
}

function findTailscaleIp(): string | undefined {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === "IPv4" && isCGNAT(addr.address)) {
        return addr.address;
      }
    }
  }
  return undefined;
}

/** Tailscale uses the CGNAT range 100.64.0.0/10 (100.64.0.0 – 100.127.255.255). */
function isCGNAT(ip: string): boolean {
  const first = Number(ip.split(".")[0]);
  const second = Number(ip.split(".")[1]);
  return first === 100 && second >= 64 && second <= 127;
}
