// The pack can live beside a separate checkout of Rolemodel.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const root = process.env.ROLEMODEL_ROOT
  ? resolve(process.env.ROLEMODEL_ROOT)
  : fileURLToPath(new URL("../../", import.meta.url));
export const rolemodel = (path) => import(pathToFileURL(resolve(root, path)));
export const sample = fileURLToPath(new URL("sample.rolemodel.json", import.meta.url));
const local = fileURLToPath(new URL("local.rolemodel.json", import.meta.url));
export const ruleset = !process.env.ROLEMODEL_SAMPLE && existsSync(local) ? local : sample;
