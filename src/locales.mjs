import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseYaml } from "./documents.mjs";
import { flattenDefinitions } from "./semantic.mjs";

// Build a deduplicated BCP-47 fallback chain (e.g. fr-CA -> ["en", "fr", "fr-CA"]).
export function buildLocaleChain(locale, baseLocale = "en") {
  const chain = [];
  if (baseLocale) chain.push(baseLocale);
  if (locale && locale !== baseLocale) {
    const baseLang = locale.split("-")[0];
    if (baseLang && !chain.includes(baseLang)) chain.push(baseLang);
    if (!chain.includes(locale)) chain.push(locale);
  }
  return chain;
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
      if (!entry.name.endsWith(".yaml")) continue;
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
  const chain = buildLocaleChain(locale, baseLocale);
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
