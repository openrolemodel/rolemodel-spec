import { rolemodel, sample } from "../rolemodel.mjs";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { catalog } from "./nimble-catalog.mjs";
import { compileSystem } from "./nimble.mjs";

const books = catalog();
if (books.sample && !process.env.ROLEMODEL_SAMPLE)
  throw new Error("Full Nimble books missing under _references/nimble/json/official. No file written.");
const { validate } = await rolemodel("src/library.mjs");
const path = books.sample ? sample : fileURLToPath(new URL("../local.rolemodel.json", import.meta.url));
const ruleset = validate(compileSystem(books));
await writeFile(path, JSON.stringify(ruleset, null, 2) + "\n");
console.log("Wrote " + path + " with " + books.classes.length + " classes.");
