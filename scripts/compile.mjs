import { readFile } from "node:fs/promises";
import { compileModule } from "../src/authoring.mjs";

import { fileFormat, parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";

const args = process.argv.slice(2);
const format = args[0] === "--format" ? args.splice(0, 2)[1] : "json";
const [base, ...modules] = args;
let file = base;
try {
  if (!base || !["json", "yaml"].includes(format))
    throw new Error("Usage: npm run --silent compile -- [--format json|yaml] document [rules.yaml ...]");
  let doc = parseRolemodel(await readFile(base, "utf8"), fileFormat(base),base);
  for (file of modules) doc = compileModule(doc, await readFile(file, "utf8"),{file});
  process.stdout.write(stringifyRolemodel(doc, format));
} catch (error) {
  console.error(file && !error.formatted ? file + ": " + error.message : error.message);
  process.exitCode = 1;
}
