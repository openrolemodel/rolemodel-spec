import { icon, scene } from "./art.mjs";
import { button, esc } from "./views.mjs";
import { describe } from "./model.mjs";
import { equal, validate } from "../src/library.mjs";

const prefix = "rolemodel.systems.v2.";
const dbName = "rolemodel";
const storeName = "systems";
const imported = new Map();
const temporary = new Set();
let dbPromise;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.createObjectStore(storeName, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  }).catch((error) => {
    dbPromise = undefined;
    throw error;
  });
  return dbPromise;
}

function idbGetAll(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result ?? []);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
  });
}

function idbDelete(db, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB delete aborted"));
  });
}

function readLegacyLocalStorage() {
  const records = [];
  let skipped = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const source = validate(JSON.parse(localStorage.getItem(key)));
        if (source.document.kind !== "ruleset" || key !== prefix + source.document.id) throw new Error();
        records.push({ key, id: source.document.id, source, meta: undefined });
      } catch {
        skipped++;
      }
    }
  } catch {
    return { records: [], skipped, unavailable: true };
  }
  return { records, skipped, unavailable: false };
}

export async function restoreSystems() {
  let skipped = 0;
  imported.clear();
  temporary.clear();
  const legacy = readLegacyLocalStorage();
  skipped += legacy.skipped;

  try {
    const db = await openDb();
    const stored = await idbGetAll(db);
    for (const record of stored) {
      try {
        const source = validate(record.source);
        if (source.document.kind !== "ruleset" || record.id !== source.document.id) throw new Error();
        imported.set(source.document.id, { source, meta: record.meta });
      } catch {
        skipped++;
      }
    }
    for (const entry of legacy.records) {
      if (!imported.has(entry.id)) {
        await idbPut(db, { id: entry.id, source: entry.source, meta: entry.meta });
        imported.set(entry.id, { source: entry.source, meta: entry.meta });
      }
      try {
        localStorage.removeItem(entry.key);
      } catch {
        // ignore storage cleanup errors
      }
    }
    return skipped ? "Some saved systems could not be loaded. Open their original files to restore them." : "";
  } catch {
    if (legacy.unavailable) {
      return "Browser storage is unavailable. Imported systems will last for this session.";
    }
    for (const entry of legacy.records) {
      imported.set(entry.id, { source: entry.source, meta: entry.meta });
    }
    return skipped ? "Some saved systems could not be loaded. Open their original files to restore them." : "";
  }
}

export async function remember(source, meta) {
  const id = source.document.id;
  imported.set(id, { source, meta });
  try {
    const db = await openDb();
    await idbPut(db, { id, source, ...(meta && { meta }) });
    temporary.delete(id);
    try {
      localStorage.removeItem(prefix + id);
    } catch {
      // ignore
    }
    return "";
  } catch {
    try {
      localStorage.setItem(prefix + id, JSON.stringify(source));
      temporary.delete(id);
      return "";
    } catch {
      temporary.add(id);
      return "This system is available for this session only. Browser storage is full or unavailable.";
    }
  }
}

export async function forget(source) {
  const id = source.document.id;
  imported.delete(id);
  temporary.delete(id);
  try {
    const db = await openDb();
    await idbDelete(db, id);
  } catch {
    // ignore
  }
  try {
    localStorage.removeItem(prefix + id);
  } catch {
    // ignore
  }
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
  for (const [id, entry] of imported) {
    const label = temporary.has(id)
      ? "This session"
      : (entry.meta?.label ?? "Saved in browser");
    list.push({ source: entry.source, meta: entry.meta, label, removable: true });
  }
  if (current && !list.some((item) => sameSystem(current, item.source)))
    list.push({ source: current, label: "Current character" });
  return list;
}

export function selector(list, characters, catalogEntries = []) {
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
  const installedIds = new Set(list.map((item) => item.source.document.id));
  const featured = catalogEntries
    .map((entry, i) => ({ entry, i }))
    .filter(({ entry }) => !installedIds.has(entry.id));
  const catalogHtml = featured.length
    ? `<div class="catalog-list"><h2>Featured systems</h2>${featured
        .map(
          ({ entry, i }) => `<article class="box catalog-card">
      <div class="row"><h3>${esc(entry.name)}</h3><small>${esc(entry.version)}</small></div>
      <p>${esc(entry.summary || entry.spec || entry.siteUrl)}</p>
      <div class="actions">${button("install-catalog", "Install", "pill", i)}</div>
      <details><summary>Source details</summary><p>${esc(entry.spec || entry.siteUrl)}</p>${entry.license ? `<p>${esc(entry.license)}</p>` : ""}</details>
    </article>`,
        )
        .join("")}</div>`
    : "";
  return `<div class="layout home">
    <section><div class="eyebrow">Game systems</div>
    <h1>Choose a system</h1>
    <p class="intro">${list.length ? "Select a system to create a character, or load another ruleset." : "Load a Rolemodel ruleset to start creating characters."}</p>
    ${cards}
    <div class="box load-system">
      ${button("import", icon("open", 20) + "Load system", list.length ? "pill" : "primary")}
      <p>Choose a ruleset JSON or YAML file. Imported systems are saved in this browser.</p>
      <form class="remote-form" data-form="remote">
        <input name="source" type="text" aria-label="System URL or GitHub package" placeholder="https://… or github.com/owner/repo@tag" />
        <button type="submit" class="pill">Add system</button>
      </form>
      <p class="remote-hint">Supports published pack sites, direct ruleset URLs, or pinned <code>github.com/owner/repo@tag</code> homebrew.</p>
    </div>
    ${catalogHtml}
    </section>
    <aside>${scene()}<div class="info">
    <div class="kicker"><i></i>Character library<i></i></div>
    <h2>Your characters</h2>
    ${characters.length ? characters.map((c) => button("open", esc(c.character.identity.displayName) + `<small>${esc(describe(c).system.name)}${c.character.build.advancement?.attainedLevel ? " · Level " + c.character.build.advancement.attainedLevel : ""}</small>`, "saved-character", c.document.id)).join("") : "<p>Open a character file to continue with its embedded rules. You can also open a template to create a new instance.</p>"}
    ${button("import", icon("open", 18) + "Open character", "pill wide")}
    </div></aside>
  </div>`;
}
