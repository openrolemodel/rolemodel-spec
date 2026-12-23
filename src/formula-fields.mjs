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
const contextRefRoots = new Set(["owner", "linked", "progressionLevel", "before", "after"]);
const contextFieldRoots = new Set(["roll", "property", "use", "item", "operation", "input"]);
const contextScalarRoots = new Set(["characterLevel", "attached"]);
const allContextRoots = [...contextRefRoots, ...contextFieldRoots, ...contextScalarRoots].map(
  (r) => "$" + r,
);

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
  if (contextRefRoots.has(root) && rest) return "$" + root + "." + shortenTarget(rest);
  if (contextFieldRoots.has(root) && rest) return "$" + root + "." + rest;
  return undefined;
}

// Keep local names separate: they are valid in formulas only, never in a resourceRef.
function scope(aliases = new Map(), locals = new Map(), known = new Set(), explicit = aliases) {
  const names = new Map();
  for (const [name, id] of aliases) names.set(id, name);
  const formulaNames = new Map();
  for (const [name, id] of aliases) if (!locals.has(name)) formulaNames.set(id, name);
  for (const [name, id] of locals) formulaNames.set(id, name);
  const shortenId = (id) => names.get(id) ?? id;
  function resolvePlain(name) {
    if (aliases.has(name)) return aliases.get(name);
    if (!name.includes(".") && !name.includes("_") && !name.includes("-")) {
      checkAmbiguity(name, known);
      const help =
        suggestion(name, [...locals.keys(), ...aliases.keys()]) ??
        "Declare this name in aliases or use a qualified ID.";
      throw Object.assign(new Error("Unknown reference " + name), {
        issue: { code: "reference.unknown", token: name, help },
      });
    }
    return name;
  }
  return {
    aliases,
    known,
    explicit,
    expand: (name) => {
      if (typeof name === "string" && name.startsWith("$")) return expandContext(name, resolvePlain);
      if (aliases.has(name)) return aliases.get(name);
      checkAmbiguity(name, known);
      return name;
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
  return scope(bindings, new Map(), parent.known, new Map([...parent.explicit, ...Object.entries(aliases)]));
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
  return scope(parent.aliases, locals, parent.known, parent.explicit);
}

function contributionInputScope(parent, input) {
  if (!input?.id) return parent;
  return scope(
    parent.aliases,
    new Map([[input.id, "rolemodel.context.operation.selection"]]),
    parent.known,
    parent.explicit,
  );
}

function compact(node, bindings) {
  if (node.kind === "literal") {
    const value = node.value;
    if (typeof value === "string") return value.startsWith("=") ? "=" + value : value;
    if (typeof value === "boolean" || Number.isFinite(value)) return value;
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
function transform(value, schema, encode, path, bindings, root, issues, defs, selfId) {
  if (!schema || typeof schema !== "object") return value;
  if (schema.$ref === rules.$id || schema.$ref?.startsWith(rules.$id + "#")) {
    root = rules;
    schema = schema.$ref === rules.$id ? rules : { $ref: schema.$ref.slice(rules.$id.length) };
  }
  while (schema.$ref?.startsWith("#/"))
    schema = schema.$ref
      .slice(2)
      .split("/")
      .reduce((target, key) => target[key], root);
  if (schema === rules.$defs.aliases) return value;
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
          transform(item, schema.items, encode, path + "[" + i + "]", bindings, root, issues, defs, selfId),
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
    if (!encode && value.kind === "choice" && value.selection) {
      const { selection, ...rest } = value;
      if (rest.choice) throw new Error("Specify selection only once at " + path);
      value = { ...rest, choice: { minimum: 1, maximum: 1, optionFilter: selection } };
    }
    if (!encode && value.conformsTo?.length) {
      value = { ...value };
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(schema.properties, key)) continue;
        if (Object.hasOwn(value.propertyRefs ?? {}, key))
          throw new Error("Repeated property " + path + "." + key);
        value.propertyRefs = { ...value.propertyRefs, [key]: value[key] };
        delete value[key];
      }
    }
    if (value.definitions && typeof value.id === "string") {
      const parent = bindings.expand(value.id);
      const children = visibleChildren(
        parent,
        value.definitions,
        new Map([...bindings.explicit, ...Object.entries(value.aliases ?? {})]),
        bindings.known,
      );
      if (children.size) {
        const names = new Map(bindings.aliases);
        for (const [name, id] of children) {
          names.delete(name);
          names.set(name, id);
        }
        inner = scope(names, new Map(), bindings.known, bindings.explicit);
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
      nested = scope(inner.aliases, locals, inner.known, inner.explicit);
    }
    if (schema === rules.$defs.resourceAction && (key === "outputs" || key === "changes"))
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
      (schema === rules.$defs.response && key === "resourceRef");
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
            ? reference(item)
            : transform(
                declaration ? { ...item, id: key } : item,
                child,
                encode,
                path + "." + key,
                nested,
                root,
                issues,
                defs,
                innerSelfId,
              );
    if (encode && definitionTable) mapped.id = field;
    entries.set(field, mapped);
  }
  if (
    encode &&
    schema === rules.$defs.definition &&
    entries.has("propertyRefs") &&
    value.conformsTo?.length
  ) {
    const refs = entries.get("propertyRefs");
    for (const [key, list] of propertySlots(value, defs).byName) {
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

function convert(value, root, encode, path, aliases) {
  const issues = [];
  const known = new Set();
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
  const base = childScope(scope(new Map(), new Map(), known), system?.aliases);
  const result = transform(value, root, encode, path, childScope(base, aliases), root, issues, defs);
  if (issues.length) throw new CompilationError(issues);
  return result;
}

export const expandRules = (value, aliases) => convert(value, rules, false, "rules", aliases);

export function mapDocument(doc, encode) {
  return convert(doc, documentSchema, encode, "document", doc?.aliases);
}
