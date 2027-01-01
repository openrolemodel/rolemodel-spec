import { canonicalId, collectChildren, declarationsIn, importsOf, lookup, namespaceNames, resolveAliases, under } from "./namespaces.mjs";
import { checkAmbiguity, childId, visibleChildren } from "./definition-names.mjs";
import expressionSchema from "../schema/expression.schema.json" with { type: "json" };
import schema from "../schema/rules.schema.json" with { type: "json" };
import { CompilationError, issuesOf, suggestion, withSource } from "./diagnostics.mjs";
import { parseDocument } from "yaml";
import { checkAliases, expandContext, expandPropertyKey, expandRules } from "./formula-fields.mjs";
import { readFormula } from "./author-expression.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { filterKeys } from "./progressions.mjs";
import { validatePresentation } from "./presentation.mjs";
import { mergeAliases, mergePresentation, validate } from "./library.mjs";

const kinds = new Set([...schema.$defs.definition.properties.kind.enum, "equipment"]);
const resourceKeys = [
  "initial",
  "currentValueRef",
  "maximumValueRef",
  "display",
  "capacityPolicy",
  "dice",
  "valueType",
  "maximum",
];
const qualified = new RegExp(expressionSchema.$defs.identifier.pattern);
const local = /^[A-Za-z][A-Za-z0-9_]*$/;
const operation = "rolemodel.context.operation.";
function mapping(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a mapping for " + label);
  return value;
}
function mapValues(object, fn) {
  return Object.fromEntries(Object.entries(mapping(object, "fields")).map(([k, v]) => [k, fn(v, k)]));
}
function label(key) {
  return key
    .split(".")
    .at(-1)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (s) => s.toUpperCase());
}

// Parse one YAML module. Source builders can assemble multiple modules before validating
// the complete document, so references to later definitions are legal.
export function compileDefinitions(source, options = {}) {
  return compileSource(source, options).definitions;
}

export function compileSource(source, options = {}) {
  return withSource(source, options.file, () => readSource(source, options));
}

function readSource(source, options) {
  const doc = parseDocument(source, { stringKeys: true, prettyErrors: false });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) throw problem;
  const { aliases = {}, using, namespace, activation, sourceRef, ...rows } = mapping(doc.toJS({ maxAliasCount: 0 }), "module");
  if (using !== undefined && Object.keys(aliases).length) throw new Error("Cannot combine using and aliases");
  const declared = mergeAliases(options.aliases, mapping(aliases, "aliases"));
  checkAliases(declared);
  const imports = importsOf(using);
  function globalRef(name) {
    if (typeof name !== "string") throw new Error("Expected a reference");
    const imported = lookup(imports, name) ?? lookup(declared, name) ?? lookup(options.systemAliases ?? {}, name);
    if (imported) return imported;
    if (qualified.test(name)) return name;
    checkAmbiguity(name, [...Object.keys(definitions), ...Object.keys(result)]);
    throw Object.assign(new Error("Unknown reference " + name), {
      issue: {
        code: "reference.unknown",
        token: name,
        help:
          suggestion(name, [...Object.keys(imports), ...Object.keys(declared), ...Object.keys(definitions)]) ??
          "Import this name with using or use a fully qualified ID.",
      },
    });
  }
  const result = {};
  const definitions = options.definitions ?? {};
  const declarations = [];
  const aliasTargets = {};
  const tree = {};
  // Register the complete tree before reading a single grant or formula.
  function register(group, table, parent) {
    const rows = declarationsIn(group, parent ?? namespace, parent ? {} : imports);
    for (const { key, body: fields, namespace: prefix, imports: localImports } of rows) {
      const match = /^(\w+)\s+(\S+)$/.exec(key);
      if (!match || (!kinds.has(match[1]) && match[1] !== "alias")) throw new Error("Invalid declaration " + key);
      const [, kind, name] = match;
      let id = name;
      if (parent && prefix === parent && /^[A-Z][A-Za-z0-9]*$/.test(name)) id = childId(parent, name);
      else if (prefix) id = under(prefix, name);
      else if (!qualified.test(name)) id = lookup(localImports, name) ?? globalRef(name);
      if (Object.hasOwn(result, id) || Object.hasOwn(aliasTargets, id) || Object.hasOwn(options.publicAliases ?? {}, id))
        throw new Error("Duplicate declaration " + id);
      if (kind === "alias") {
        if (!qualified.test(id) || typeof fields !== "string") throw new Error("Invalid alias declaration " + key);
        aliasTargets[id] = lookup(localImports, fields) ?? lookup(declared, fields) ?? under(prefix, fields);
        continue;
      }
      const { definitions: children, using: ownUsing, ...body } = collectChildren(mapping(fields, key));
      if (ownUsing !== undefined && body.aliases !== undefined) throw new Error("Cannot combine using and aliases");
      if (!qualified.test(id)) throw new Error("Invalid declaration " + key + ". Use a qualified ID or a capitalised name in a namespace.");
      const stub = {
        id,
        kind: kind === "equipment" ? "type" : kind,
        name: body.name ?? definitions[id]?.name ?? label(name),
      };
      result[id] = table[id] = stub;
      declarations.push({ key, body, id, parent, prefix: parent === prefix ? undefined : prefix, localImports, ownUsing });
      if (children !== undefined) register(children, (stub.definitions = {}), id);
    }
  }
  // View IDs share lexical imports, but never enter the mechanical graph.
  let presentation;
  for (const [key, body] of Object.entries(rows)) {
    const match = /^(view|viewExtension|extension)\s+(\S+)$/.exec(key);
    if (!match || (match[1] === "extension" && !body?.insert)) continue;
    delete rows[key];
    const id = under(namespace, match[2]);
    if (!qualified.test(id)) throw new Error("Invalid presentation ID " + id);
    presentation ??= { version: 1, views: {}, extensions: {} };
    const table = match[1] === "view" ? presentation.views : presentation.extensions;
    if (Object.hasOwn(table, id)) throw new Error("Duplicate declaration " + id);
    table[id] = { sourceRef: sourceRef ?? options.sourceRef, ...mapping(body, key) };
  }
  register(rows, tree);
  if (!presentation && !declarations.length && !Object.keys(aliasTargets).length) throw new Error("Expected at least one declaration");
  for (const { id, body } of [...declarations]) {
    if (
      result[id].kind !== "resource" ||
      Object.hasOwn(body, "resource") ||
      (body.initial === undefined && body.currentValueRef === undefined)
    )
      continue;
    const addChild = (childName, childBody) => {
      const cid = childId(id, childName);
      if (Object.hasOwn(result, cid) || Object.hasOwn(definitions, cid)) return;
      result[cid] = (result[id].definitions ??= {})[cid] = {
        id: cid,
        kind: "value",
        name: childBody.name,
      };
      declarations.push({ key: "value " + childName, body: childBody, id: cid, parent: id });
    };
    const originField = body.sourceRef !== undefined ? { sourceRef: body.sourceRef } : {};
    if (body.currentValueRef === undefined)
      addChild("Current", {
        name: result[id].name,
        valueType: body.valueType ?? (body.dice ? "list" : "integer"),
        presentation: { hidden: true },
        ...originField,
      });
    if (
      body.maximumValueRef === undefined &&
      (body.initial === "maximum" || (body.maximum !== undefined && body.maximum !== false))
    )
      addChild("Maximum", {
        name: "Maximum " + result[id].name,
        valueType: "integer",
        presentation: { hidden: true },
        ...originField,
      });
  }
  const scope = { ...definitions, ...result };
  const known = new Set(Object.keys(scope));
  const publicAliases = resolveAliases(aliasTargets, known, options.publicAliases);
  const lexical = new Map();
  const localScopes = new Map();
  const declaredIds = [...Object.keys(result), ...Object.keys(aliasTargets)];
  const issues = [];
  for (const { key, body, id, parent, prefix, localImports, ownUsing } of declarations) {
    try {
      const { kind, name } = result[id];
      const base = definitions[id];
      if (body.aliases !== undefined) checkAliases(body.aliases);
      const children = { ...base?.definitions, ...result[id].definitions };
      if (!localScopes.has(prefix)) localScopes.set(prefix, namespaceNames(prefix, declaredIds));
      const names = {
        ...options.scopes?.get(id),
        ...lexical.get(parent),
        ...localImports,
        ...localScopes.get(prefix),
        ...Object.fromEntries(visibleChildren(id, children, new Map(), known)),
        ...base?.aliases,
        ...body.aliases,
        ...importsOf(ownUsing),
      };
      lexical.set(id, names);
      const ref = (name) => {
        if (typeof name === "string" && name.startsWith("$")) return expandContext(name, ref);
        return canonicalId(lookup(names, name, known) ?? globalRef(name), publicAliases);
      };
      const queryKeys = ["scope", ...filterKeys];
      const rawBody =
        kind === "query" && queryKeys.some((k) => Object.hasOwn(body, k))
          ? (() => {
              if (Object.hasOwn(body, "query"))
                throw new Error("Specify query fields either inline or under query");
              const rest = { ...body };
              const q = {};
              for (const k of queryKeys) {
                if (Object.hasOwn(rest, k)) {
                  q[k] = rest[k];
                  delete rest[k];
                }
              }
              return { ...rest, query: q };
            })()
          : body;
      for (const field of ["id", "kind", "__proto__", "definitions", "capability", "mechanics"])
        if (Object.hasOwn(rawBody, field)) throw new Error("Reserved declaration field " + field);
      if (base && base.kind !== kind) throw new Error("Cannot change kind of " + id);
      const {
        grants = [],
        derive = {},
        modify = [],
        confer = [],
        propertyRefs,
        conformsTo,
        sourceRef: origin = base ? base.sourceRef : (sourceRef ?? options.sourceRef),
        ...fields
      } = rawBody;
      const formula = (value) => readFormula(value, ref);
      const mechanics = [...(kind === "capability" ? [] : (base?.mechanics ?? []))];
      if (!Array.isArray(grants)) throw new Error("Expected a grants list");
      for (const grant of grants) {
        const row = typeof grant === "string" ? { definitionRef: grant } : mapping(grant, "grant");
        const entry = { ...row, kind: "grant", definitionRef: ref(row.definitionRef) };
        if (row.condition !== undefined) entry.condition = formula(row.condition);
        if (
          !mechanics.some(
            (m) =>
              m.kind === "grant" &&
              m.definitionRef === entry.definitionRef &&
              JSON.stringify(m.condition) === JSON.stringify(entry.condition),
          )
        )
          mechanics.push(entry);
      }
      for (const [target, value] of Object.entries(mapping(derive, "derive"))) {
        const valueRef = ref(target);
        if (mechanics.some((m) => m.kind === "derive" && m.valueRef === valueRef))
          throw new Error("Duplicate derivation " + target);
        mechanics.push({ kind: "derive", valueRef, expression: formula(value) });
      }
      if (!Array.isArray(modify)) throw new Error("Expected a modify list");
      for (const row of modify) {
        mapping(row, "modify");
        const entry = { ...row, kind: "modify" };
        for (const key of ["targetValueRef", "definitionRef", "protocolRef", "sourceProtocolRef"])
          if (row[key] !== undefined) entry[key] = ref(row[key]);
        if (row.property !== undefined) entry.property = expandPropertyKey(row.property, ref);
        if (row.whenProperty !== undefined) {
          mapping(row.whenProperty, "whenProperty");
          entry.whenProperty = {
            ...row.whenProperty,
            key: expandPropertyKey(row.whenProperty.key, ref),
          };
        }
        for (const key of ["value", "condition"]) if (row[key] !== undefined) entry[key] = formula(row[key]);
        if (!mechanics.some((m) => JSON.stringify(m) === JSON.stringify(entry))) mechanics.push(entry);
      }
      if (!Array.isArray(confer)) throw new Error("Expected a confer list");
      for (const row of confer) {
        mapping(row, "confer");
        const entry = { ...row, kind: "confer" };
        for (const key of ["protocolRef", "targetRef", "matchProtocolRef", "sourceProtocolRef"])
          if (row[key] !== undefined) entry[key] = ref(row[key]);
        if (row.propertyRefs !== undefined)
          entry.propertyRefs = Object.fromEntries(
            Object.entries(mapping(row.propertyRefs, "propertyRefs")).map(([k, v]) => [
              expandPropertyKey(k, ref),
              ref(v),
            ]),
          );
        if (row.condition !== undefined) entry.condition = formula(row.condition);
        if (!mechanics.some((m) => JSON.stringify(m) === JSON.stringify(entry))) mechanics.push(entry);
      }
      const definition = {
        id,
        kind,
        name,
        ...(origin && { sourceRef: ref(origin) }),
        automation: { coverage: fields.rulesText ? "partial" : "complete" },
      };
      let capability;
      if (kind === "capability") {
        const { cap, metadata } = compileCapability(
          fields,
          ref,
          scope,
          activation ?? options.activation ?? base?.capability?.activation,
        );
        Object.assign(definition, metadata);
        capability = cap;
      } else {
        if (Object.hasOwn(fields, "resetsOn")) {
          if (kind !== "resource") throw new Error("resetsOn is only valid on resource declarations");
          const resetsOn = fields.resetsOn;
          delete fields.resetsOn;
          if (!Array.isArray(resetsOn)) throw new Error("Expected a resetsOn list");
          const on = [...(base?.on ?? []), ...(fields.on ?? [])];
          for (const ev of resetsOn) {
            const eventRef = ref(ev);
            if (
              !on.some(
                (r) =>
                  r.eventRef === eventRef &&
                  (r.resourceRef === id || r.resourceRef === "self") &&
                  Object.keys(r).length === 2,
              )
            )
              on.push({ eventRef, resourceRef: id });
          }
          fields.on = on;
        }
        if (kind === "resource" && resourceKeys.some((k) => Object.hasOwn(fields, k))) {
          if (Object.hasOwn(fields, "resource"))
            throw new Error("Specify resource fields either inline or under resource");
          const {
            initial,
            currentValueRef,
            maximumValueRef,
            display,
            capacityPolicy,
            dice,
            valueType,
            maximum,
            ...restFields
          } = fields;
          if (initial === undefined) throw new Error("Specify initial for resource " + id);
          if (valueType !== undefined && currentValueRef !== undefined)
            throw new Error("Cannot combine valueType with explicit currentValueRef on " + id);
          if (maximum === false && initial === "maximum")
            throw new Error("Resource " + id + " with initial maximum requires a maximum value");
          const currentRef = currentValueRef ? ref(currentValueRef) : childId(id, "Current");
          const maxChild = childId(id, "Maximum");
          const hasMax = Boolean(
            maximumValueRef ||
              initial === "maximum" ||
              (maximum !== undefined && maximum !== false) ||
              Object.hasOwn(result, maxChild) ||
              Object.hasOwn(definitions, maxChild),
          );
          const maxRef = maximumValueRef ? ref(maximumValueRef) : hasMax ? maxChild : undefined;
          const resourceObj = {
            currentValueRef: currentRef,
            ...(maxRef && { maximumValueRef: maxRef }),
            initial,
            ...(capacityPolicy !== undefined && { capacityPolicy }),
            ...(display !== undefined && { display }),
          };
          if (dice !== undefined) {
            const diceSpec = mapping(dice, "dice");
            resourceObj.dice = {
              facesRef: ref(diceSpec.facesRef),
              ...(diceSpec.minimumRef !== undefined && { minimumRef: ref(diceSpec.minimumRef) }),
            };
          }
          if (maximum !== undefined && typeof maximum !== "boolean") {
            if (mechanics.some((m) => m.kind === "derive" && m.valueRef === maxRef))
              throw new Error("Duplicate derivation " + maxRef);
            mechanics.push({ kind: "derive", valueRef: maxRef, expression: formula(maximum) });
          }
          Object.assign(definition, base, restFields, { name, resource: resourceObj }, origin && { sourceRef: ref(origin) });
        } else {
          Object.assign(definition, base, fields, { name }, origin && { sourceRef: ref(origin) });
        }
      }
      if (propertyRefs) {
        const expandedRefs = {};
        for (const [k, v] of Object.entries(mapping(propertyRefs, "propertyRefs"))) {
          const propKey = expandPropertyKey(k, ref);
          if (Object.hasOwn(expandedRefs, propKey))
            throw new Error("Duplicate propertyRef " + propKey);
          expandedRefs[propKey] = ref(v);
        }
        definition.propertyRefs = { ...definition.propertyRefs, ...expandedRefs };
      }
      if (conformsTo) definition.conformsTo = conformsTo.map(ref);
      if (mechanics.length) definition.mechanics = mechanics;
      if (capability) definition.capability = capability;
      if (base?.aliases) definition.aliases = { ...base.aliases, ...body.aliases };
      if (definition.definitions) definition.definitions = { ...definition.definitions };
      result[id] = definition;
    } catch (error) {
      for (const issue of issuesOf(error)) issues.push({ ...issue, declaration: key, owner: id, path: key });
      if (issues.length >= 10) break;
    }
  }
  if (issues.length) throw new CompilationError(issues);
  const compiled = {};
  for (const { id, parent } of declarations) {
    const table = parent ? (result[parent].definitions ??= {}) : compiled;
    table[id] = result[id];
  }
  const expanded = expandRules(
    { definitions: compiled },
    { ...options.systemAliases, ...declared },
    lexical,
    known,
    publicAliases,
  ).definitions;
  checkSelfOutputs(expanded);
  if (presentation) {
    const names = namespaceNames(namespace, [...declaredIds, ...Object.keys(presentation.views)]);
    function refs(item) {
      if (!item) return;
      for (const key of ["sourceRef", "extendsRef", "whenActiveRef", "valueRef", "actionRef", "protocolRef", "queryRef", "resourceRef"]) {
        if (item[key] !== undefined)
          item[key] = canonicalId(lookup(names, item[key]) ?? globalRef(item[key]), publicAliases);
      }
    }
    for (const view of Object.values(presentation.views)) {
      refs(view);
      for (const section of view.sections ?? []) for (const component of section.components ?? []) refs(component);
    }
    for (const extension of Object.values(presentation.extensions)) {
      refs(extension);
      refs(extension.insert?.component);
    }
  }
  return {
    aliases: declared,
    publicAliases,
    definitions: expanded,
    ...(presentation && {presentation}),
  };
}

function checkSelfOutputs(table) {
  const prefix = "rolemodel.context.use.outputs.";
  const outputIssues = [];
  function scan(expr, outputs, owner, disallowed = false) {
    if (!expr || typeof expr !== "object") return;
    if (expr.kind === "reference" && expr.valueRef?.startsWith(prefix)) {
      const name = expr.valueRef.slice(prefix.length);
      if (disallowed)
        outputIssues.push({
          code: "contribution.output",
          owner,
          path: owner,
          token: "$use.outputs." + name,
          message: "Cannot reference $use.outputs." + name + " in condition, check, or costs",
          help: "Move this expression to an effect formula such as value, when, bonus, adjustment, or extraDice.",
        });
      else if (!Object.hasOwn(outputs, name))
        outputIssues.push({
          code: "contribution.output",
          owner,
          path: owner,
          token: "$use.outputs." + name,
          message: "Unknown output $use.outputs." + name,
          help: "Use a name declared in this capability's outputs.",
        });
    } else if (expr.kind === "operator" && Array.isArray(expr.args)) {
      for (const arg of expr.args) scan(arg, outputs, owner, disallowed);
    } else if (expr.kind === "conditional") {
      scan(expr.condition, outputs, owner, disallowed);
      scan(expr.whenTrue, outputs, owner, disallowed);
      scan(expr.whenFalse, outputs, owner, disallowed);
    } else if (expr.kind === "lookup") {
      scan(expr.input, outputs, owner, disallowed);
      for (const item of Object.values(expr.cases ?? {})) scan(item, outputs, owner, disallowed);
      scan(expr.default, outputs, owner, disallowed);
    }
  }
  function walk(group) {
    for (const def of Object.values(group ?? {})) {
      if (def.kind === "capability" && Array.isArray(def.contributions)) {
        const outputs = def.capability?.resourceAction?.outputs ?? {};
        for (const c of def.contributions) {
          for (const expr of [
            c.condition,
            c.check?.dice,
            c.check?.modifier,
            c.check?.adjustment,
            ...Object.values(c.check?.properties ?? {}),
            ...(c.check?.steps ?? []).flatMap((s) => [s?.count, s?.condition]),
            ...(c.check?.bindings ?? []).map((b) => b?.when),
            ...(c.check?.outcomes ?? []).flatMap((o) => [o?.when, o?.draw?.repeatWhile]),
            ...Object.values(c.costs ?? {}),
          ])
            scan(expr, outputs, def.id, true);
          if (c?.useRef !== def.id) continue;
          for (const expr of [
            c.value,
            c.when,
            c.bonus,
            c.adjustment,
            c.extraDice,
            ...(c.dieOperations ?? []).map((o) => o?.value),
          ])
            scan(expr, outputs, def.id);
        }
      }
      if (def.definitions) walk(def.definitions);
    }
  }
  walk(table);
  if (outputIssues.length) throw new CompilationError(outputIssues);
}

function compileCapability(fields, ref, scope, defaultMode) {
  const formula = (value) => readFormula(value, ref);
  const {
    activation: mode = defaultMode,
    activationCost, costTiming, sustainRef, subActions,
    trigger,
    inputs,
    changes,
    outputs,
    stages,
    total,
    resourceRef,
    costs,
    gains,
    availability,
    emits,
    roll,
    relationshipChange,
    ...metadata
  } = fields;
  if (!mode || (Array.isArray(mode) && !mode.length)) throw new Error("Specify activation");
  const cap = { activation: Array.isArray(mode) ? mode.map(ref) : ref(mode) };
  if (activationCost !== undefined) cap.activationCost = formula(activationCost);
  if (costTiming !== undefined) cap.costTiming = costTiming;
  if (sustainRef !== undefined) cap.sustainRef = ref(sustainRef);
  if (subActions !== undefined) cap.subActions = subActions;
  if (availability !== undefined) cap.availability = formula(availability);
  for (const [field, map] of Object.entries({ costs, gains })) {
    if (map === undefined) continue;
    cap[field] = {};
    for (const [key, value] of Object.entries(mapping(map, field))) {
      const target = ref(key);
      if (Object.hasOwn(cap[field], target)) throw new Error("Duplicate " + field + " target " + target);
      cap[field][target] = formula(value);
    }
  }
  const conditionalEmits = [];
  if (emits) {
    const plainEmits = [];
    for (const item of emits) {
      if (typeof item === "string") plainEmits.push(ref(item));
      else conditionalEmits.push(mapping(item, "emit"));
    }
    if (plainEmits.length) cap.emits = plainEmits;
  }
  if (roll !== undefined) cap.roll = mapping(roll, "roll");
  if (relationshipChange)
    cap.relationshipChange = {
      ...relationshipChange,
      relationshipRef: ref(relationshipChange.relationshipRef),
    };
  if (typeof trigger === "string") cap.trigger = trigger;
  else if (trigger !== undefined)
    throw new Error("Trigger must be descriptive text. Use contributions to hook into an operation.");
  if ([inputs, changes, outputs, stages, total, resourceRef].some((x) => x !== undefined)) {
    cap.resourceAction = resourceAction(
      { inputs, changes, outputs, stages, total, resourceRef, emits: conditionalEmits },
      ref,
      scope,
    );
  } else if (conditionalEmits.length) {
    throw new Error("Conditional emits require a resource action");
  }
  return { cap, metadata };
}

function resourceAction({ inputs = {}, changes = [], outputs, stages, total, resourceRef, emits = [] }, ref, defs) {
  const fields = Object.entries(mapping(inputs, "inputs")).map(([id, field]) => {
    mapping(field, id);
    if (!local.test(id)) throw new Error("Invalid input ID " + id);
    if (Object.hasOwn(field, "id")) throw new Error("Input ID is set by its key");
    const pool = field.resourceRef && ref(field.resourceRef);
    const input = { id, type: field.type, name: field.name ?? defs[pool]?.name ?? label(id), ...field };
    if (pool) input.resourceRef = pool;
    if (field.facesRef) input.facesRef = ref(field.facesRef);
    if (field.maximumRef) input.maximumRef = ref(field.maximumRef);
    if (field.initial !== undefined) input.initial = readFormula(field.initial, ref);
    return input;
  });
  const formula = (value) =>
    readFormula(value, (name) => {
      if (Object.hasOwn(inputs, name)) return operation + name;
      if (name === "$total" && (total !== undefined || fields.some((f) => f.type === "components")))
        return operation + "total";
      if (
        name.endsWith(".results") &&
        (inputs[name.slice(0, -8)]?.type === "selection" || inputs[name.slice(0, -8)]?.facesRef)
      )
        return operation + name;
      if (name.endsWith(".max") && inputs[name.slice(0, -4)]?.facesRef)
        return operation + name;
      return ref(name);
    });
  const rows = changes.map((row) => {
    const change = { ...mapping(row, "change"), resourceRef: ref(row.resourceRef) };
    for (const key of ["value", "condition"]) if (row[key] !== undefined) change[key] = formula(row[key]);
    return change;
  });
  const emitRows = emits.map((row) => {
    const entry = { eventRef: ref(row.eventRef) };
    if (row.condition !== undefined) entry.condition = formula(row.condition);
    return entry;
  });
  const pools = new Set([...fields, ...rows].map((r) => r.resourceRef).filter(Boolean));
  if (!resourceRef && pools.size !== 1) throw new Error("Specify resourceRef when the resource is ambiguous");
  return {
    resourceRef: resourceRef ? ref(resourceRef) : [...pools][0],
    ...(fields.length && { inputs: fields }),
    ...(stages && { stages }),
    ...(total !== undefined && { total: formula(total) }),
    changes: rows,
    ...(outputs && { outputs: mapValues(outputs, formula) }),
    ...(emitRows.length && { emits: emitRows }),
  };
}

export function compileModule(base, source, options = {}) {
  return withSource(source, options.file, () => applyModule(base, source, options));
}

function applyModule(base, source, options) {
  const output = structuredClone(base);
  const root = output.rules.definitions;
  const { definitions } = flattenDefinitions(root);
  const scopes = new Map();
  const known = new Set(Object.keys(definitions));
  function index(group, parent) {
    for (const def of Object.values(group)) {
      const names = {
        ...parent,
        ...Object.fromEntries(visibleChildren(def.id, def.definitions, new Map(), known)),
        ...def.aliases,
      };
      scopes.set(def.id, names);
      if (def.definitions) index(def.definitions, names);
    }
  }
  index(root, {});
  const { definitions: compiled, aliases, publicAliases, presentation } = readSource(source, {
    ...options,
    aliases: mergeAliases(base.aliases, options.aliases),
    systemAliases: definitions[base.document.systemRef]?.aliases,
    publicAliases: base.rules.publicAliases,
    definitions,
    scopes,
  });
  if (Object.keys(aliases).length) output.aliases = aliases;
  if (Object.keys(publicAliases).length) output.rules.publicAliases = publicAliases;
  // Keep nested declarations in their original scope and preserve inherited sources.
  function apply(group) {
    for (const [id, original] of Object.entries(group)) {
      if (Object.hasOwn(compiled, id)) {
        group[id] = compiled[id];
        if (original.definitions)
          group[id].definitions = { ...original.definitions, ...group[id].definitions };
        delete compiled[id];
      }
      if (group[id].definitions) apply(group[id].definitions);
    }
  }
  apply(root);
  Object.assign(root, compiled);
  mergePresentation(output.rules, presentation);
  return options.validate === false ? output : validatePresentation(validate(output));
}
