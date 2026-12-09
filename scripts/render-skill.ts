import { writeFile } from "node:fs/promises";

import { renderSkill, SKILL_PATH } from "../src/docs.js";

await writeFile(SKILL_PATH, renderSkill());
console.log(`wrote ${SKILL_PATH}`);
