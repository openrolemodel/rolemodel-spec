import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { validateSchema } from "../src/schema.mjs";
import { semanticValidate } from "../src/semantic.mjs";

for (const name of ["Goblin", "Homebrew"]) {
  const source = "examples/pkl/" + name + ".pkl";
  const file = "examples/valid/" + name.toLowerCase() + "-trial.rolemodel.json";
  const result = JSON.parse(execFileSync("pkl", ["eval", "-f", "json", source]));
  assert(validateSchema(result), JSON.stringify(validateSchema.errors?.slice(0, 2)));
  assert.deepEqual(semanticValidate(result).errors, []);
  if (process.argv.includes("--write")) writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  else assert.deepEqual(result, JSON.parse(readFileSync(file)));
  console.log(source + " matches " + file);
}
