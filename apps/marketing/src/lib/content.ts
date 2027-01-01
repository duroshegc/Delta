import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A text from `content/`. Only for pages built ahead of time: the server has no such folder. */
export const readContent = (name: string) => readFileSync(join(process.cwd(), "content", name), "utf8");
