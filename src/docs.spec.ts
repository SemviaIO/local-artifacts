import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { renderSkill, SKILL_PATH } from "./docs.js";
import { PROGRAM } from "./manifest.js";
import { parseCommand } from "./verbs.js";

describe("the shipped SKILL.md", () => {
  it("is the renderer's output (run `pnpm render:skill` to refresh it)", async () => {
    expect(await readFile(SKILL_PATH, "utf-8")).toBe(renderSkill());
  });

  it("names only command lines the client accepts", async () => {
    const skill = await readFile(SKILL_PATH, "utf-8");
    const lines = [...skill.matchAll(new RegExp(`\`(${PROGRAM}\\b[^\`]*)\``, "g"))].map((m) => m[1]);

    expect(lines.map((line) => line.split(/\s+/)[1])).toEqual(
      expect.arrayContaining(["preview", "list"]),
    );
    for (const line of lines) {
      expect(parseCommand(line.split(/\s+/).slice(1)).kind, line).toBe("run");
    }
  });
});
