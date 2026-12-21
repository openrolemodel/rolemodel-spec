import { semanticValidate } from "./semantic.mjs";
import { validateSchema } from "./schema.mjs";

export function validate(doc) {
  if (!validateSchema(doc)) {
    const err = validateSchema.errors[0];
    throw new Error("Invalid Rolemodel document. " + err.instancePath + " " + err.message);
  }
  const errors = semanticValidate(doc).errors;
  if (errors.length) throw new Error(errors[0].message);
  return doc;
}

// Identical embedded dependencies may occur in multiple independently published packs.
function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}

export function compose(doc, supplement, enable = []) {
  validate(supplement);
  if (supplement.document.kind !== "ruleset" || supplement.document.systemRef !== doc.document.systemRef) {
    throw new Error("Incompatible ruleset");
  }
  const next = structuredClone(doc);
  for (const group of ["definitions", "sources", "pins"]) {
    for (const [id, value] of Object.entries(supplement.rules[group] ?? {})) {
      const bucket = (next.rules[group] ??= {});
      if (Object.hasOwn(bucket, id) && !equal(bucket[id], value))
        throw new Error("Conflicting revisions of " + id);
      bucket[id] = structuredClone(value);
    }
  }
  const build = next.character.build;
  build.typeRefs = [...new Set([...(build.typeRefs ?? []), ...enable])];
  delete next.resolved;
  return validate(next);
}
