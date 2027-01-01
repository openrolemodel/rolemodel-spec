import { CompilationError, schemaIssues, suggestion } from "./diagnostics.mjs";
import { flattenDefinitions, semanticValidate } from "./semantic.mjs";
import { presentationKey, validatePresentation } from "./presentation.mjs";
import { validateSchema } from "./schema.mjs";

export function validate(doc) {
  if (!validateSchema(doc)) throw new CompilationError(schemaIssues(validateSchema.errors));
  const errors = semanticValidate(doc).errors;
  if (errors.length) {
    const { definitions } = flattenDefinitions(doc.rules.definitions);
    const ids=Object.keys(definitions);
    for (const issue of errors.slice(0,10)) {
      if(issue.code==="reference.missing") {
        const candidates=issue.expectedKind ? ids.filter(id=>definitions[id].kind===issue.expectedKind) : ids;
        issue.help=suggestion(issue.token,candidates) ?? "Check the ID or include the missing definition in this file.";
      }
      if(issue.code.endsWith(".cycle")) issue.help="Remove one dependency in this chain to break the cycle.";
      if(issue.code==="override.chain") issue.help="Have each replacement target an original definition directly.";
      if(issue.code==="modifier.phaseOperation" && issue.allowed?.length) {
        issue.help='Phase "'+issue.phase+'" only supports: '+issue.allowed.join(", ")+".";
      }
      if(issue.code==="definition.missingSource") {
        issue.owner=issue.message.split(" ")[0];
        issue.help="Add sourceRef here or declare it on a parent definition.";
      }
    }
    throw new CompilationError(errors);
  }
  return doc;
}

// Identical embedded dependencies may occur in multiple independently published packs.
export function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}

export function mergeAliases(base = {}, additions = {}) {
  for (const [name, id] of Object.entries(additions))
    if (Object.hasOwn(base, name) && base[name] !== id) throw new Error("Conflicting alias " + name);
  return { ...base, ...additions };
}

// Only this optional profile has defined merge semantics. Leave unrelated
// namespaced extension data alone.
export function mergePresentation(rules, profile) {
  if (profile === undefined) return;
  const target = ((rules.extensions ??= {})[presentationKey] ??= {version:1, views:{}, extensions:{}});
  if (target.version !== 1 || profile.version !== 1) throw new Error("Unsupported presentation version");
  for (const group of ["views", "extensions"]) {
    for (const [id, item] of Object.entries(profile[group])) {
      if (Object.hasOwn(target[group],id) && !equal(target[group][id],item))
        throw new Error("Conflicting revisions of " + id);
      target[group][id] = structuredClone(item);
    }
  }
}

export function compose(doc, supplement, enable = []) {
  validate(supplement);
  if (supplement.document.kind !== "ruleset" || supplement.document.systemRef !== doc.document.systemRef) {
    throw new Error("Incompatible ruleset");
  }
  const next = structuredClone(doc);
  if (supplement.aliases) next.aliases = mergeAliases(next.aliases, supplement.aliases);
  for (const group of ["definitions", "sources", "pins", "publicAliases"]) {
    for (const [id, value] of Object.entries(supplement.rules[group] ?? {})) {
      const bucket = (next.rules[group] ??= {});
      if (Object.hasOwn(bucket, id) && !equal(bucket[id], value))
        throw new Error("Conflicting revisions of " + id);
      bucket[id] = structuredClone(value);
    }
  }
  if (enable.length) {
    if (!next.character?.build) throw new Error("Cannot enable types on a ruleset document");
    next.character.build.typeRefs = [...new Set([...(next.character.build.typeRefs ?? []), ...enable])];
  }
  mergePresentation(next.rules, supplement.rules.extensions?.[presentationKey]);
  delete next.resolved;
  return validatePresentation(validate(next));
}
