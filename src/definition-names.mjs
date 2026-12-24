// Intervening namespace segments remain part of the relative name.
export function childId(parent, name) {
  return parent + "." + name;
}

export function localName(parent, id) {
  if (!id.startsWith(parent + ".")) return;
  const tail = id.slice(parent.length + 1);
  if (/^(?:[a-z][A-Za-z0-9]*\.)*[A-Z][A-Za-z0-9]*$/.test(tail)) return tail;
}

// Collect declarations before resolving any references, including forward references.
export function visibleChildren(parent, group, inherited, known = new Set()) {
  const names = new Map();
  function visit(owner, table, prefix, aliases) {
    for (const [key, def] of Object.entries(table ?? {})) {
      const id = aliases.get(key) ?? (/^[A-Z][A-Za-z0-9]*$/.test(key) ? childId(owner, key) : key);
      const name = localName(owner, id);
      if (!name) continue;
      const path = prefix + name;
      if (!known.has(path)) names.set(path, id);
      if (def?.definitions)
        visit(id, def.definitions, path + ".", new Map([...aliases, ...Object.entries(def.aliases ?? {})]));
    }
  }
  visit(parent, group, "", inherited);
  return names;
}

// Do not choose between unrelated definitions with the same leaf name.
export function checkAmbiguity(name, ids) {
  if (typeof name !== "string" || !/^[A-Z][A-Za-z0-9]*$/.test(name)) return;
  const suffix = childId("", name);
  const candidates = [...ids].filter((id) => id.endsWith(suffix)).sort();
  if (candidates.length < 2) return;
  throw Object.assign(new Error("Ambiguous reference " + name), {
    issue: {
      code: "reference.ambiguous",
      token: name,
      note: "Candidates: " + candidates.join(", "),
      help: "Use the full ID of the intended definition.",
    },
  });
}
