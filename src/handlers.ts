import path from "node:path";

import type { AliasMinter } from "./aliases.js";
import { visibleSources } from "./config.js";
import { isServedFile, listFiles, resolvePathToSource, resolveSafePath } from "./fs.js";
import type { Implementations } from "./operations.js";
import type { Renderer } from "./renderer.js";
import type { Config, SourceConfig } from "./types.js";

/**
 * The operations only ever call `render`, so they depend on that slice rather
 * than the concrete class. Tests substitute a stub to prove the `.html`
 * branch never reaches Playwright.
 */
export type ValidatingRenderer = Pick<Renderer, "render">;

/** The operations a server with `config` answers, with links rooted at `viewerUrl`. */
export function createImplementations(
  config: Config,
  viewerUrl: string,
  renderer: ValidatingRenderer,
  aliases: AliasMinter,
): Implementations {
  const advertised = visibleSources(config.sources);
  const directories = advertised.map((s) => s.root);

  return {
    async preview({ path: filePath }) {
      if (!path.isAbsolute(filePath)) {
        return { ok: false, refusal: "Path must be absolute" };
      }

      const match = resolvePathToSource(config.sources, filePath);
      if (!match) {
        return {
          ok: false,
          refusal: `Path is not within any configured source directory. Configured directories: ${directories.join(", ")}`,
        };
      }

      // Extension shape is an argument error, so it is answered before any
      // filesystem work — otherwise a nonexistent `.txt` would come back as
      // ENOENT, implying that creating the file would make the call work.
      if (!isServedFile(match.relative)) {
        return { ok: false, refusal: "Only .md and .html files can be previewed" };
      }

      try {
        await resolveSafePath(match.source.root, match.relative);
      } catch (e) {
        return { ok: false, refusal: (e as Error).message };
      }

      const isMarkdown = match.relative.endsWith(".md");

      // `.md` is viewed at its extensionless URL; `.html` is served raw at
      // its own name.
      const viewName = isMarkdown ? match.relative.slice(0, -3) : match.relative;
      const fullUrl = `${viewerUrl}/${match.source.prefix}/${viewName}`;

      // Only markdown is rendered and validated. Hosted HTML has no
      // viewer shell and so no `[data-render-status]` sentinel for the
      // renderer to wait on, and no Mermaid to validate — routing it
      // through Playwright is what made the tool time out.
      if (isMarkdown) {
        // Resolved lexically, not taken from `resolveSafePath`'s return:
        // that value is realpathed, and a source root reached through a
        // symlink (macOS `/var` -> `/private/var`) then names a path other
        // than the one configured. The renderer keys its mtime cache on
        // this string, so it stays in the configured root's vocabulary.
        const safePath = path.resolve(match.source.root, match.relative);
        const result = await renderer.render(match.source.prefix, viewName, safePath);

        if (result.status === "error") {
          const errorList = result.errors.map((e, i) => `  ${i + 1}. ${e}`).join("\n");
          return {
            ok: false,
            refusal: `Mermaid rendering errors — fix and call preview again:\n${errorList}`,
          };
        }
      }

      // The short link names the file's directory, so every file in one
      // directory shares an id. Minted only here, once the file has passed
      // validation.
      let short: SourceConfig;
      try {
        short = await aliases.mint(path.dirname(path.resolve(filePath)));
      } catch (e) {
        return { ok: false, refusal: `Could not create a short link: ${(e as Error).message}` };
      }
      const url = `${viewerUrl}/${short.prefix}/${path.basename(viewName)}`;

      return { ok: true, answer: { status: "ok", url, fullUrl } };
    },

    async list() {
      const sections: string[] = [];
      for (const source of advertised) {
        const entries = await listFiles(source.root);
        const dir = path.resolve(source.root);
        const paths = entries.filter((e) => e.kind === "file").map((f) => path.join(dir, f.path));
        sections.push(
          `${dir}/\n${paths.length === 0 ? "  (empty)" : paths.map((p) => `  ${p}`).join("\n")}`,
        );
      }
      return { ok: true, answer: sections.join("\n\n") };
    },
  };
}
