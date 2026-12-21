import { rolemodel } from "../rolemodel.mjs";
import { fileURLToPath } from "node:url";
const { validateExamples } = await rolemodel("scripts/validate.mjs");
await validateExamples(fileURLToPath(new URL("../examples", import.meta.url)));
