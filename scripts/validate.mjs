import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { inspectPlan } from "../src/advancement.mjs";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ajv, validateSchema } from "../src/schema.mjs";
import { flattenDefinitions, semanticValidate } from "../src/semantic.mjs";
import { resolve } from "../src/resolver.mjs";
import assert from "node:assert/strict";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");

async function readJson(relativePath) {
  const absolutePath = path.resolve(rootDir, relativePath);
  return JSON.parse(await readFile(absolutePath, "utf8"));
}

async function jsonFiles(relativeDirectory) {
  const directory = path.resolve(rootDir, relativeDirectory);
  return (await readdir(directory))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(relativeDirectory, name));
}

function formatAjvErrors(errors) {
  return (errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message}`).join("; ");
}

function canonicalize(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cannot canonicalize a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  if (typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  throw new Error(`Cannot canonicalize ${typeof value}`);
}

function inputDigest(document) {
  const withoutResolved = { ...document };
  delete withoutResolved.resolved;
  return `sha256:${createHash("sha256").update(canonicalize(withoutResolved)).digest("hex")}`;
}

function validateExpectationShape(document, expectations) {
  const errors = [];
  if (expectations.documentId !== document.document.id) {
    errors.push(`expectations name ${expectations.documentId}, document is ${document.document.id}`);
  }
  const definitions = flattenDefinitions(document.rules.definitions).definitions;
  const steps = document.character.build.advancement.steps;
  const selections = new Set(document.character.build.advancement.selections.map((item) => item.choiceRef));

  for (const testCase of expectations.cases) {
    if (testCase.projectionLevel > (steps.at(-1)?.level ?? 0))
      errors.push(`projection ${testCase.projectionLevel} exceeds plan length`);
    const actualLevels = {};
    for (const { step, conflict } of inspectPlan(steps)) {
      if (conflict || step.level > testCase.projectionLevel) continue;
      actualLevels[step.progressionRef] = (actualLevels[step.progressionRef] ?? 0) + 1;
    }
    for (const [ref, level] of Object.entries(testCase.progressionLevels)) {
      if ((actualLevels[ref] ?? 0) !== level) {
        errors.push(
          `projection ${testCase.projectionLevel} expects ${ref} ${level}, plan gives ${actualLevels[ref] ?? 0}`,
        );
      }
    }
    for (const ref of Object.keys(testCase.values)) {
      if (!definitions[ref])
        errors.push(`projection ${testCase.projectionLevel} expects missing value ${ref}`);
    }
    for (const ref of Object.keys(testCase.selectionStatuses)) {
      if (!selections.has(ref))
        errors.push(`projection ${testCase.projectionLevel} expects unrecorded selection ${ref}`);
    }
    for (const ref of testCase.capabilityRefs) {
      if (definitions[ref]?.kind !== "capability")
        errors.push(`projection ${testCase.projectionLevel} expects missing capability ${ref}`);
    }
  }
  return errors;
}

const conformanceSchema = await readJson("schema/conformance.schema.json");
const validateConformanceSchema = ajv.compile(conformanceSchema);

export async function validateExamples(directory, { core = false } = {}) {
  const valid = path.join(directory, "valid");
  const invalid = path.join(directory, "invalid");
  const conformance = path.join(directory, "conformance");
  let validCount = 0;
  let invalidCount = 0;
  let conformanceCount = 0;
  let currentCacheCount = 0;
  let staleCacheCount = 0;

  for (const relativePath of await jsonFiles(valid)) {
    const document = await readJson(relativePath);
    if (!validateSchema(document)) {
      throw new Error(`${relativePath} failed schema validation: ${formatAjvErrors(validateSchema.errors)}`);
    }
    const semantic = semanticValidate(document);
    if (semantic.errors.length) {
      throw new Error(
        `${relativePath} failed semantic validation: ${semantic.errors.map((item) => `${item.code}: ${item.message}`).join("; ")}`,
      );
    }
    for (const item of semantic.warnings) console.log(`WARN ${relativePath}: ${item.code}: ${item.message}`);
    const digest = inputDigest(document);
    for (const cache of document.resolved ?? []) {
      if (cache.inputDigest === digest) currentCacheCount += 1;
      else {
        staleCacheCount += 1;
        console.warn("Stale cache:", relativePath);
      }
    }
    const yaml = stringifyRolemodel(document, "yaml");
    const restored = parseRolemodel(yaml, "yaml");
    assert.deepEqual(parseRolemodel(stringifyRolemodel(restored, "json"), "json"), document, relativePath);
    validCount += 1;
  }

  const invalidManifest = core ? await readJson(path.join(invalid, "manifest.json")) : [];
  for (const fixture of invalidManifest) {
    const relativePath = path.join(invalid, fixture.file);
    const document = await readJson(relativePath);
    const schemaValid = validateSchema(document);
    if (fixture.stage === "schema") {
      if (schemaValid) throw new Error(`${relativePath} should fail schema validation: ${fixture.reason}`);
    } else {
      if (!schemaValid) {
        throw new Error(
          `${relativePath} should reach semantic validation, but schema failed: ${formatAjvErrors(validateSchema.errors)}`,
        );
      }
      const semantic = semanticValidate(document);
      if (!semantic.errors.length)
        throw new Error(`${relativePath} should fail semantic validation: ${fixture.reason}`);
    }
    invalidCount += 1;
  }

  const conformanceManifest = await readJson(path.join(conformance, "manifest.json"));
  for (const entry of conformanceManifest) {
    const documentPath = path.join(conformance, entry.document);
    const expectationsPath = path.join(conformance, entry.expectations);
    const document = await readJson(documentPath);
    const expectations = await readJson(expectationsPath);
    if (!validateConformanceSchema(expectations)) {
      throw new Error(
        `${expectationsPath} failed schema validation: ${formatAjvErrors(validateConformanceSchema.errors)}`,
      );
    }
    for (const expected of expectations.cases) {
      const actual = resolve(document, { level: expected.projectionLevel });
      for (const group of ["progressionLevels", "values", "selectionStatuses"]) {
        for (const [key, value] of Object.entries(expected[group])) {
          assert.deepEqual(
            actual[group][key],
            value,
            documentPath + " level " + expected.projectionLevel + " " + key,
          );
        }
      }
      assert.deepEqual(Object.keys(actual.capabilities).sort(), [...expected.capabilityRefs].sort());
      if (expected.activeOverride) assert(actual.active.includes(expected.activeOverride.replacementRef));
    }
    const errors = validateExpectationShape(document, expectations);
    if (errors.length) throw new Error(`${expectationsPath} is inconsistent: ${errors.join("; ")}`);
    conformanceCount += expectations.cases.length;
  }

  if (core && (currentCacheCount === 0 || staleCacheCount === 0)) {
    throw new Error("fixtures must cover both a current resolved cache and a stale resolved cache");
  }

  console.log(
    `Validated ${validCount} valid documents, ${invalidCount} rejected fixtures, ` +
      `${conformanceCount} calculation cases, and ${currentCacheCount + staleCacheCount} cache states.`,
  );
}
if (import.meta.main) await validateExamples("examples", { core: true });

export { canonicalize, inputDigest, semanticValidate };
