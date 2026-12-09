import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { renderSkill, SKILL_PATH } from "./docs.js";
import { parseCommand } from "./verbs.js";

describe("the shipped SKILL.md", () => {
  it("is the renderer's output (run `pnpm render:skill` to refresh it)", async () => {
    expect(await readFile(SKILL_PATH, "utf-8")).toBe(renderSkill());
  });

  it("names only command lines the client accepts", async () => {
    const skill = await readFile(SKILL_PATH, "utf-8");
    const lines = [...skill.matchAll(/`(local-artifacts\b[^`]*)`/g)].map((m) => m[1]);

    const verbs = lines.map((line) => {
      const parsed = parseCommand(line.split(/\s+/).slice(1));
      if (parsed.kind !== "run") throw new Error(`refused: ${line}`);
      return parsed.invocation.verb;
    });
    expect(new Set(verbs)).toEqual(new Set(["preview", "list"]));
  });
});
