import { icon, scene } from "./art.mjs";
import { button, esc } from "./views.mjs";
import { describe } from "./model.mjs";
import { equal, validate } from "../src/library.mjs";

const prefix = "rolemodel.systems.v2.";
const imported = new Map();
const temporary = new Set();

export function restoreSystems() {
  let skipped = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const source = validate(JSON.parse(localStorage.getItem(key)));
        if (source.document.kind !== "ruleset" || key !== prefix + source.document.id) throw new Error();
        imported.set(source.document.id, source);
      } catch {
        skipped++;
      }
    }
  } catch {
    return "Browser storage is unavailable. Imported systems will last for this session.";
  }
  return skipped ? "Some saved systems could not be loaded. Open their original files to restore them." : "";
}

export function remember(source) {
  const id = source.document.id;
  imported.set(id, source);
  try {
    localStorage.setItem(prefix + id, JSON.stringify(source));
    temporary.delete(id);
  } catch {
    temporary.add(id);
    return "This system is available for this session only. Browser storage is full or unavailable.";
  }
  return "";
}

export function forget(source) {
  const id = source.document.id;
  if (!temporary.has(id)) localStorage.removeItem(prefix + id);
  temporary.delete(id);
  imported.delete(id);
}

export function sameSystem(a, b) {
  return (
    a === b ||
    (a?.document.systemRef === b?.document.systemRef &&
      equal(a.aliases, b.aliases) &&
      equal(a.rules, b.rules))
  );
}

export function choices(bundled, current) {
  const list = [];
  if (bundled) list.push({ source: bundled, label: "Bundled" });
  for (const [id, source] of imported) {
    list.push({ source, label: temporary.has(id) ? "This session" : "Saved in browser", removable: true });
  }
  if (current && !list.some((item) => sameSystem(current, item.source)))
    list.push({ source: current, label: "Current character" });
  return list;
}

export function selector(list, characters) {
  const cards = list
    .map(({ source, label, removable }, i) => {
      const { system, creation } = describe(source);
      const steps = creation.steps?.map((s) => s.title).join(" · ");
      return `<article class="box system-card">
      <div class="row"><h2>${esc(system.name)}</h2><small>${esc(label)}</small></div>
      <p>${esc(system.presentation?.summary || steps || source.document.id)}</p>
      <div class="actions">${button("start", icon("plus", 18) + "New character", "primary", i)}
      ${button("rules", "Export JSON", "quiet", i)}
      ${button("rules-yaml", "Export YAML", "quiet", i)}
      ${removable ? button("forget", "Remove", "quiet", i) : ""}</div>
      <details><summary>System details</summary><p>${esc(source.document.id)}</p>
      ${Object.values(source.rules.sources)
        .map((s) => `<p>${esc(s.title)} · ${esc(s.version)}</p>`)
        .join("")}</details>
    </article>`;
    })
    .join("");
  return `<div class="layout home">
    <section><div class="eyebrow">Game systems</div>
    <h1>Choose a system</h1>
    <p class="intro">${list.length ? "Select a system to create a character, or load another ruleset." : "Load a Rolemodel ruleset to start creating characters."}</p>
    ${cards}
    <div class="box load-system">${button("import", icon("open", 20) + "Load system", list.length ? "pill" : "primary")}
    <p>Choose a ruleset JSON file. Imported systems are saved in this browser.</p></div>
    </section>
    <aside>${scene()}<div class="info">
    <div class="kicker"><i></i>Character library<i></i></div>
    <h2>Your characters</h2>
    ${characters.length ? characters.map((c) => button("open", esc(c.character.identity.displayName) + `<small>${esc(describe(c).system.name)}${c.character.build.advancement?.attainedLevel ? " · Level " + c.character.build.advancement.attainedLevel : ""}</small>`, "saved-character", c.document.id)).join("") : "<p>Open a character file to continue with its embedded rules. You can also open a template to create a new instance.</p>"}
    ${button("import", icon("open", 18) + "Open character", "pill wide")}
    </div></aside>
  </div>`;
}
