// Source names are lexical. Only qualified IDs enter the rule graph.
const segment = /^[A-Za-z][A-Za-z0-9_-]*$/;
const path = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/;
const relative = /^[A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)*$/;

function checkPath(value) {
  if (typeof value !== "string" || !path.test(value)) throw new Error("Invalid namespace " + value);
  return value;
}

function mapping(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a mapping for " + label);
  return Object.entries(value);
}

export function importsOf(using = {}) {
  const names = new Map();
  function bind(name, id) {
    if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(name) || ["true", "false"].includes(name))
      throw new Error("Invalid local name in using for " + id);
    if (names.has(name))
      throw Object.assign(new Error(`Duplicate import ${name} from ${names.get(name)} and ${id}`), {
        issue: {
          code: "using.duplicate",
          token: name,
          help: "Rename one import with a source: LocalName mapping.",
        },
      });
    names.set(name, id);
  }
  for (const [prefix, entries] of mapping(using, "using")) {
    checkPath(prefix);
    if (typeof entries === "string") {
      bind(entries, prefix);
      continue;
    }
    if (!Array.isArray(entries) || !entries.length)
      throw new Error("Expected a namespace alias or non-empty import list for " + prefix);
    for (const entry of entries) {
      const pairs = typeof entry === "string" ? [[entry, entry]] : mapping(entry, "import from " + prefix);
      if (pairs.length !== 1 || !segment.test(pairs[0][0]))
        throw new Error("Expected one named import from " + prefix);
      const [[source, name]] = pairs;
      bind(name, prefix + "." + source);
    }
  }
  return Object.fromEntries(names);
}

// Preserve the ID exactly, including unconventional capitalisation in third-party packs.
export function usingOf(bindings) {
  const groups = new Map();
  // One key cannot hold both a path alias and a list of children. Spell
  // paths out in that case, unless doing so would discard a second name.
  function exactPaths() {
    const paths = new Map();
    for (const [name, id] of Object.entries(bindings)) {
      if (paths.has(id)) return undefined;
      paths.set(id, name);
    }
    return Object.fromEntries(paths);
  }
  for (const [name, id] of Object.entries(bindings)) {
    const dot = id.lastIndexOf(".");
    const leaf = id.slice(dot + 1);
    if (dot < 0 || !segment.test(leaf)) {
      if (groups.has(id)) return exactPaths();
      groups.set(id, name);
      continue;
    }
    const parent = id.slice(0, dot);
    if (!groups.has(parent)) groups.set(parent, []);
    if (!Array.isArray(groups.get(parent))) return exactPaths();
    groups.get(parent).push(leaf === name ? name : { [leaf]: name });
  }
  return Object.fromEntries(groups);
}

export function under(prefix, name) {
  if (!prefix || !relative.test(name)) return name;
  return prefix + "." + name;
}

// Only a declaration body can own inline declarations. Never walk arbitrary
// maps such as lookup cases, presentation metadata or extension data.
export function collectChildren(body) {
  const keys = Object.keys(body).filter((key) => /^\w+\s+\S+$/.test(key));
  if (!keys.length) return body;
  if (Object.hasOwn(body, "definitions"))
    throw new Error("Use inline declarations or a definitions table at this level, not both");
  const fields = { ...body, definitions: {} };
  for (const key of keys) {
    fields.definitions[key] = fields[key];
    delete fields[key];
  }
  return fields;
}

// Public aliases are qualified. Resolve a prefix too, so an alias of a
// resource can address its Current and Maximum children.
export function canonicalId(id, aliases) {
  if (!aliases || typeof id !== "string") return id;
  for (let key = id; key.includes("."); key = key.slice(0, key.lastIndexOf("."))) {
    if (Object.hasOwn(aliases, key)) return aliases[key] + id.slice(key.length);
  }
  return id;
}

export function resolveAliases(entries, known, inherited = {}) {
  const resolved = { ...inherited };
  const pending = new Set();
  function resolve(name) {
    if (pending.has(name)) throw new Error("Circular alias " + name);
    if (Object.hasOwn(resolved, name)) return resolved[name];
    pending.add(name);
    let target = entries[name];
    if (Object.hasOwn(entries, target)) target = resolve(target);
    target = canonicalId(target, resolved);
    if (!known.has(target)) throw new Error(`Alias ${name} must target a definition, got ${target}`);
    pending.delete(name);
    return (resolved[name] = target);
  }
  for (const name of Object.keys(entries)) {
    if (known.has(name) || Object.hasOwn(inherited, name)) throw new Error("Conflicting alias " + name);
    resolve(name);
  }
  return resolved;
}

export function lookup(names, name, known) {
  if (typeof name !== "string") return;
  if (name.includes(".") && known?.has(name)) return name;
  const get = (key) =>
    names instanceof Map ? names.get(key) : Object.hasOwn(names, key) ? names[key] : undefined;
  const exact = get(name);
  if (exact) return exact;
  const dot = name.indexOf(".");
  if (dot < 1) return;
  const prefix = get(name.slice(0, dot));
  const suffix = name.slice(dot + 1);
  if (prefix && /^(?:[A-Za-z][A-Za-z0-9]*\.)*[A-Z][A-Za-z0-9]*$/.test(suffix)) return prefix + "." + suffix;
}

// Namespace blocks group declarations without creating an owning definition.
export function* declarationsIn(table, namespace, imports = {}) {
  if (namespace !== undefined) checkPath(namespace);
  for (const [key, body] of mapping(table, "definitions")) {
    const block = /^namespace\s+(\S+)$/.exec(key);
    if (!block) {
      yield { key, body, namespace, imports };
      continue;
    }
    mapping(body, key);
    const { using, ...children } = body;
    const name = block[1];
    const prefix = namespace && !name.includes(".") ? namespace + "." + name : under(namespace, name);
    yield* declarationsIn(children, prefix, { ...imports, ...importsOf(using) });
  }
}

export function namespaceNames(namespace, ids) {
  const names = Object.create(null);
  if (!namespace) return names;
  const parts = namespace.split(".");
  for (let depth = 1; depth <= parts.length; depth++) {
    const prefix = parts.slice(0, depth).join(".") + ".";
    for (const id of ids) {
      if (!id.startsWith(prefix)) continue;
      const suffix = id.slice(prefix.length);
      if (!/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(suffix)) continue;
      names[suffix] = id;
    }
  }
  return names;
}
