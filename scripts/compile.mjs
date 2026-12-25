import { readFile } from "node:fs/promises";
import { compileModule } from "../src/authoring.mjs";
import { stringifyRolemodel } from "../src/documents.mjs";
import { compilePackage } from "../src/packages.mjs";

const USAGE =
  "Usage: npm run --silent compile -- [--format json|yaml] [--locale tag] [--offline] [--update-lock] [--replace mod=target] [--cache dir] <target> [rules.yaml ...]";

const args = process.argv.slice(2);
let format = "json";
let locale;
let offline = false;
let updateLock = false;
let cacheDir;
const replace = [];
const positional = [];

let file;
try {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg === "--format") {
      format = args[++i];
    } else if (arg === "--locale") {
      locale = args[++i];
      if (!locale) throw new Error("--locale requires a BCP-47 language tag");
    } else if (arg === "--offline") {
      offline = true;
    } else if (arg === "--update-lock") {
      updateLock = true;
    } else if (arg === "--replace") {
      const value = args[++i];
      if (!value) throw new Error("--replace requires <module>=<target>");
      replace.push(value);
    } else if (arg === "--cache") {
      cacheDir = args[++i];
      if (!cacheDir) throw new Error("--cache requires a directory path");
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option "${arg}"\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }

  const [target, ...modules] = positional;
  file = target;
  if (!target || !["json", "yaml"].includes(format)) throw new Error(USAGE);
  let doc = await compilePackage(target, { cwd: process.cwd(), locale, offline, updateLock, replace, cacheDir });
  for (file of modules) doc = compileModule(doc, await readFile(file, "utf8"), { file });
  process.stdout.write(stringifyRolemodel(doc, format));
} catch (error) {
  console.error(file && !error.formatted ? file + ": " + error.message : error.message);
  process.exitCode = 1;
}
