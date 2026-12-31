import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseYaml } from "./documents.mjs";
import { flattenDefinitions } from "./semantic.mjs";

// List available BCP-47 locale directories under `<localesRoot>`.
export function listLocaleTags(localesRoot) {
  if (!localesRoot || !existsSync(localesRoot)) return [];
  return readdirSync(localesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function readLocaleMeta(localesRoot, tag) {
  const metaPath = join(localesRoot, tag, "locale.yaml");
  if (!existsSync(metaPath)) return null;
  return parseYaml(readFileSync(metaPath, "utf8")) ?? null;
}

// Build a deduplicated fallback chain, honoring optional `locales/<tag>/locale.yaml`
// `fallback:` lists while preventing cycles.
export function resolveLocaleChain(localesRoot, locale, baseLocale = "en") {
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();

  const visit = (tag) => {
    if (!tag || visited.has(tag) || visiting.has(tag)) return;
    visiting.add(tag);
    const meta = localesRoot ? readLocaleMeta(localesRoot, tag) : null;
    if (meta && meta.fallback !== undefined) {
      const fallbacks = Array.isArray(meta.fallback) ? meta.fallback : [meta.fallback];
      for (const fb of [...fallbacks].reverse()) visit(fb);
    } else {
      const baseLang = tag.split("-")[0];
      if (baseLang && baseLang !== tag) visit(baseLang);
      else if (tag !== baseLocale && baseLocale) visit(baseLocale);
    }
    visiting.delete(tag);
    visited.add(tag);
    ordered.push(tag);
  };

  if (locale) visit(locale);
  else if (baseLocale) visit(baseLocale);
  return ordered;
}

// Build a deduplicated BCP-47 fallback chain (e.g. fr-CA -> ["en", "fr", "fr-CA"]).
export function buildLocaleChain(locale, baseLocale = "en") {
  return resolveLocaleChain(null, locale, baseLocale);
}

function applyCreationPatch(system, creation) {
  if (!system || !creation || typeof creation !== "object") return;
  const target = (system.creation ??= {});
  if (typeof creation.attribution === "string" && creation.attribution.trim()) {
    target.attribution = creation.attribution;
  }
  if (typeof creation.progressionHelp === "string" && creation.progressionHelp.trim()) {
    target.progressionHelp = creation.progressionHelp;
  }
  for (const [stepIdx, stepPatch] of Object.entries(creation.steps ?? {})) {
    const step = target.steps?.[Number(stepIdx)];
    if (!step || !stepPatch || typeof stepPatch !== "object") continue;
    for (const k of ["title", "heading", "help"]) {
      if (typeof stepPatch[k] === "string" && stepPatch[k].trim()) step[k] = stepPatch[k];
    }
    for (const [fieldIdx, fieldPatch] of Object.entries(stepPatch.fields ?? {})) {
      const field = step.fields?.[Number(fieldIdx)];
      if (!field || !fieldPatch || typeof fieldPatch !== "object") continue;
      for (const k of ["label", "help"]) {
        if (typeof fieldPatch[k] === "string" && fieldPatch[k].trim()) field[k] = fieldPatch[k];
      }
    }
  }
}

function applyDefinitionEntries(definitions, namespace, entries) {
  for (const [key, value] of Object.entries(entries)) {
    const targetId = namespace ? `${namespace}.${key}` : key;
    const def = definitions[targetId];
    if (!def) continue;
    if (typeof value === "string" && value.trim()) {
      def.rulesText = value;
    } else if (value && typeof value === "object") {
      if (typeof value.name === "string" && value.name.trim()) def.name = value.name;
      if (typeof value.summary === "string" && value.summary.trim()) {
        (def.presentation ??= {}).summary = value.summary;
      }
      if (typeof value.rulesText === "string" && value.rulesText.trim()) {
        def.rulesText = value.rulesText;
      }
      for (const entry of def.contributions ?? []) {
        const patch = value.contributions?.[entry.id];
        for (const key of ["name", "description"]) {
          if (typeof patch?.[key] === "string" && patch[key].trim()) entry[key] = patch[key];
        }
      }
      if (value.inputs && typeof value.inputs === "object" && Array.isArray(def.track?.inputs)) {
        for (const [inputId, inputPatch] of Object.entries(value.inputs)) {
          const input = def.track.inputs.find((i) => i.id === inputId);
          if (!input || !inputPatch || typeof inputPatch !== "object") continue;
          for (const k of ["label", "help"]) {
            if (typeof inputPatch[k] === "string" && inputPatch[k].trim()) input[k] = inputPatch[k];
          }
        }
      }
    }
  }
}

function applySingleLocaleDir(dir, definitions, system) {
  if (!existsSync(dir)) return false;
  let applied = false;
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const next = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(next);
        continue;
      }
      if (!entry.name.endsWith(".yaml") || entry.name === "locale.yaml") continue;
      const parsed = parseYaml(readFileSync(next, "utf8")) ?? {};
      const { namespace, creation, ...entries } = parsed;
      applyCreationPatch(system, creation);
      applyDefinitionEntries(definitions, namespace, entries);
      applied = true;
    }
  };
  walk(dir);
  return applied;
}

// Apply locale YAML overlays from `<localesRoot>/<tag>/**/*.yaml` in BCP-47 fallback order.
export function applyLocaleOverlay(target, localesRoot, options = {}) {
  const baseLocale = options.baseLocale ?? target?.document?.language ?? "en";
  const locale = options.locale;
  const definitions =
    options.definitions ?? flattenDefinitions(target?.rules?.definitions ?? {}).definitions;
  const system = options.system ?? definitions[target?.document?.systemRef];
  const chain = resolveLocaleChain(localesRoot, locale, baseLocale);
  let appliedAny = false;
  for (const tag of chain) {
    if (applySingleLocaleDir(join(localesRoot, tag), definitions, system)) {
      appliedAny = true;
    }
  }
  if (
    options.stampLanguage !== false &&
    target?.document &&
    (locale || appliedAny)
  ) {
    target.document.language = locale || target.document.language || baseLocale;
  }
  return target;
}
