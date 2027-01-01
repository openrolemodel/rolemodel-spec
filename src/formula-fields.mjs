import { canonicalId, lookup, importsOf, usingOf, declarationsIn, namespaceNames, under } from "./namespaces.mjs";
import { propertySlots } from "./protocols.mjs";
import { checkAmbiguity, visibleChildren } from "./definition-names.mjs";
import documentSchema from "../schema/rolemodel.schema.json" with { type: "json" };
import rules from "../schema/rules.schema.json" with { type: "json" };
import expressions from "../schema/expression.schema.json" with { type: "json" };
import { formatExpression, readFormula } from "./author-expression.mjs";
import { CompilationError, issuesOf, suggestion } from "./diagnostics.mjs";
import { equal } from "./library.mjs";
import { ajv } from "./schema.mjs";

const validAliases = ajv.getSchema(rules.$id + "#/$defs/aliases");

const contextPrefix = "rolemodel.context.";
const contextRefRoots = new Set(["owner", "linked", "active", "progressionLevel", "before", "after"]);
const contextFieldRoots = new Set(["event", "movement", "roll", "property", "use", "item", "operation", "input"]);
const contextScalarRoots = new Set(["characterLevel", "attached"]);
const allContextRoots = [...contextRefRoots, ...contextFieldRoots, ...contextScalarRoots].map((r) => "$" + r);

export function expandPropertyKey(key, expandRef) {
  const dot = typeof key === "string" ? key.lastIndexOf(".") : -1;
  if (dot === -1) return key;
  return expandRef(key.slice(0, dot)) + "." + key.slice(dot + 1);
}

export function shortenPropertyKey(key, shortenRef) {
  const dot = typeof key === "string" ? key.lastIndexOf(".") : -1;
  if (dot === -1) return key;
  return shortenRef(key.slice(0, dot)) + "." + key.slice(dot + 1);
}

export function expandContext(name, resolveTarget) {
  if (typeof name !== "string" || !name.startsWith("$")) return undefined;
  const body = name.slice(1);
  const dot = body.indexOf(".");
  const root = dot === -1 ? body : body.slice(0, dot);
  const rest = dot === -1 ? "" : body.slice(dot + 1);
  if (contextScalarRoots.has(root) && dot === -1) return contextPrefix + root;
  if (root === "property" && rest)
    return contextPrefix + "property." + (rest.includes(".") ? expandPropertyKey(rest, resolveTarget) : rest);
  if (root === "owner" && rest.startsWith("active."))
    return contextPrefix + "owner.active." + resolveTarget(rest.slice("active.".length));
  if (contextRefRoots.has(root) && rest) return contextPrefix + root + "." + resolveTarget(rest);
  if (contextFieldRoots.has(root) && rest) return contextPrefix + root + "." + rest;
  throw Object.assign(new Error("Unknown context reference " + name), {
    issue: {
      code: "reference.unknown",
      token: name,
      help:
        suggestion("$" + root, allContextRoots) ??
        "Use a Rolemodel context root such as $roll, $property, $use, $item, $operation, $owner, $linked, $progressionLevel, or $characterLevel.",
    },
  });
}

export function compactContext(id, shortenTarget) {
  if (typeof id !== "string" || !id.startsWith(contextPrefix)) return undefined;
  const body = id.slice(contextPrefix.length);
  const dot = body.indexOf(".");
  const root = dot === -1 ? body : body.slice(0, dot);
  const rest = dot === -1 ? "" : body.slice(dot + 1);
  if (contextScalarRoots.has(root) && dot === -1) return "$" + root;
  if (root === "property" && rest)
    return "$property." + (rest.includes(".") ? shortenPropertyKey(rest, shortenTarget) : rest);
  if (root === "owner" && rest.startsWith("active."))
    return "$" + "owner.active." + shortenTarget(rest.slice("active.".length));
  if (contextRefRoots.has(root) && rest) return "$" + root + "." + shortenTarget(rest);
  if (contextFieldRoots.has(root) && rest) return "$" + root + "." + rest;
  return undefined;
}

// Keep local names separate: they are valid in formulas only, never in a resourceRef.
function scope(aliases, locals, index, explicit = aliases) {
  const { known, publicAliases } = index;
  const canonical = (id) => canonicalId(id, publicAliases);
  const names = new Map();
  for (const [name, id] of aliases) names.set(canonical(id), name);
  const formulaNames = new Map();
  for (const [name, id] of aliases) if (!locals.has(name)) formulaNames.set(canonical(id), name);
  for (const [name, id] of locals) formulaNames.set(id, name);
  const shortenId = (id) => names.get(id) ?? id;
  function resolvePlain(name) {
    const bound = lookup(aliases, name, known);
    if (bound) return canonical(bound);
    if (!name.includes(".") && !name.includes("_") && !name.includes("-")) {
      checkAmbiguity(name, known);
      const help =
        suggestion(name, [...locals.keys(), ...aliases.keys()]) ??
        "Import this name with using or use a qualified ID.";
      throw Object.assign(new Error("Unknown reference " + name), {
        issue: { code: "reference.unknown", token: name, help },
      });
    }
    return canonical(name);
  }
  return {
    aliases,
    index,
    explicit,
    expand: (name) => {
      if (typeof name === "string" && name.startsWith("$")) return expandContext(name, resolvePlain);
      const bound = lookup(aliases, name, known);
      if (bound) return canonical(bound);
      checkAmbiguity(name, known);
      return canonical(name);
    },
    shorten: (id) => names.get(id) ?? compactContext(id, shortenId) ?? id,
    resolve: (name) => {
      if (locals.has(name)) return locals.get(name);
      if (name.startsWith("$")) return expandContext(name, resolvePlain);
      return resolvePlain(name);
    },
    nameOf: (id) => formulaNames.get(id) ?? compactContext(id, shortenId) ?? id,
  };
}

export function checkAliases(aliases) {
  if (!validAliases(aliases)) {
    const issue = validAliases.errors[0];
    throw new Error("Invalid alias " + (issue.propertyName ?? issue.instancePath) + ": " + issue.message);
  }
}

function childScope(parent, aliases) {
  if (aliases === undefined) return parent;
  checkAliases(aliases);
  const bindings = new Map(parent.aliases);
  for (const [name, id] of Object.entries(aliases)) {
    bindings.delete(name);
    bindings.set(name, id);
  }
  return scope(bindings, new Map(), parent.index, new Map([...parent.explicit, ...Object.entries(aliases)]));
}

function operationScope(parent, action) {
  const locals = new Map();
  if (Array.isArray(action?.inputs)) {
    for (const input of action.inputs) {
      if (!input?.id) continue;
      const id = "rolemodel.context.operation." + input.id;
      locals.set(input.id, id);
      if (input.type === "selection") locals.set(input.id + ".results", id + ".results");
    }
    if (action.inputs.some((f) => f?.type === "components"))
      locals.set("$total", "rolemodel.context.operation.total");
  }
  return scope(parent.aliases, locals, parent.index, parent.explicit);
}

function contributionInputScope(parent, input) {
  if (!input?.id) return parent;
  return scope(
    parent.aliases,
    new Map([[input.id, "rolemodel.context.operation.selection"]]),
    parent.index,
    parent.explicit,
  );
}

function compact(node, bindings) {
  if (node.kind === "literal") {
    const value = node.value;
    if (typeof value === "string") return value.startsWith("=") ? "=" + value : value;
    if (typeof value === "boolean" || Number.isFinite(value)) return value;
  }
  if (node.kind === "reference") {
    const name = bindings.nameOf(node.ref);
    if (name && /^[A-Za-z$][A-Za-z0-9_.]*$/.test(name) && bindings.resolve(name) === node.ref) {
      return "=" + name;
    }
  }
  const text = formatExpression(node, 0, bindings.nameOf);
  if (text) {
    try {
      if (equal(readFormula("=" + text, bindings.resolve), node)) return "=" + text;
    } catch {
      // Keep structured expressions for unsupported IDs or oversized formulas.
    }
  }
  return node;
}

// Follow only the rule schemas' expression references. In particular, "value"
// can mean a formula, an ordinary literal or extension data in different places.
function transform(value, schema, encode, path, bindings, root, issues, context, selfId) {
  if (!schema || typeof schema !== "object") return value;
  if (schema.$ref === rules.$id || schema.$ref?.startsWith(rules.$id + "#")) {
    root = rules;
    schema = schema.$ref === rules.$id ? rules : { $ref: schema.$ref.slice(rules.$id.length) };
  }
  while (schema.$ref?.startsWith("#/") || (schema.if?.type === "array" && schema.then && schema.else)) {
    if (schema.$ref?.startsWith("#/")) {
      schema = schema.$ref
        .slice(2)
        .split("/")
        .reduce((target, key) => target[key], root);
    } else {
      schema = Array.isArray(value) ? schema.then : schema.else;
    }
  }
  if (schema === rules.$defs.aliases || schema === rules.$defs.bundle.properties.publicAliases) return value;
  const reference = encode ? bindings.shorten : bindings.expand;
  if (schema.$ref === expressions.$id + "#/$defs/identifier") return reference(value);
  const ref = schema.$ref;
  if (ref === expressions.$id || ref === expressions.$id + "#/$defs/expression") {
    try {
      return encode ? compact(value, bindings) : expandExpression(value, bindings);
    } catch (error) {
      if (encode) throw error;
      for (const issue of issuesOf(error)) issues.push({ ...issue, path });
      if (issues.length >= 10) throw new CompilationError(issues);
      return value;
    }
  }
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value))
    return schema.items
      ? value.map((item, i) =>
          transform(
            item,
            schema.items,
            encode,
            path + "[" + i + "]",
            bindings,
            root,
            issues,
            context,
            selfId,
          ),
        )
      : value;
  // Mechanics are discriminated by kind.
  if (schema.oneOf && !schema.properties)
    schema = schema.oneOf.find(
      (option) =>
        option.type === "object" && (!option.properties.kind || option.properties.kind.const === value.kind),
    );
  if (!schema?.properties && typeof schema?.additionalProperties !== "object") return value;
  if (!encode && schema === rules.$defs.milestone && Object.hasOwn(value, "grants")) {
    const { grants, ...rest } = value;
    if (rest.grantRefs) throw new Error("Specify grants only once at " + path);
    value = { ...rest, grantRefs: grants };
  }
  let inner = bindings;
  let innerSelfId = selfId;
  if (schema === rules.$defs.definition) {
    innerSelfId = typeof value.id === "string" ? (encode ? value.id : bindings.expand(value.id)) : undefined;
    if (!encode && value.kind === "query") {
      const filterKeys = [
        "scope",
        "kind",
        "conformsTo",
        "where",
        "category",
        "within",
        "sourceRef",
        "activation",
        "in",
        "exclude",
        "tagsAll",
        "tagsAny",
        "tagsNone",
        "allOf",
        "anyOf",
        "not",
      ];
      const hasInline = filterKeys.some(
        (k) => Object.hasOwn(value, k) && k !== "kind" && !(value.query && k === "sourceRef"),
      );
      if (hasInline) {
        if (value.query)
          throw new Error("Specify query fields either inline or under query at " + path);
        const rest = { ...value };
        const queryObj = {};
        for (const k of filterKeys) {
          if (k === "kind") continue;
          if (Object.hasOwn(rest, k)) {
            queryObj[k] = rest[k];
            delete rest[k];
          }
        }
        value = { ...rest, query: queryObj };
      }
      if (!value.query && value.definitions) {
        const children = Object.values(value.definitions);
        if (children.length) {
          const selectable = new Set(rules.$defs.query.properties.kind.then.items.enum);
          const childKinds = [...new Set(children.map((c) => c?.kind))];
          if (childKinds.length !== 1 || !selectable.has(childKinds[0]))
            throw new Error(
              `Query ${innerSelfId} has mixed or non-selectable child definitions (${childKinds.join(", ")}). Specify filter fields explicitly.`,
            );
          value = {
            ...value,
            query: { kind: childKinds[0], within: "self" },
          };
        }
      }
    }
    if (!encode && value.kind === "choice") {
      const choiceKeys = ["minimum", "maximum", "optionFilter"];
      const hasInline = choiceKeys.some((k) => Object.hasOwn(value, k));
      if (hasInline) {
        if (value.choice || value.selection)
          throw new Error("Specify choice fields either inline or under choice/selection at " + path);
        const rest = { ...value };
        const choiceObj = {};
        for (const k of choiceKeys) {
          if (Object.hasOwn(rest, k)) {
            choiceObj[k] = rest[k];
            delete rest[k];
          }
        }
        choiceObj.minimum ??= 1;
        choiceObj.maximum ??= 1;
        value = { ...rest, choice: choiceObj };
      } else if (value.selection) {
        const { selection, ...rest } = value;
        if (rest.choice) throw new Error("Specify selection only once at " + path);
        value = { ...rest, choice: { minimum: 1, maximum: 1, optionFilter: selection } };
      }
      if (!value.choice?.optionFilter && value.definitions) {
        const children = Object.values(value.definitions);
        if (children.length) {
          const selectable = new Set(rules.$defs.optionKind.enum);
          const childKinds = [...new Set(children.map((c) => c?.kind))];
          if (childKinds.length !== 1 || !selectable.has(childKinds[0]))
            throw new Error(
              `Choice ${innerSelfId} has mixed or non-selectable child definitions (${childKinds.join(", ")}). Specify optionFilter: { kind: ..., within: self }.`,
            );
          value = {
            ...value,
            choice: {
              minimum: 1,
              maximum: 1,
              ...value.choice,
              optionFilter: { kind: childKinds[0], within: "self" },
            },
          };
        }
      }
    }
    if (!encode && (value.conformsTo?.length || value.capability?.activation)) {
      value = { ...value };
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(schema.properties, key)) continue;
        if (Object.hasOwn(value.propertyRefs ?? {}, key))
          throw new Error("Repeated property " + path + "." + key);
        value.propertyRefs = { ...value.propertyRefs, [key]: value[key] };
        delete value[key];
      }
    }
    const names = context.scopes?.get(innerSelfId);
    if (names)
      inner = scope(
        new Map([...bindings.aliases, ...Object.entries(names)]),
        new Map(),
        bindings.index,
        bindings.explicit,
      );
    if (value.definitions && typeof value.id === "string") {
      const parent = bindings.expand(value.id);
      const children = visibleChildren(
        parent,
        value.definitions,
        new Map([...bindings.explicit, ...Object.entries(value.aliases ?? {})]),
        bindings.index.known,
      );
      if (children.size) {
        const names = new Map(inner.aliases);
        for (const [name, id] of children) {
          names.delete(name);
          names.set(name, id);
        }
        inner = scope(names, new Map(), bindings.index, bindings.explicit);
      }
    }
    inner = childScope(inner, value.aliases);
  }
  const namedKeys = schema.propertyNames?.$ref === "#/$defs/identifier";
  const propertyMap = schema === rules.$defs.propertyRefs || schema === rules.$defs.referenceMap;
  const mapPropertyKey = encode
    ? (k) => shortenPropertyKey(k, bindings.shorten)
    : (k) => expandPropertyKey(k, bindings.expand);
  const entries = new Map();
  for (const [key, item] of Object.entries(value)) {
    const child =
      schema.properties && Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : schema.additionalProperties;
    const definitionTable = schema.additionalProperties?.$ref === "#/$defs/definition";
    const short = namedKeys ? reference(key) : propertyMap ? mapPropertyKey(key) : key;
    // A relative path is useful in a reference but cannot declare a child.
    const shadowed = bindings.explicit.has(short) && bindings.explicit.get(short) !== key;
    const field = encode && definitionTable && (short.includes(".") || shadowed) ? key : short;
    if (entries.has(field)) throw new Error("Duplicate reference " + path + "." + field);
    let nested = key === "id" ? bindings : inner;
    if (schema === rules.$defs.definition && key === "rank") {
      const locals = new Map([["owner.level", "owner.level"]]);
      for (const [name, id] of inner.aliases) {
        if (name !== "level") locals.set("owner." + name, "owner." + id);
      }
      nested = scope(inner.aliases, locals, inner.index, inner.explicit);
    }
    if (schema === rules.$defs.resourceAction && (key === "outputs" || key === "changes" || key === "emits"))
      nested = operationScope(inner, value);
    if (schema === rules.$defs.contributions.items && (key === "value" || key === "when"))
      nested = contributionInputScope(inner, value.input);
    const declaration =
      definitionTable &&
      !encode &&
      /^[A-Z][A-Za-z0-9]*$/.test(key) &&
      field !== key &&
      item &&
      !Array.isArray(item) &&
      typeof item === "object" &&
      !Object.hasOwn(item, "id");
    const isPropertyField =
      typeof item === "string" &&
      item.includes(".") &&
      (((schema === rules.$defs.rollConfig || schema === rules.$defs.capability.properties.roll) &&
        (key === "property" || key === "adjustmentProperty")) ||
        (schema.properties?.kind?.const === "modify" && key === "property") ||
        (schema.properties?.key && schema.properties?.equals && key === "key"));
    const isSelfRef =
      (schema === rules.$defs.contributions.items && key === "useRef") ||
      (schema === rules.$defs.response && key === "resourceRef") ||
      ((schema === rules.$defs.filter || schema === rules.$defs.query) && key === "within");
    const mapped = isSelfRef
      ? encode
        ? item === innerSelfId
          ? "self"
          : bindings.shorten(item)
        : item === "self"
          ? (innerSelfId ??
            (() => {
              throw new Error("Cannot resolve self " + key + " at " + path + "." + key);
            })())
          : bindings.expand(item)
      : isPropertyField
        ? mapPropertyKey(item)
        : schema === rules.$defs.capability && key === "activation"
          ? Array.isArray(item)
            ? item.map(reference)
            : reference(item)
          : transform(
              declaration ? { ...item, id: key } : item,
              child,
              encode,
              path + "." + key,
              nested,
              root,
              issues,
              context,
              innerSelfId,
            );
    if (encode && definitionTable) mapped.id = field;
    entries.set(field, mapped);
  }
  if (
    encode &&
    schema === rules.$defs.definition &&
    entries.has("propertyRefs") &&
    (value.conformsTo?.length || value.capability?.activation)
  ) {
    const refs = entries.get("propertyRefs");
    for (const [key, list] of propertySlots(value, context.defs).byName) {
      if (list.length !== 1 || !Object.hasOwn(refs, key) || Object.hasOwn(schema.properties, key)) continue;
      if (
        value.kind === "capability" &&
        (Object.hasOwn(rules.$defs.capability.properties, key) ||
          Object.hasOwn(rules.$defs.resourceAction.properties, key))
      )
        continue;
      entries.set(key, refs[key]);
      delete refs[key];
    }
    if (!Object.keys(refs).length) entries.delete("propertyRefs");
  }
  return Object.fromEntries(entries);
}

// Explicit trees may themselves contain shorthand. Literal payloads and lookup
// keys remain untouched, including strings beginning with '='.
function expandExpression(value, bindings) {
  const node = readFormula(value, bindings.resolve);
  if (typeof value === "string") return node;
  if (node?.kind === "reference") return { ...node, valueRef: bindings.resolve(node.valueRef) };
  const expand = (child) => expandExpression(child, bindings);
  if (node?.kind === "operator" && Array.isArray(node.args)) return { ...node, args: node.args.map(expand) };
  if (node?.kind === "conditional")
    return {
      ...node,
      condition: expand(node.condition),
      whenTrue: expand(node.whenTrue),
      whenFalse: expand(node.whenFalse),
    };
  if (node?.kind === "lookup" && node.cases && typeof node.cases === "object" && !Array.isArray(node.cases))
    return {
      ...node,
      input: expand(node.input),
      cases: Object.fromEntries(Object.entries(node.cases).map(([key, item]) => [key, expand(item)])),
      ...(Object.hasOwn(node, "default") && { default: expand(node.default) }),
    };
  return node;
}

function convert(value, root, encode, path, aliases, scopes, locals, known = new Set(), publicAliases = value?.rules?.publicAliases) {
  const issues = [];
  const defs = Object.create(null);

  function collect(table) {
    for (const [key, def] of Object.entries(table ?? {})) {
      if (encode) defs[key] = def;
      if (key.includes(".")) known.add(key);
      if (def?.definitions) collect(def.definitions);
    }
  }
  const table = (root === documentSchema ? value?.rules : value)?.definitions;
  collect(table);
  const systemRef = value?.document?.systemRef;
  const system = root === documentSchema ? (table?.[systemRef] ?? table?.[aliases?.[systemRef]]) : undefined;
  const index = { known, publicAliases };
  const base = childScope(scope(new Map(), new Map(), index), system?.aliases);
  let bindings = childScope(base, aliases);
  if (locals)
    bindings = scope(
      new Map([...bindings.aliases, ...Object.entries(locals)]),
      new Map(),
      index,
      bindings.explicit,
    );
  const result = transform(value, root, encode, path, bindings, root, issues, { defs, scopes });
  if (issues.length) throw new CompilationError(issues);
  return result;
}

export const expandRules = (value, aliases, scopes, known, publicAliases) =>
  convert(value, rules, false, "rules", aliases, scopes, undefined, known, publicAliases);

// Scope syntax belongs to authored files. In memory keep a single flat binding
// table for the resolver, editors and older expanded documents.
function importNames(record) {
  if (record?.using === undefined) return record;
  if (record.aliases !== undefined) throw new Error("Specify using only once, without aliases");
  const { using, ...rest } = record;
  return { ...rest, aliases: importsOf(using) };
}

function exportNames(record) {
  if (!record?.aliases) return record;
  const { aliases, ...rest } = record;
  const using = usingOf(aliases);
  return using ? { ...rest, using } : record;
}

export function mapDocument(doc, encode) {
  if (encode) {
    const result = convert(doc, documentSchema, true, "document", doc?.aliases);
    function compact(table) {
      for (const [key, d] of Object.entries(table ?? {})) {
        table[key] = exportNames(d);
        if (d.definitions) compact(d.definitions);
      }
    }
    compact(result.rules?.definitions);
    return exportNames(result);
  }
  if (!doc?.rules?.definitions) return convert(doc, documentSchema, false, "document", doc?.aliases);
  const { namespace, ...input } = importNames(doc);
  const scopes = new Map();
  const prefixes = new Map();
  function prepare(table, prefix) {
    const entries = new Map();
    for (const { key, body, namespace: ns, imports } of declarationsIn(table, prefix)) {
      const id = under(ns, key);
      if (entries.has(id)) throw new Error("Duplicate definition " + id);
      let d = importNames(body);
      if (ns) {
        if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("Invalid definition " + key);
        d = { ...d, id: d.id === undefined || d.id === key ? id : d.id };
        prefixes.set(id, { ns, imports });
      }
      if (d?.definitions) d = { ...d, definitions: prepare(d.definitions) };
      entries.set(id, d);
    }
    return Object.fromEntries(entries);
  }
  const definitions = prepare(input.rules.definitions, namespace);
  const ids = [...prefixes.keys()];
  const cache = new Map();
  for (const [id, { ns, imports }] of prefixes) {
    if (!cache.has(ns)) cache.set(ns, namespaceNames(ns, ids));
    scopes.set(id, { ...imports, ...cache.get(ns) });
  }
  return convert(
    { ...input, rules: { ...input.rules, definitions } },
    documentSchema,
    false,
    "document",
    input.aliases,
    scopes,
    namespaceNames(namespace, ids),
  );
}
