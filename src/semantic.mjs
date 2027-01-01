import {
  activationList,
  allowedKinds,
  declares,
  hasRollContract,
  isActivationProtocol,
  propertySlots,
  protocolsOf,
  resolveBindingRef,
  resolveRollConfig,
  resolveSlot,
  valueBindings,
} from "./protocols.mjs";
import {
  excludeRefs,
  filterKeys,
  matches,
  queryDependencies,
  rankSources,
  toposortQueries,
} from "./progressions.mjs";
import { inspectPlan, rankWarning } from "./advancement.mjs";
import { activationTerms } from "./activities.mjs";
import { typed } from "./expressions.mjs";

function expressionReferences(expression, refs = new Set()) {
  if (!expression || typeof expression !== "object") return refs;
  if (expression.kind === "reference") refs.add(expression.valueRef);
  if (expression.kind === "operator") {
    for (const arg of expression.args) expressionReferences(arg, refs);
  }
  if (expression.kind === "conditional") {
    expressionReferences(expression.condition, refs);
    expressionReferences(expression.whenTrue, refs);
    expressionReferences(expression.whenFalse, refs);
  }
  if (expression.kind === "lookup") {
    expressionReferences(expression.input, refs);
    for (const item of Object.values(expression.cases)) expressionReferences(item, refs);
    expressionReferences(expression.default, refs);
  }
  return refs;
}

function findCycles(graph) {
  const cycles = [];
  const visited = new Set();
  const visiting = new Set();
  const stack = [];

  function visit(node) {
    if (visiting.has(node)) {
      const start = stack.indexOf(node);
      cycles.push([...stack.slice(start), node]);
      return;
    }
    if (visited.has(node)) return;
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) visit(next);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  }

  for (const node of graph.keys()) visit(node);
  return cycles;
}

export function flattenDefinitions(rootDefinitions) {
  const definitions = {};
  const effectiveSources = {};
  const issues = [];

  function visit(definitionMap, inheritedSource, parentId) {
    for (const [mapId, definition] of Object.entries(definitionMap)) {
      if (definition.id !== mapId) {
        issues.push({ code: "definition.idMismatch", message: `${mapId} repeats the ID ${definition.id}` });
      }
      if (definitions[definition.id]) {
        issues.push({
          code: "definition.duplicateId",
          message: `${definition.id} occurs more than once in the definition tree`,
          owner: definition.id,
          token: definition.id,
        });
        continue;
      }
      const effectiveSource = definition.sourceRef ?? inheritedSource;
      if (!effectiveSource) {
        issues.push({
          code: "definition.missingSource",
          message: `${definition.id} has no sourceRef and cannot inherit one${parentId ? ` from ${parentId}` : ""}`,
        });
      }
      definitions[definition.id] = definition;
      effectiveSources[definition.id] = effectiveSource;
      visit(definition.definitions ?? {}, effectiveSource, definition.id);
    }
  }

  visit(rootDefinitions, undefined, undefined);
  return { definitions, effectiveSources, issues };
}

export function semanticValidate(document) {
  const errors = [];
  const warnings = [];
  const indexed = flattenDefinitions(document.rules.definitions);
  const definitions = indexed.definitions;
  const effectiveSources = indexed.effectiveSources;
  const sources = document.rules.sources;
  const character = document.character ?? {
    baseValues: {},
    state: { values: {} },
    build: { instances: {}, origins: [] },
  };
  const advancement = character.build.advancement ?? { attainedLevel: 0, steps: [], selections: [] };
  const recordedValues = new Set();
  const contextPrefix = "rolemodel.context.";

  const error = (code, message, details) => errors.push({ code, message, ...details });

  errors.push(...indexed.issues);
  for (const [name, target] of Object.entries(document.rules.publicAliases ?? {})) {
    if (Object.hasOwn(definitions, name)) error("alias.conflict", "Alias conflicts with definition " + name);
    if (!Object.hasOwn(definitions, target))
      error("alias.target", `Alias ${name} requires a definition, got ${target}`, { token: target });
  }

  for (const [id, source] of Object.entries(sources)) {
    if (source.id !== id) error("source.idMismatch", `${id} repeats the ID ${source.id}`);
  }
  for (const [id, definition] of Object.entries(definitions)) {
    if (effectiveSources[id] && !sources[effectiveSources[id]]) {
      error("definition.missingSource", `${id} references missing source ${effectiveSources[id]}`);
    }
    if (definition.kind === "value" && !definition.valueType) {
      error("definition.missingValueType", `${id} is a value without valueType`);
    }
    if (definition.kind === "choice" && !definition.choice) {
      error("definition.missingChoice", `${id} is a choice without a choice contract`);
    }
    if (definition.kind === "capability" && !definition.capability) {
      error("definition.missingCapability", `${id} is a capability without a capability contract`);
    }
    if (definition.choice && definition.choice.minimum > definition.choice.maximum) {
      error(
        "choice.invalidCardinality",
        `${id} has minimum ${definition.choice.minimum} above maximum ${definition.choice.maximum}`,
      );
    }
    if (definition.replaces && !definitions[definition.replaces]) {
      error(
        "definition.missingReplacementTarget",
        `${id} replaces missing definition ${definition.replaces}`,
      );
    }
    let previousMilestone = 0;
    for (const milestone of definition.milestones ?? []) {
      if (milestone.level <= previousMilestone) {
        error("progression.milestoneOrder", `${id} milestone ${milestone.level} is not strictly increasing`);
      }
      previousMilestone = milestone.level;
    }
  }

  function requireDefinition(ref, location, expectedKind) {
    const definition = definitions[ref];
    if (!definition) {
      error("reference.missing", `${location} references missing definition ${ref}`, {owner:location.split(" ")[0],token:ref,expectedKind});
      return undefined;
    }
    if (expectedKind && definition.kind !== expectedKind) {
      error("reference.kind", `${location} requires ${expectedKind}, but ${ref} is ${definition.kind}`, {owner:location.split(" ")[0],token:ref,expectedKind});
    }
    return definition;
  }

  function requireValue(ref, location) {
    if (ref.startsWith("rolemodel.context.linked.")) {
      requireDefinition(ref.slice("rolemodel.context.linked.".length), location, "relationship");
      return;
    }
    if (ref.startsWith("rolemodel.context.active.")) {
      requireDefinition(ref.slice("rolemodel.context.active.".length), location);
      return;
    }
    if (ref.startsWith("rolemodel.context.owner.active.")) {
      requireDefinition(ref.slice("rolemodel.context.owner.active.".length), location);
      return;
    }
    if (ref.startsWith("rolemodel.context.owner.")) {
      requireDefinition(ref.slice("rolemodel.context.owner.".length), location, "value");
      return;
    }
    if (ref.startsWith(contextPrefix) || recordedValues.has(ref)) return;
    const def = requireDefinition(ref, location);
    if (def && def.kind !== "value" && def.kind !== "query") {
      error("reference.kind", `${location} requires value or query, but ${ref} is ${def.kind}`, {
        owner: location.split(" ")[0],
        token: ref,
      });
    }
  }

  function checkProtocolKind(owner, ref, kind, target) {
    if (!kind || !ref) return;
    const allowed = allowedKinds(definitions[ref], definitions);
    if (!allowed?.size || allowed.has(kind)) return;
    error("protocol.kind", `${target} is a ${kind}. ${ref} applies only to ${[...allowed].join(" or ")}.`, {
      owner,
      token: ref,
      help:
        allowed.size === 1 && allowed.has("capability")
          ? "Consider granting a capability that conforms to " + ref + "."
          : "Choose a target of an allowed kind or change the protocol declaration.",
    });
  }

  const rankGraph = new Map();
  function checkPropertyRefs(
    expr,
    ownerDef,
    protocolScope,
    locationId = ownerDef?.id,
    { requireDeclared = ownerDef?.kind === "protocol" } = {},
  ) {
    if (!ownerDef) return;
    for (const ref of expressionReferences(expr)) {
      if (!ref.startsWith("rolemodel.context.property.")) continue;
      const propKey = ref.slice("rolemodel.context.property.".length);
      const res = resolveSlot(ownerDef, propKey, definitions, protocolScope);
      if (res.status === "ambiguous")
        error(
          "property.conflict",
          locationId +
            " references ambiguous property " +
            propKey +
            "; qualify as " +
            res.entries.map((e) => e.key).join(" or "),
          { owner: locationId, token: propKey },
        );
      else if (res.status === "unknown" || (requireDeclared && res.status === "undeclared"))
        error("property.unknown", locationId + " references unknown property " + propKey, {
          owner: locationId,
          token: propKey,
        });
      else if (res.status === "ok" && res.slot.spec.type !== "value")
        error(
          "protocol.property",
          locationId + " cannot read reference property " + propKey + " as a value",
          { owner: locationId, token: propKey },
        );
    }
  }
  function checkReference(id, key, ref, ownerDef, protocolScope) {
    const res = resolveSlot(ownerDef, key, definitions, protocolScope);
    if (res.status === "ambiguous")
      return error(
        "property.conflict",
        id +
          " has ambiguous property " +
          key +
          "; qualify as " +
          res.entries.map((e) => e.key).join(" or "),
        { owner: id, token: key },
      );
    const required = res.status === "ok" ? res.slot.spec.conformsTo : undefined;
    if (!required)
      return error("property.unknown", id + " has no protocol declaring " + key, { owner: id, token: key });
    const target = requireDefinition(ref, id + " " + key);
    if (target && !declares(target, required, definitions))
      error(
        "property.conformance",
        id + "." + key + " requires " + required + ", but " + ref + " does not conform",
        { owner: id, token: ref },
      );
  }
  const system = requireDefinition(document.document.systemRef, "document.systemRef", "system");
  if (system?.activationProtocolRef) {
    const baseActivation = requireDefinition(system.activationProtocolRef, system.id, "protocol");
    if (baseActivation)
      checkProtocolKind(system.id, system.activationProtocolRef, "capability", system.id + " activationProtocolRef");
  }

  function checkActivationRef(owner, ref, label, skipRequire = false) {
    const target = skipRequire ? definitions[ref] : requireDefinition(ref, owner, "protocol");
    checkProtocolKind(owner, ref, "capability", label);
    if (
      target?.kind === "protocol" &&
      system?.activationProtocolRef &&
      !isActivationProtocol(target, definitions, system)
    ) {
      error(
        "activation.protocol",
        `${label} requires an activation protocol conforming to ${system.activationProtocolRef}, but ${ref} does not`,
        { owner, token: ref },
      );
    }
  }

  for (const d of Object.values(definitions)) {
    const { id, kind } = d;
    if (d.activationProtocolRef && kind !== "system")
      error("activationProtocol.owner", id + " must be a system to declare activationProtocolRef", {
        owner: id,
        token: "activationProtocolRef",
      });
    if (d.presentation?.section !== undefined && kind !== "protocol")
      error("presentation.section", id + " must be a protocol to set presentation.section", {
        owner: id,
        token: "section",
      });
    if (kind === "protocol") {
      const allowed = allowedKinds(d, definitions);
      if (allowed?.size === 0)
        error(
          "protocol.incompatible",
          id + " has no allowed kind in common with " + (d.conformsTo ?? []).join(", "),
          {
            owner: id,
            token: "conformsTo",
            help: "Check the appliesTo constraints on this protocol and its parents.",
          },
        );
      if (allowed?.size && rankSources(d, definitions).length && !allowed.has("progression"))
        error(
          "protocol.incompatible",
          `${id} defines a rank, which requires progression, but applies only to ${[...allowed].join(" or ")}.`,
          {
            owner: id,
            token: d.appliesTo ? "appliesTo" : "rank",
            help: "Allow progression in appliesTo or remove the rank formula.",
          },
        );
      const hasOnUse =
        Boolean(d.onUse) || [...protocolsOf(d, definitions)].some((p) => Boolean(definitions[p]?.onUse));
      if (allowed?.size && hasOnUse && !allowed.has("capability"))
        error(
          "protocol.incompatible",
          `${id} defines onUse, which requires capability, but applies only to ${[...allowed].join(" or ")}.`,
          {
            owner: id,
            token: d.appliesTo ? "appliesTo" : "onUse",
            help: "Allow capability in appliesTo or remove onUse.",
          },
        );
    } else {
      if (d.appliesTo)
        error("protocol.owner", id + " must be a protocol to declare appliesTo", {
          owner: id,
          token: "appliesTo",
        });
      const target = kind === "extension" ? definitions[d.extendsRef] : d;
      for (const ref of d.conformsTo ?? []) checkProtocolKind(id, ref, target?.kind, target?.id);
      if (kind === "capability" && d.capability?.activation) {
        for (const ref of activationList(d.capability.activation)) {
          checkActivationRef(id, ref, id, (d.conformsTo ?? []).includes(ref));
        }
      }
    }
    if (d.properties && kind !== "protocol")
      error("property.owner", id + " must be a protocol to declare properties");
    for (const spec of Object.values(d.properties ?? {}))
      if (spec.type === "reference") requireDefinition(spec.conformsTo, id, "protocol");
    const { slots, byName } = propertySlots(d, definitions, (name, ancestors) =>
      error(
        "property.conflict",
        id + " has incompatible declarations for " + name + " (already declared by " + ancestors.join(", ") + ")",
      ),
    );
    if (kind !== "protocol") {
      const boundBySlot = new Map();
      const ambiguousBare = new Set();
      for (const [key, ref] of Object.entries(d.propertyRefs ?? {})) {
        if (key.includes(".")) {
          const res = resolveSlot(d, key, definitions);
          if (res.status === "unknown")
            error("property.unknown", id + " has no protocol declaring " + key, { owner: id, token: key });
          else if (res.status === "ambiguous")
            error(
              "property.conflict",
              id +
                " has ambiguous property " +
                key +
                "; qualify with declaring protocol (" +
                res.entries.map((e) => e.key).join(", ") +
                ")",
              { owner: id, token: key },
            );
          else if (boundBySlot.has(res.slot.key))
            error("property.duplicate", id + " binds " + res.slot.key + " more than once", {
              owner: id,
              token: key,
            });
          else boundBySlot.set(res.slot.key, ref);
        } else {
          const entries = byName.get(key) ?? [];
          if (entries.length > 1) {
            ambiguousBare.add(key);
            error(
              "property.conflict",
              id +
                " has ambiguous property " +
                key +
                " declared by " +
                entries.map((e) => e.protocol).join(" and ") +
                "; qualify as " +
                entries.map((e) => e.key).join(" and "),
              { owner: id, token: key },
            );
          } else if (entries.length === 1) {
            if (boundBySlot.has(entries[0].key))
              error("property.duplicate", id + " binds " + entries[0].key + " more than once", {
                owner: id,
                token: key,
              });
            else boundBySlot.set(entries[0].key, ref);
          }
        }
      }
      for (const { name, key: slotKey, spec } of slots.values()) {
        const ref = boundBySlot.get(slotKey);
        const label = byName.get(name).length > 1 ? slotKey : name;
        if (spec.type === "reference") {
          if (ref) checkReference(id, slotKey, ref, d);
          else if (!ambiguousBare.has(name))
            error(
              "property.missing",
              id + " must supply " + label + " referencing a definition conforming to " + spec.conformsTo,
              { owner: id },
            );
        } else if (!ref && kind !== "extension") {
          if (!ambiguousBare.has(name))
            error("protocol.property", id + " must publish " + label + " as " + spec.valueType, {
              owner: id,
            });
        } else if (ref && definitions[ref] && definitions[ref].valueType !== spec.valueType) {
          error(
            "property.type",
            id +
              "." +
              label +
              " requires " +
              spec.valueType +
              ", but " +
              ref +
              " is " +
              (definitions[ref].valueType ?? definitions[ref].kind),
            { owner: id, token: ref },
          );
        }
      }
    }
    const checkFilter = (filter) => {
      if (!filter) return;
      if (filter.within) requireDefinition(filter.within, id);
      if (filter.in) requireDefinition(filter.in, id, "query");
      if (filter.exclude) requireDefinition(filter.exclude, id, "query");
      if (filter.sourceRef) {
        for (const s of Array.isArray(filter.sourceRef) ? filter.sourceRef : [filter.sourceRef]) {
          if (!document.rules.sources[s])
            error("source.missing", `${id} references missing source ${s}`, { owner: id, token: s });
        }
      }
      if (filter.activation) {
        for (const a of activationList(filter.activation)) {
          checkActivationRef(id, a, id + " activation");
        }
      }
      const filterKinds = Array.isArray(filter.kind) ? filter.kind : filter.kind ? [filter.kind] : [undefined];
      const protos = Array.isArray(filter.conformsTo)
        ? filter.conformsTo
        : filter.conformsTo
          ? [filter.conformsTo]
          : [];
      for (const p of protos) {
        requireDefinition(p, id, "protocol");
        for (const fk of filterKinds) checkProtocolKind(id, p, fk, id + " candidate");
      }
      if (filter.where) {
        for (const [key, ref] of Object.entries(filter.where)) {
          if (protos.length === 1) checkReference(id, key, ref, definitions[protos[0]], protos[0]);
          else if (protos.length > 1) {
            const matchesAny = protos.some(
              (p) => resolveSlot(definitions[p], key, definitions, p).status === "ok",
            );
            if (!matchesAny)
              error("property.unknown", `${id} has no protocol declaring ${key}`, { owner: id, token: key });
          } else {
            checkReference(id, key, ref, undefined, undefined);
          }
        }
      }
      for (const sub of filter.allOf ?? []) checkFilter(sub);
      for (const sub of filter.anyOf ?? []) checkFilter(sub);
      if (filter.not) checkFilter(filter.not);
    };
    if (d.kind === "query" && d.query && !filterKeys.some((k) => Object.hasOwn(d.query, k))) {
      error("query.empty", `${id} must specify at least one filter field besides scope`);
    }
    checkFilter(d.choice?.optionFilter);
    checkFilter(d.query);
    const offered = (d.on ?? []).flatMap(r => r.offer ? [r.offer] : []);
    for (const sub of [...(d.capability?.subActions ?? []), ...offered]) {
      checkFilter(sub.filter);
      if (sub.actionRef) {
        const target = requireDefinition(sub.actionRef, id, "capability");
        if (target?.capability?.subActions)
          error("capability.nesting", id + " cannot invoke a composite capability");
      }
      if (sub.ifGranted && !sub.actionRef)
        error("capability.grant", id + " needs an actionRef for ifGranted");
      if (sub.counterRef) {
        const counter = requireDefinition(sub.counterRef, id, "resource")?.resource;
        if (counter && definitions[counter.currentValueRef]?.valueType !== "integer")
          error("capability.accounting", id + " needs an integer counter");
      } else if (sub.ignorePenalty || (sub.accounting && sub.accounting !== "individual"))
        error("capability.accounting", id + " requires a counterRef");
    }
    const sources = rankSources(d, definitions);
    if (!sources.length) continue;
    if (kind !== "protocol" && kind !== "progression")
      error("rank.kind", id + " requires a progression for its rank");
    if (d.progressionRef || d.track)
      error("rank.source", id + " already derives its rank and cannot also use a track or progressionRef");
    if (sources.length > 1 && kind !== "protocol")
      error("rank.conflict", id + " inherits multiple ranks. Define rank explicitly.");
    const rankScope = sources[0].kind === "protocol" ? sources[0].id : undefined;
    const edges = new Set();
    for (const ref of expressionReferences(sources[0].rank)) {
      if (ref === "owner.level") continue;
      if (!ref.endsWith(".rank") || definitions[ref]) {
        requireValue(ref.replace(/^owner\./, ""), id);
        continue;
      }
      const key = ref.slice(0, -5);
      const res = resolveSlot(d, key, definitions, rankScope);
      if (res.status === "ambiguous")
        error(
          "property.conflict",
          id +
            " has ambiguous property " +
            key +
            "; qualify as " +
            res.entries.map((e) => e.key).join(" or "),
          { owner: id, token: key },
        );
      else if (res.status !== "ok" || res.slot.spec.type !== "reference")
        error("rank.property", id + " has no declared reference property " + key, { owner: id, token: key });
      const parent = resolveBindingRef(d.propertyRefs, d, key, definitions, rankScope);
      if (parent) {
        requireDefinition(parent, id + " " + key, "progression");
        edges.add(parent);
      }
    }
    rankGraph.set(id, edges);
  }
  for (const cycle of findCycles(rankGraph)) error("rank.cycle", "Rank cycle: " + cycle.join(" -> "));

  function checkInputs(map, location) {
    for (const [ref, value] of Object.entries(map ?? {})) {
      const d = requireDefinition(ref, location, "value");
      if (!d) continue;
      try {
        typed(d.valueType, value);
      } catch (e) {
        error("value.type", location + " " + ref + " " + e.message);
      }
    }
  }
  for (const d of Object.values(definitions)) {
    const { id, creation, track } = d;
    if (d.progressionRef) requireDefinition(d.progressionRef, id, "progression");
    if ((creation && d.kind !== "system") || (track && d.kind !== "progression"))
      error("creation.kind", "Unexpected builder contract on " + id);
    for (const ref of creation?.typeRefs ?? []) requireDefinition(ref, id, "type");
    for (const field of creation?.steps?.flatMap((step) => step.fields) ?? []) {
      const refs = field.refs ?? [];
      const kind = {
        values: "value",
        array: "value",
        allocation: "value",
        progression: "progression",
        types: "type",
        instances: "type",
      }[field.kind];
      for (const ref of refs) {
        const target = requireDefinition(ref, id, kind);
        if (["array", "allocation"].includes(field.kind) && target?.valueType !== "integer")
          error("creation.type", "Expected an integer value for " + ref);
      }
      if (field.kind === "choice") requireDefinition(field.choiceRef, id, "choice");
      let originRefs = refs;
      if (field.kind === "origin" && !refs.length && field.optionFilter) {
        const conforms = field.optionFilter.conformsTo;
        for (const p of Array.isArray(conforms) ? conforms : conforms ? [conforms] : []) {
          requireDefinition(p, id, "protocol");
        }
        originRefs = Object.values(definitions)
          .filter((def) => !def.presentation?.hidden && matches(def, field.optionFilter, definitions))
          .map((def) => def.id);
      }
      if (
        (field.kind === "origin" && (!field.slot || !originRefs.length)) ||
        (field.kind === "array" &&
          (!field.arrays ||
            !refs.length ||
            Object.values(field.arrays).some((a) => a.length !== refs.length))) ||
        (field.kind === "allocation" && (!refs.length || field.points === undefined))
      )
        error("creation.field", "Incomplete " + field.kind + " field on " + id);
    }
    checkInputs(track?.startingValues, id);
    for (const ref of track?.preferred ?? []) requireDefinition(ref, id, "value");
    for (const ref of track?.instances ?? []) requireDefinition(ref, id, "type");
    const keys = new Set();
    for (const input of track?.inputs ?? []) {
      if (
        keys.has(input.id) ||
        !!input.targetRef === !!input.targets?.length ||
        input.minimum > input.maximum
      )
        error("track.input", "Invalid input " + input.id);
      keys.add(input.id);
      for (const ref of input.targetRef ? [input.targetRef] : (input.targets ?? [])) {
        const target = requireDefinition(ref, id, "value");
        if (target && !["number", "integer"].includes(target.valueType))
          error("track.type", "Expected a numeric value for " + ref);
      }
    }
  }
  checkInputs(character.baseValues, "baseValues");
  checkInputs(character.state.values, "state");
  for (const origin of character.build.origins) {
    requireDefinition(origin.definitionRef, `origin ${origin.slot}`);
  }
  for (const [instanceId, instance] of Object.entries(character.build.instances)) {
    requireDefinition(instance.definitionRef, `instance ${instanceId}`);
    for (const key of instance.sharedValues ?? []) {
      if (
        !Object.hasOwn(character.state.values, key) ||
        Object.hasOwn(instance.state ?? {}, key) ||
        Object.hasOwn(instance.values ?? {}, key)
      )
        error("pool.ambiguous", instanceId + " requires a root-only value for " + key);
    }
    checkInputs(instance.values, instanceId);
    checkInputs(instance.state, instanceId);
  }

  for (const pool of Object.values(definitions).filter((d) => d.resource?.dice)) {
    for (const values of [
      character.state.values,
      ...Object.values(character.build.instances).map((i) => i.state),
    ]) {
      const dice = values?.[pool.resource.currentValueRef];
      if (
        dice !== undefined &&
        (!Array.isArray(dice) ||
          dice.some((d) => d?.kind !== "rolledDie" || d.result > d.faces) ||
          new Set(dice.map((d) => d.id)).size !== dice.length)
      )
        error("resource.dice", pool.id + " requires distinct dice with valid results");
    }
  }
  for (const pool of Object.values(definitions).filter(
    (d) => d.resource && !d.resource.dice && definitions[d.resource.currentValueRef]?.valueType === "set",
  )) {
    for (const values of [
      character.state.values,
      ...Object.values(character.build.instances).map((i) => i.state),
    ]) {
      const items = values?.[pool.resource.currentValueRef];
      if (
        items !== undefined &&
        (!Array.isArray(items) ||
          items.some((x) => typeof x !== "string") ||
          new Set(items).size !== items.length)
      )
        error("resource.set", pool.id + " requires distinct string items");
    }
  }
  for (const ref of character.build.typeRefs ?? []) requireDefinition(ref, "build.typeRefs");
  for (const [key, obj] of Object.entries(character.build.instances)) {
    if (key === document.document.id) error("instance.identity", "Root and child IDs must differ");
    for (const ref of obj.typeRefs ?? []) requireDefinition(ref, key);
    for (const [ref, target] of Object.entries(obj.links ?? {})) {
      requireDefinition(ref, key, "relationship");
      if (target === key || (target !== document.document.id && !character.build.instances[target]))
        error("instance.target", key + " has an invalid relationship target");
    }
  }
  for (const [ref, version] of Object.entries(document.rules.pins ?? {})) {
    const def = requireDefinition(ref, "rules.pins");
    if (def && version !== (def.version ?? sources[effectiveSources[ref]]?.version)) {
      error("version.mismatch", ref + " requires " + version);
    }
  }
  const steps = advancement.steps;
  for (const [index, status] of inspectPlan(steps).entries()) {
    const { step } = status;
    if (status.conflict)
      warnings.push(rankWarning(status, definitions[step.progressionRef]?.name ?? step.progressionRef));
    if (index && step.level <= steps[index - 1].level)
      error("advancement.order", "Planned levels must be unique and increasing");
    if (index < advancement.attainedLevel && step.level !== index + 1)
      error("advancement.nonContiguous", "Missing attained level " + (index + 1));
    requireDefinition(step.progressionRef, `advancement step ${step.level}`, "progression");
    if (rankGraph.has(step.progressionRef))
      error("rank.derived", step.progressionRef + " derives its rank. Choose a directly levelled progression instead.");
    const track = definitions[step.progressionRef]?.track;
    for (const [id, value] of Object.entries(step.inputs ?? {})) {
      const input = track?.inputs?.find((x) => x.id === id);
      if (
        !input ||
        step.level === 1 ||
        (input.targetRef
          ? !Number.isInteger(value) || value < input.minimum || value > input.maximum
          : !input.targets?.includes(value))
      )
        error("advancement.input", "Invalid level " + step.level + " input " + id);
    }
    for (const ref of Object.keys(step.recordedValues ?? {})) {
      if (definitions[ref] || ref.startsWith(contextPrefix))
        error("advancement.shadow", "Recorded value shadows " + ref);
      if (recordedValues.has(ref))
        error("advancement.duplicateRecordedValue", `recorded value ${ref} occurs more than once`);
      recordedValues.add(ref);
    }
  }
  if (advancement.attainedLevel > steps.length) {
    error(
      "advancement.attainedBeyondPlan",
      `attained level ${advancement.attainedLevel} exceeds the ${steps.length}-step plan`,
    );
  }

  const selectionIds = new Set();
  const selections = [...advancement.selections];
  const conflicted = new Set();
  for (const { step, conflict } of inspectPlan(steps)) {
    const row = definitions[step.progressionRef]?.milestones?.find((m) => m.level === step.progressionLevel);
    for (const selection of step.selections ?? []) {
      if (!row?.choiceRefs?.includes(selection.choiceRef))
        error("advancement.choice", "Choice does not belong to the pinned rank");
      if (conflict) conflicted.add(selection);
      selections.push(selection);
    }
  }
  const { order: queryOrder, cycles: queryCycles } = toposortQueries(definitions);
  for (const qId of queryCycles) {
    error("query.cycle", `Query cycle involving ${qId}`, { owner: qId, token: qId });
  }
  const staticDefinedQueries = {};
  const definedQuerySet = new Set();
  for (const qId of queryOrder) {
    const q = definitions[qId]?.query;
    if (!q || q.scope !== "defined") continue;
    if ([...queryDependencies(q)].some((dep) => !definedQuerySet.has(dep))) continue;
    definedQuerySet.add(qId);
    staticDefinedQueries[qId] = Object.keys(definitions)
      .filter((defId) => matches(definitions[defId], q, definitions, { queries: staticDefinedQueries }))
      .sort();
  }

  const excludedSelections = new Map();
  for (const selection of selections) {
    if (!conflicted.has(selection) && selectionIds.has(selection.choiceRef)) {
      error("selection.duplicate", `choice ${selection.choiceRef} has more than one selection`);
    }
    if (!conflicted.has(selection)) selectionIds.add(selection.choiceRef);
    const choiceDefinition = requireDefinition(selection.choiceRef, "selection", "choice");
    if (!choiceDefinition?.choice) {
      if (choiceDefinition)
        error("selection.missingContract", `${selection.choiceRef} has no choice contract`);
      continue;
    }
    const { minimum, maximum, optionFilter } = choiceDefinition.choice;
    if (selection.optionRefs.length < minimum || selection.optionRefs.length > maximum) {
      error(
        "selection.cardinality",
        `${selection.choiceRef} selects ${selection.optionRefs.length}; expected ${minimum} to ${maximum}`,
        { token: selection.choiceRef },
      );
    }
    const excludedQueryIds = excludeRefs(optionFilter);
    for (const optionRef of selection.optionRefs) {
      const option = requireDefinition(optionRef, `selection ${selection.choiceRef}`);
      if (!option) continue;
      const staticMatch = matches(option, optionFilter, definitions, {
        queries: staticDefinedQueries,
        skipIn: (qId) => !definedQuerySet.has(qId),
        isExcluded: () => false,
      });
      if (!staticMatch) {
        if (
          typeof optionFilter.conformsTo === "string" &&
          !matches(option, { conformsTo: optionFilter.conformsTo, where: optionFilter.where }, definitions)
        ) {
          error(
            "selection.protocol",
            optionRef + " does not satisfy the protocol or property filter for " + selection.choiceRef,
          );
        } else if (optionFilter.kind && !Array.isArray(optionFilter.kind) && option.kind !== optionFilter.kind) {
          error("selection.optionKind", `${optionRef} does not match kind ${optionFilter.kind}`);
        } else if (optionFilter.category && option.category !== optionFilter.category) {
          error("selection.optionCategory", `${optionRef} does not match category ${optionFilter.category}`);
        } else if (
          optionFilter.within &&
          !Object.hasOwn(definitions[optionFilter.within]?.definitions ?? {}, option.id)
        ) {
          error("selection.optionScope", `${optionRef} is not declared within ${optionFilter.within}`);
        } else {
          error("selection.filter", `${optionRef} does not match the option filter for ${selection.choiceRef}`);
        }
      }
      if (!conflicted.has(selection)) {
        for (const qId of excludedQueryIds) {
          const queryDef = definitions[qId];
          if (queryDef?.kind !== "query" || !queryDef.query) continue;
          if (queryDef.query.scope === "defined") {
            if (definedQuerySet.has(qId) && staticDefinedQueries[qId].includes(optionRef))
              error("selection.excluded", `${optionRef} is excluded because it is in ${qId} (${selection.choiceRef})`);
          } else if (
            matches(option, queryDef.query, definitions, {
              queries: staticDefinedQueries,
              ignoreComposition: true,
            })
          ) {
            if (!excludedSelections.has(qId)) excludedSelections.set(qId, []);
            excludedSelections.get(qId).push({ choiceRef: selection.choiceRef, optionRef });
          }
        }
      }
    }
    for (const ref of Object.keys(selection.values ?? {}))
      requireValue(ref, `selection ${selection.choiceRef}.values`);
  }
  for (const [queryId, entries] of excludedSelections) {
    const seen = new Set();
    for (const { choiceRef, optionRef } of entries) {
      if (seen.has(optionRef))
        error("selection.excluded", `${optionRef} is excluded because it is already in ${queryId} (${choiceRef})`);
      seen.add(optionRef);
    }
  }

  const overrideGraph = new Map();
  const overrideTargets = new Set();
  for (const override of [...(character.build.overrides ?? []), ...(advancement.overrides ?? [])]) {
    const target = requireDefinition(override.targetRef, "override target");
    const replacement = requireDefinition(override.replacementRef, "override replacement");
    if (overrideTargets.has(override.targetRef)) {
      error("override.duplicateTarget", `${override.targetRef} has more than one replacement`);
    }
    overrideTargets.add(override.targetRef);
    if (replacement && replacement.replaces !== override.targetRef) {
      error(
        "override.mismatch",
        `${override.replacementRef} does not declare that it replaces ${override.targetRef}`,
      );
    }
    if (target && replacement) overrideGraph.set(override.targetRef, new Set([override.replacementRef]));
  }
  for (const target of overrideTargets) {
    if (definitions[target]?.replaces)
      error("override.chain", `Replacement chains are forbidden (${target} both replaces and is replaced)`, {
        token: target,
      });
  }
  for (const cycle of findCycles(overrideGraph)) {
    error("override.cycle", `override cycle: ${cycle.join(" -> ")}`);
  }

  const grantGraph = new Map();
  const valueGraph = new Map();
  const phaseOperation = {
    replace: new Set(["set"]),
    add: new Set(["add"]),
    multiply: new Set(["multiply"]),
    bounds: new Set(["minimum", "maximum"]),
    collection: new Set(["append", "appendAll", "remove", "removeAll"]),
  };

  function addValueEdges(target, expression, location) {
    if (!valueGraph.has(target)) valueGraph.set(target, new Set());
    for (const ref of expressionReferences(expression)) {
      requireValue(ref, location);
      if (!ref.startsWith(contextPrefix) && !recordedValues.has(ref)) valueGraph.get(target).add(ref);
    }
  }

  const pools = new Map();
  const currentValues = new Set(
    Object.values(definitions).flatMap((d) => (d.resource ? [d.resource.currentValueRef] : [])),
  );
  const diceValues = new Set(
    Object.values(definitions).flatMap((d) => (d.resource?.dice ? [d.resource.currentValueRef] : [])),
  );
  const completionEvents = new Set();
  for (const d of Object.values(definitions)) {
    if (!d.grantPolicy) continue;
    const ref = d.grantPolicy.eventRef;
    if (completionEvents.has(ref)) error("grant.event", "Duplicate grant completion event " + ref);
    completionEvents.add(ref);
  }
  function checkEmission(ref, id) {
    if (completionEvents.has(ref)) error("event.automatic", id + " cannot emit a grant report directly");
    if (requireDefinition(ref, id, "event")?.watch)
      error("event.automatic", id + " cannot emit a watched event directly");
  }
  function checkContract(id, d) {
    function field(f) {
      if (["enum", "components"].includes(f.type) && !f.options)
        error("input.options", id + " requires options");
      if (f.type === "selection") {
        checkResource(f.resourceRef);
        if (
          !definitions[f.resourceRef]?.resource?.dice ||
          (f.minimum ?? 1) < 0 ||
          (f.maximum ?? Infinity) < (f.minimum ?? 1)
        )
          error("input.selection", id + " requires a stored dice pool and valid selection bounds");
      }
      if (
        f.facesRef &&
        (requireDefinition(f.facesRef, id, "value")?.valueType !== "integer" || f.type !== "integer")
      )
        error("input.dice", id + " needs an integer die size");
      if (
        f.maximumRef &&
        (!["integer", "number"].includes(requireDefinition(f.maximumRef, id, "value")?.valueType) ||
          f.type !== "integer")
      )
        error("input.range", id + " needs a numeric maximum value");
      if (f.countInput && !f.facesRef)
        error("input.dice", id + " countInput requires facesRef");
      if (f.minimum > f.maximum) error("input.range", id + " has an invalid range");
      check(f.initial);
    }
    const action = d.capability?.resourceAction;
    if (action) {
      if (hasRollContract(d, definitions) || d.capability.relationshipChange)
        error("action.kind", id + " cannot combine resource changes with a roll or link");
      checkResource(action.resourceRef);
      for (const rows of [action.inputs, action.stages])
        if (rows && new Set(rows.map((r) => r.id)).size !== rows.length)
          error("action.duplicate", id + " has duplicate fields or stages");
      for (const f of action.inputs ?? []) {
        if (["selection", "value", "total"].includes(f.id))
          error("action.reserved", id + " uses a reserved input name");
        field(f);
        if (f.countInput) {
          const countField = action.inputs?.find((other) => other.id === f.countInput);
          if (!countField || countField.type !== "integer" || countField.facesRef)
            error("input.dice", id + " countInput must reference an integer input");
        }
      }
      check(action.total);
      let aggregated = false;
      for (const stage of action.stages ?? []) {
        if (stage.scope === "total") aggregated = true;
        else if (aggregated) error("action.order", id + " must adjust components before totals");
      }
      for (const row of action.changes) {
        checkResource(row.resourceRef);
        if (row.operation === "remove" || (row.operation === "set" && row.inputId)) {
          const input = action.inputs?.find((f) => f.id === row.inputId);
          if (input?.type !== "selection" || input.resourceRef !== row.resourceRef)
            error(
              row.operation === "remove" ? "action.remove" : "action.input",
              id + " must target a selection from its own pool",
            );
        } else if (row.inputId) error("action.input", id + " only remove or dice set accepts inputId");
        const currentType = definitions[definitions[row.resourceRef]?.resource?.currentValueRef]?.valueType;
        if (row.operation === "restore" && currentType === "set")
          error("action.amount", id + " has an invalid change amount");
        if (Boolean(row.value) === ["restore", "clear", "remove"].includes(row.operation))
          error("action.amount", id + " has an invalid change amount");
        check(row.condition);
        check(row.value);
      }
      for (const expr of Object.values(action.outputs ?? {})) check(expr);
      for (const row of action.emits ?? []) {
        checkEmission(row.eventRef, id);
        check(row.condition);
      }
    }
    const rollPrefix = "rolemodel.context.roll.";
    const itemPrefix = "rolemodel.context.item.";
    const singleDieFields = new Set(["result", "naturalResult", "faces", "position", "id"]);
    const dieFields = new Set(["id", "position", "group", "faces", "naturalResult", "result", "kept"]);
    function checkDieItemRefs(expr) {
      for (const ref of expressionReferences(expr)) {
        if (!ref.startsWith(itemPrefix)) continue;
        if (!dieFields.has(ref.slice(itemPrefix.length)))
          error("roll.binding", id + " references unknown die field " + ref);
      }
    }
    const bindingSupports = (bindings, bindingId, field) => {
      const b = bindings?.find((row) => row.id === bindingId);
      if (!b) return false;
      return field === "results" || (b.count === 1 && singleDieFields.has(field));
    };
    function checkRollRefs(expr, { mode, bindingSets }) {
      for (const ref of expressionReferences(expr)) {
        if (!ref.startsWith(rollPrefix)) continue;
        const tail = ref.slice(rollPrefix.length);
        if (mode === "step") {
          if (tail !== "adjustment")
            error("roll.binding", id + " roll step/binding cannot reference " + ref);
          continue;
        }
        if (mode === "beforeRoll") {
          error("roll.binding", id + " cannot reference " + ref + " before rolling");
          continue;
        }
        if (tail === "total") continue;
        if (tail === "outcome") {
          if (mode !== "afterOutcome" && mode !== "draw")
            error("roll.binding", id + " cannot reference " + ref + " in " + mode);
          continue;
        }
        if (tail === "draw.result") {
          if (mode !== "draw")
            error("roll.binding", id + " cannot reference " + ref + " outside draw.repeatWhile");
          continue;
        }
        const parts = tail.split(".");
        if (parts.length !== 2 || (parts[1] !== "results" && !singleDieFields.has(parts[1]))) {
          error("roll.binding", id + " references invalid roll field " + ref);
          continue;
        }
        if (bindingSets && !bindingSets.some((bs) => bindingSupports(bs, parts[0], parts[1])))
          error("roll.binding", id + " references unavailable roll binding " + ref);
      }
    }
    function checkRollConfig(
      resolved,
      local,
      { requireOutcomes = false, sources = {}, ownerDef = d, requireDeclared = ownerDef?.kind === "protocol" } = {},
    ) {
      const groups = resolved.groups ?? [];
      if (new Set(groups).size !== groups.length)
        error("roll.groups", id + " requires distinct component groups");
      for (const step of resolved.steps ?? [])
        if (!groups.includes(step.group)) error("roll.group", id + " lacks group " + step.group);
      const stepScope = sources.steps ?? (ownerDef?.kind === "protocol" ? ownerDef.id : undefined);
      for (const step of local.steps ?? []) {
        check(step.count);
        checkRollRefs(step.count, { mode: "step" });
        checkPropertyRefs(step.count, ownerDef, stepScope, id, { requireDeclared });
        if (step.condition !== undefined) {
          check(step.condition);
          checkRollRefs(step.condition, { mode: "step" });
          checkPropertyRefs(step.condition, ownerDef, stepScope, id, { requireDeclared });
        }
      }
      for (const binding of local.bindings ?? []) {
        if (binding.when === undefined) continue;
        check(binding.when);
        checkRollRefs(binding.when, { mode: "step" });
        checkDieItemRefs(binding.when);
        checkPropertyRefs(
          binding.when,
          ownerDef,
          sources.bindings?.[binding.id] ?? (ownerDef?.kind === "protocol" ? ownerDef.id : undefined),
          id,
          { requireDeclared },
        );
      }
      if (resolved.adjustmentInput && !(resolved.steps?.length))
        error("roll.input", id + " requires roll steps for situational adjustments");
      for (const rows of [local.outcomes, local.bindings])
        if (rows && new Set(rows.map((r) => r.id)).size !== rows.length)
          error("roll.duplicate", id + " contains duplicate IDs");
      const outcomeScope = sources.outcomes ?? (ownerDef?.kind === "protocol" ? ownerDef.id : undefined);
      for (const [i, row] of (local.outcomes ?? []).entries()) {
        if (Boolean(row.when) === (i === local.outcomes.length - 1))
          error("roll.default", id + " requires exactly one unconditional outcome, last");
        check(row.when);
        check(row.draw?.repeatWhile);
        checkPropertyRefs(row.when, ownerDef, outcomeScope, id, { requireDeclared });
        checkPropertyRefs(row.draw?.repeatWhile, ownerDef, outcomeScope, id, { requireDeclared });
        for (const event of row.emits ?? []) checkEmission(event, id);
      }
      for (const row of resolved.outcomes ?? []) {
        checkRollRefs(row.when, { mode: "outcome", bindingSets: [resolved.bindings ?? []] });
        if (row.draw) {
          if (!resolved.bindings?.some((b) => b.id === row.draw.target && b.count === 1))
            error("roll.target", id + " requires a single-die bound selection");
          checkRollRefs(row.draw.repeatWhile, { mode: "draw", bindingSets: [resolved.bindings ?? []] });
        }
      }
      for (const hook of Object.values(local.onOutcome ?? {}))
        for (const event of hook.emits ?? []) checkEmission(event, id);
      if (resolved.onOutcome && (requireOutcomes || resolved.outcomes)) {
        for (const outcomeId of Object.keys(resolved.onOutcome)) {
          if (!resolved.outcomes?.some((o) => o.id === outcomeId))
            error("roll.outcome", id + " references unknown outcome " + outcomeId);
        }
      }
    }
    if (d.roll && d.kind !== "protocol")
      error("roll.definition", id + " roll configuration belongs on a protocol");
    if (d.kind === "protocol" && d.roll) {
      const allowed = allowedKinds(d, definitions);
      if (allowed && !allowed.has("capability"))
        error("roll.kind", id + " roll protocol must allow capabilities");
      const rollSources = {};
      const resolved = resolveRollConfig(
        d.roll,
        definitions,
        protocolsOf(d, definitions),
        (field, srcs) =>
          error("roll.conflict", id + " has conflicting roll " + field + " from " + srcs.join(", ")),
        rollSources,
      );
      for (const field of ["property", "adjustmentProperty"]) {
        const key = d.roll[field];
        if (!key) continue;
        const res = resolveSlot(d, key, definitions, d.id);
        if (res.status === "ambiguous")
          error(
            "property.conflict",
            id +
              " has ambiguous property " +
              key +
              "; qualify as " +
              res.entries.map((e) => e.key).join(" or "),
            { owner: id, token: key },
          );
        else if (res.status === "unknown" || res.status === "undeclared")
          error("property.unknown", id + " must declare property " + key + " in properties", {
            owner: id,
            token: key,
          });
        else if (res.status === "ok") {
          if (
            field === "property" &&
            (res.slot.spec.type !== "value" || !["dice", "list"].includes(res.slot.spec.valueType))
          )
            error("roll.property", id + " roll.property " + key + " must be a dice or list value", {
              owner: id,
              token: key,
            });
          if (
            field === "adjustmentProperty" &&
            (res.slot.spec.type !== "value" || res.slot.spec.valueType !== "integer")
          )
            error("roll.property", id + " roll.adjustmentProperty " + key + " must be an integer value", {
              owner: id,
              token: key,
            });
        }
      }
      checkRollConfig(resolved, d.roll, { requireOutcomes: false, sources: rollSources, ownerDef: d });
    }
    if (hasRollContract(d, definitions)) {
      if (d.capability.relationshipChange)
        error("action.kind", id + " cannot combine a relationship change with a roll");
      const localRoll = d.capability.roll ?? {};
      const conflicted = new Set();
      const rollSources = {};
      const resolved = resolveRollConfig(
        localRoll,
        definitions,
        protocolsOf(d, definitions),
        (field, srcs) => {
          conflicted.add(field);
          error("roll.conflict", id + " has conflicting roll " + field + " from " + srcs.join(", "));
        },
        rollSources,
      );
      checkRollConfig(resolved, localRoll, {
        requireOutcomes: true,
        sources: rollSources,
        ownerDef: d,
      });
      if (!resolved.property && !conflicted.has("property"))
        error("capability.roll", id + " requires a roll property");
      for (const field of ["property", "adjustmentProperty"]) {
        const key = resolved[field];
        if (!key) continue;
        const res = resolveSlot(d, key, definitions, rollSources[field]);
        if (res.status === "ambiguous")
          error(
            "property.conflict",
            id +
              " has ambiguous property " +
              key +
              "; qualify as " +
              res.entries.map((e) => e.key).join(" or "),
            { owner: id, token: key },
          );
        else if (res.status === "unknown")
          error("property.unknown", id + " references unknown property " + key, { owner: id, token: key });
        else if (!resolveBindingRef(valueBindings(d, definitions), d, key, definitions, rollSources[field]))
          error("capability.roll", id + " must publish " + key);
      }
    }
    if (d.contributions && new Set(d.contributions.map((r) => r.id)).size !== d.contributions.length)
      error("roll.duplicate", id + " contains duplicate IDs");
    const rollStages = new Set(["beforeRoll", "afterRoll", "afterOutcome"]);
    for (const c of d.contributions ?? []) {
      let target;
      if (c.protocolRef) {
        requireDefinition(c.protocolRef, id, "protocol");
        checkProtocolKind(id, c.protocolRef, "capability", id + " contribution target");
      }
      if (c.actionRef) {
        target = requireDefinition(c.actionRef, id, "capability");
      }
      if (c.participation === "required" && !c.group)
        error("contribution.group", id + " requires a choice group");
      let called;
      if (c.useRef) {
        if (c.actionRef === c.useRef)
          error("contribution.nested", id + " cannot target itself via useRef");
        const calledDef = requireDefinition(c.useRef, id, "capability");
        if (hasRollContract(calledDef, definitions) || calledDef?.capability?.relationshipChange)
          error("contribution.use", id + " useRef must be a local resource or cost capability");
        called = calledDef?.capability?.resourceAction;
        if (called) {
          if (called.stages?.length)
            error("contribution.nested", id + " requires an unstaged operation");
          if (
            called.inputs?.length &&
            (c.input ||
              c.participation === "automatic" ||
              called.inputs.some((f) => f.type === "components" || f.facesRef))
          )
            error(
              "contribution.inputs",
              id + " must use the called operation's simple inputs with explicit selection",
            );
        }
      }
      const prefix = "rolemodel.context.use.outputs.";
      for (const expr of [
        c.value,
        c.when,
        c.bonus,
        c.adjustment,
        c.extraDice,
        ...(c.dieOperations ?? []).map((o) => o.value),
      ])
        for (const ref of expressionReferences(expr))
          if (ref.startsWith(prefix) && !Object.hasOwn(called?.outputs ?? {}, ref.slice(prefix.length)))
            error("contribution.output", id + " references unknown output " + ref);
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
        for (const ref of expressionReferences(expr))
          if (ref.startsWith(prefix))
            error("contribution.output", id + " cannot reference " + ref + " in condition, check, or costs");
      const contribOwner = c.actionRef ? target : definitions[c.protocolRef];
      const contribScope = c.actionRef ? undefined : c.protocolRef;
      for (const expr of Object.values(c.costs ?? {})) checkPropertyRefs(expr, contribOwner, contribScope, id);
      const hasRollEffect = Boolean(
        c.adjustment || c.bonus || c.extraDice || c.check || c.dieOperations !== undefined,
      );
      if (c.repeatRoll) {
        if (hasRollEffect || c.value !== undefined || c.stage !== "beforeRoll" || c.participation !== "optional")
          error("roll.repeat", id + " requires a standalone optional beforeRoll replacement");
        for (const ref of c.repeatRoll.resetOn) requireDefinition(ref, id, "event");
        const ref = c.repeatRoll.outcomeProtocolRef;
        if (ref) {
          const protocol = requireDefinition(ref, id, "protocol");
          for (const outcome of c.repeatRoll.outcomes)
            if (!protocol?.roll?.outcomes?.some((o) => o.id === outcome))
              error("roll.repeat", id + " cannot repeat unknown outcome " + outcome);
        }
      }
      if (c.value !== undefined) {
        if (hasRollEffect)
          error("contribution.kind", id + " cannot combine value with roll contribution fields");
        for (const costKey of Object.keys(c.costs ?? {}))
          if (diceValues.has(costKey.replace(/^rolemodel\.context\.owner\./, "")))
            error(
              "contribution.cost",
              id + " must use a dice selection instead of numeric cost for " + costKey,
            );
        if (c.actionRef) {
          if (!target?.capability?.resourceAction?.stages?.some((s) => s.id === c.stage))
            error("contribution.stage", id + " requires a declared stage");
        } else if (c.protocolRef) {
          const conforming = Object.values(definitions).filter(
            (def) => def.kind === "capability" && declares(def, c.protocolRef, definitions),
          );
          if (
            conforming.length &&
            !conforming.some((def) => def.capability?.resourceAction?.stages?.some((s) => s.id === c.stage))
          )
            error(
              "contribution.stage",
              id + " requires a declared stage on a capability conforming to " + c.protocolRef,
            );
        }
        if (c.input) {
          field(c.input);
          if (c.participation === "automatic")
            error("contribution.input", id + " needs explicit selection");
        }
        check(c.value);
        check(c.when);
        check(c.condition);
        checkPropertyRefs(c.value, contribOwner, contribScope, id);
        checkPropertyRefs(c.when, contribOwner, contribScope, id);
        checkPropertyRefs(c.condition, contribOwner, contribScope, id);
      } else {
        if (c.when !== undefined || c.input !== undefined)
          error("contribution.kind", id + " cannot use when or input without value");
        if (!rollStages.has(c.stage))
          error("contribution.stage", id + " requires a roll stage (beforeRoll, afterRoll, afterOutcome)");
        if (c.actionRef && target && !hasRollContract(target, definitions))
          error("contribution.target", id + " targets " + c.actionRef + " which is not a roll capability");
        let bindingSets = null;
        if (c.actionRef && hasRollContract(target, definitions)) {
          const targetRoll = resolveRollConfig(
            target.capability.roll ?? {},
            definitions,
            protocolsOf(target, definitions),
            () => {},
          );
          bindingSets = [targetRoll.bindings ?? []];
        } else if (c.protocolRef) {
          const conforming = Object.values(definitions).filter(
            (def) =>
              def.kind === "capability" &&
              hasRollContract(def, definitions) &&
              declares(def, c.protocolRef, definitions),
          );
          if (conforming.length) {
            bindingSets = conforming.map(
              (def) =>
                resolveRollConfig(
                  def.capability.roll ?? {},
                  definitions,
                  protocolsOf(def, definitions),
                  () => {},
                ).bindings ?? [],
            );
          } else {
            const p = definitions[c.protocolRef];
            if (p?.kind === "protocol") {
              const protoRoll = resolveRollConfig(
                {},
                definitions,
                [c.protocolRef, ...protocolsOf(p, definitions)],
                () => {},
              );
              if (protoRoll.bindings?.length) bindingSets = [protoRoll.bindings];
            }
          }
        }
        if (c.check) {
          if (c.stage !== "beforeRoll") error("check.timing", id + " checks must precede the main roll");
          let p;
          if (c.check.protocolRef) {
            p = requireDefinition(c.check.protocolRef, id, "protocol");
            checkProtocolKind(id, c.check.protocolRef, "capability", id + " check protocol");
          }
          const checkSources = {};
          const checkRoll = resolveRollConfig(
            c.check,
            definitions,
            p ? [c.check.protocolRef, ...protocolsOf(p, definitions)] : [],
            (field, srcs) =>
              error("roll.conflict", id + " has conflicting roll " + field + " from " + srcs.join(", ")),
            checkSources,
          );
          checkRollConfig(checkRoll, c.check, {
            requireOutcomes: true,
            sources: checkSources,
            requireDeclared: false,
          });
          check(c.check.dice);
          check(c.check.modifier);
          check(c.check.adjustment);
          for (const expr of Object.values(c.check.properties ?? {})) check(expr);
        }
        for (const expr of [
          c.condition,
          c.adjustment,
          c.bonus,
          c.extraDice,
          ...(c.dieOperations ?? []).map((o) => o.value),
        ]) {
          check(expr);
          checkRollRefs(expr, { mode: c.stage, bindingSets });
          checkPropertyRefs(expr, contribOwner, contribScope, id);
        }
        if (c.adjustment && c.stage !== "beforeRoll")
          error("roll.adjustment", id + " must adjust before rolling");
        let inputs = 0;
        for (const op of c.dieOperations ?? []) {
          if (c.stage !== "afterRoll") error("roll.timing", id + " must modify dice after rolling");
          if (Boolean(op.target) !== (op.operation !== "rerollAll"))
            error("roll.target", id + " has an invalid die target");
          if (op.target && bindingSets && !bindingSets.some((bs) => bs.some((b) => b.id === op.target)))
            error("roll.target", id + " references unknown roll binding " + op.target);
          if (op.keep && op.operation !== "reroll") error("roll.keep", id + " requires a reroll");
          if (op.input) inputs++;
          if (Boolean(op.value || op.input) !== ["add", "set"].includes(op.operation) || (op.input && op.value))
            error("roll.value", id + " has an invalid die operation");
        }
        if (inputs > 1 || (inputs && c.participation === "automatic"))
          error("roll.choice", id + " needs one player input");
      }
    }
    if (d.selectFromRef) {
      const source = requireDefinition(d.selectFromRef, id, "value");
      if (d.kind !== "value" || d.valueType !== "enum" || !["list", "set"].includes(source?.valueType))
        error("selection.type", id + " requires an enum and a list or set of choices");
      addValueEdges(id, { kind: "reference", valueRef: d.selectFromRef }, id);
    }
    function check(expr) {
      for (const ref of expressionReferences(expr)) requireValue(ref, id);
    }
    function checkResource(ref) {
      const resource = requireDefinition(ref, id, "resource");
      if (resource && !resource.resource)
        error("resource.contract", id + " requires a first-class resource " + ref);
    }
    if ((d.kind === "relationship") !== Boolean(d.relationship))
      error("relationship.kind", id + " must pair relationship kind and contract");
    if (d.relationship) {
      const { targetProtocolRef, capacityRef, unitsRef } = d.relationship;
      if (targetProtocolRef) requireDefinition(targetProtocolRef, id, "protocol");
      if (unitsRef && !capacityRef) error("relationship.units", id + " needs a capacity");
      for (const ref of [unitsRef, capacityRef])
        if (ref && requireDefinition(ref, id, "value")?.valueType !== "integer")
          error("relationship.capacity", id + " needs an integer value for " + ref);
    }
    if (d.capability?.relationshipChange)
      requireDefinition(d.capability.relationshipChange.relationshipRef, id, "relationship");
    if (d.kind === "resource" && !d.resource) error("resource.missing", id + " requires a resource contract");
    if (d.capability && d.kind !== "capability") error("capability.kind", id + " must be a capability");
    if (d.resource) {
      if (d.kind !== "resource") error("resource.kind", id + " must be a resource");
      const { currentValueRef: current, maximumValueRef: maximum } = d.resource;
      const currentDef = requireDefinition(current, id, "value");
      const isSet = currentDef?.valueType === "set";
      if (d.resource.dice) {
        const { facesRef, minimumRef } = d.resource.dice;
        for (const ref of [maximum, facesRef, minimumRef].filter(Boolean))
          if (requireDefinition(ref, id, "value")?.valueType !== "integer")
            error("resource.dice", id + " needs integer dice parameters");
        if (
          currentDef?.valueType !== "list" ||
          d.resource.initial !== "empty" ||
          d.resource.capacityPolicy
        )
          error("resource.dice", id + " requires an initially empty list without a numeric capacity policy");
      } else if (isSet) {
        if (d.resource.initial !== "empty" || d.resource.capacityPolicy)
          error("resource.set", id + " requires an initially empty set without a numeric capacity policy");
        if (maximum && requireDefinition(maximum, id, "value")?.valueType !== "integer")
          error("resource.type", id + " needs an integer capacity for a set resource");
      } else {
        if (!maximum && (d.resource.initial !== "empty" || d.resource.dice || d.resource.capacityPolicy))
          error("resource.counter", id + " must be an initially empty numeric counter");
        for (const key of [current, maximum].filter(Boolean)) {
          const value = key === current ? currentDef : requireDefinition(key, id, "value");
          if (value && !["integer", "number"].includes(value.valueType))
            error("resource.type", id + " requires numeric values");
        }
      }
      if (currentValues.has(maximum) || pools.has(current))
        error("resource.identity", "Use one resource definition per current value: " + current);
      if (
        maximum &&
        definitions[current]?.valueType === "integer" &&
        definitions[maximum]?.valueType !== "integer"
      )
        error("resource.type", id + " needs an integer capacity for an integer quantity");
      if (d.propertyRefs?.maximum && d.propertyRefs.maximum !== maximum)
        error("resource.maximum", id + " publishes a conflicting maximum");
      pools.set(current, id);
    }
    for (const [key, ref] of Object.entries(valueBindings(d, definitions) ?? {})) {
      if (definitions[ref] && definitions[ref].kind !== "value")
        error("property.unknown", id + " has no protocol declaring " + key + " as a reference", {owner:id,token:key});
      else requireValue(ref, id);
      if (currentValues.has(ref))
        error("resource.property", id + " cannot expose stored quantities as modifier targets");
    }
    if (d.duration) {
      if (d.kind !== "effect") error("duration.kind", id + " must be an effect");
      requireDefinition(d.duration.eventRef, id, "event");
      check(d.duration.occurrences);
    }
    if (d.watch) {
      if (d.kind !== "event") error("event.kind", id + " must be an event");
      checkResource(d.watch.resourceRef);
      if (d.watch.change === "full" && !definitions[d.watch.resourceRef]?.resource?.maximumValueRef)
        error("resource.counter", id + " cannot watch a counter for full");
    }
    for (const ref of d.capability?.emits ?? []) checkEmission(ref, id);
    if (d.capability?.activationRef) requireValue(d.capability.activationRef, id);
    if (d.grantPolicy) {
      requireDefinition(d.grantPolicy.eventRef, id, "event");
      if (!d.resource || d.resource.initial !== "empty" || d.resource.dice ||
          !["integer","number"].includes(definitions[d.resource.currentValueRef]?.valueType))
        error("ledger.pool", id + " needs an initially empty numeric resource");
    }
    if (d.consumeRef) {
      const pool = requireDefinition(d.consumeRef, id, "resource");
      if (!d.capability || !pool?.grantPolicy || (pool.grantPolicy.selection === "explicit" && !d.grantSourceRef))
        error("ledger.spend", id + " requires a grant resource and any explicit source");
    }
    if (d.grantSourceRef) {
      requireDefinition(d.grantSourceRef, id);
      if (!d.consumeRef) error("ledger.source", id + " needs a grant action");
    }
    if (d.grantOverride) {
      const pool = requireDefinition(d.grantOverride.resourceRef, id, "resource");
      if (!pool?.grantPolicy || Object.keys(d.grantOverride.rates ?? {}).some(k => !Object.hasOwn(pool.grantPolicy.rates, k)))
        error("grant.override", id + " needs a grant policy with matching rates");
    }
    const rate = d.grantOverride?.consumeOnGain;
    if (rate) {
      const pool = definitions[d.grantOverride.resourceRef];
      if (!Object.hasOwn(pool?.grantPolicy?.rates ?? {}, rate) || d.consumeRef ||
          !d.capability?.gains?.[pool.resource?.currentValueRef] || d.grantOverride.timing !== "immediate")
        error("grant.consume", id + " needs an immediate capability gain and a defined rate");
    }
    for (const ref of d.grantOverride?.expiresOn ?? []) requireDefinition(ref, id, "event");
    for (const response of d.on ?? []) {
      requireDefinition(response.eventRef, id, "event");
      const { resourceRef, emitRef, startRef, endRef, amount, condition } = response;
      if (response.offerRef) requireDefinition(response.offerRef, id, "capability");
      if (response.grantSourceRef) {
        requireDefinition(response.grantSourceRef, id);
        if (!completionEvents.has(response.eventRef))
          error("ledger.event", id + " can only filter sources on grant completion");
      }
      if (response.offer?.optional === false)
        error("event.offer", id + " cannot require an offered action");
      if ([resourceRef, emitRef, startRef, endRef, response.offerRef, response.offer].filter(Boolean).length !== 1 || (amount && !resourceRef))
        error("event.response", id + " needs exactly one response target and amounts require resources");
      if (resourceRef) checkResource(resourceRef);
      if (emitRef) checkEmission(emitRef, id);
      if (startRef) requireDefinition(startRef, id, "effect");
      if (endRef) requireDefinition(endRef, id, "effect");
      check(amount);
      check(condition);
    }
  }
  for (const [ref, ledger] of Object.entries(character.state.ledgers ?? {})) {
    if (!requireDefinition(ref, "ledger", "resource")?.grantPolicy) error("grant.pool", "Unknown ledger " + ref);
    const ids = new Set();
    for (const g of ledger.grants) {
      requireDefinition(g.sourceRef, "grant");
      if (ids.has(g.id) || g.id >= ledger.nextId || g.spent + g.remaining > g.amount)
        error("ledger.grant", "Invalid grant " + g.id);
      ids.add(g.id);
    }
    if (ledger.currentGrantIds.some((id) => !ids.has(id)) || ledger.currentUnits > ledger.totalUnits ||
        ledger.lastUnits > ledger.totalUnits) error("ledger.units", "Invalid grant progress");
  }
  for (const [key, saved] of Object.entries(character.state.storedRolls ?? {})) {
    const [source, name] = key.split("/");
    const rule = definitions[source]?.contributions?.find((c) => c.id === name)?.repeatRoll;
    if (key !== source + "/" + name || !rule?.outcomes.includes(saved.outcome))
      error("roll.stored", "Invalid stored roll for " + key);
  }
  const activityKeys = new Set(), activityEffects = new Set();
  for (const activity of character.state.activities ?? []) {
    const { subject, capabilityRef, activation, resourceRef, paid, required, upfront } = activity;
    const key = JSON.stringify([subject, capabilityRef, activation]);
    const cap = requireDefinition(capabilityRef, "activities", "capability")?.capability;
    const terms = activationTerms(definitions, activation);
    const policy = terms.continuation;
    if (policy?.effectRef && !activity.paused) {
      if (activityEffects.has(policy.effectRef) || !Object.hasOwn(character.state.effects ?? {}, policy.effectRef))
        error("activity.effect", "Missing or shared activity effect for " + capabilityRef);
      activityEffects.add(policy.effectRef);
    }
    if (activityKeys.has(key) || paid >= required || !policy ||
        (activity.paused && policy.interruption !== "pause") ||
        terms.activationCost?.resourceRef !== resourceRef ||
        (!cap?.activationRef && !activationList(cap?.activation).includes(activation)) ||
        (subject !== document.document.id && !Object.hasOwn(character.build.instances, subject)) ||
        (Boolean(upfront) !== (cap?.costTiming === "upfront")))
      error("activity.invalid", "Invalid progress for " + capabilityRef);
    for (const ref of Object.keys(upfront ?? {}))
      if (!currentValues.has(ref)) error("activity.cost", "Invalid prepaid resource " + ref);
    activityKeys.add(key);
  }
  for (const holder of [character.state, ...Object.values(character.build.instances)]) {
    for (const [ref, n] of Object.entries(holder.effects ?? {})) {
      const d = requireDefinition(ref, "effects", "effect");
      if (d && Boolean(d.duration) !== n > 0)
        error("effect.duration", "Invalid remaining duration for " + ref);
    }
    for (const ref of Object.keys(holder.capacities ?? {})) requireDefinition(ref, "capacities", "value");
  }

  // A direct modifier can address a property published only while a grant is active.
  const publishers = Object.values(definitions)
    .flatMap((d) => [
      ...(d.extendsRef && d.propertyRefs ? [{ targetRef: d.extendsRef, propertyRefs: d.propertyRefs }] : []),
      ...(d.mechanics ?? []),
      ...(d.milestones ?? []).flatMap((m) => m.mechanics ?? []),
    ])
    .filter((m) => m.propertyRefs && (!m.kind || m.kind === "confer"));
  function inspectMechanic(mechanic, owner) {
    if (mechanic.kind === "confer") {
      for (const ref of [mechanic.protocolRef, mechanic.matchProtocolRef, mechanic.sourceProtocolRef])
        if (ref) requireDefinition(ref, owner, "protocol");
      const kind = mechanic.targetKind ?? definitions[mechanic.targetRef]?.kind;
      checkProtocolKind(owner, mechanic.protocolRef, kind, mechanic.targetRef ?? owner + " target");
      checkProtocolKind(owner, mechanic.matchProtocolRef, kind, mechanic.targetRef ?? owner + " target");
      if (mechanic.targetRef) {
        const target = requireDefinition(mechanic.targetRef, owner);
        if (target && !["type", "feature", "capability", "resource", "effect"].includes(target.kind))
          error("protocol.target", owner + " cannot confer on " + target.id);
      }
      for (const [key, ref] of Object.entries(mechanic.propertyRefs ?? {})) {
        const res = resolveSlot(definitions[mechanic.protocolRef], key, definitions, mechanic.protocolRef);
        if (res.status === "ambiguous")
          error(
            "property.conflict",
            owner +
              " has ambiguous property " +
              key +
              "; qualify as " +
              res.entries.map((e) => e.key).join(" or "),
            { owner, token: key },
          );
        else if (res.status === "unknown")
          error("property.unknown", owner + " has no protocol declaring " + key, { owner, token: key });
        requireDefinition(ref, owner, "value");
        if (currentValues.has(ref))
          error("resource.property", owner + " cannot expose stored quantities as modifier targets");
      }
      for (const ref of expressionReferences(mechanic.condition)) requireValue(ref, owner);
    }
    if (mechanic.kind === "modify" && !mechanic.targetValueRef) {
      const { definitionRef, protocolRef, property } = mechanic;
      if (!property || Boolean(definitionRef) === Boolean(protocolRef))
        error("property.target", owner + " must target one definition or protocol");
      if (mechanic.sourceProtocolRef) {
        requireDefinition(mechanic.sourceProtocolRef, owner, "protocol");
        if (!mechanic.attached) error("property.source", owner + " needs an attached modifier");
      }
      if (protocolRef) requireDefinition(protocolRef, owner, "protocol");
      const target = definitionRef && requireDefinition(definitionRef, owner);
      const propOwner = target || definitions[protocolRef];
      const propRes = resolveSlot(propOwner, property, definitions, protocolRef);
      if (propRes.status === "ambiguous")
        error(
          "property.conflict",
          owner +
            " has ambiguous property " +
            property +
            "; qualify as " +
            propRes.entries.map((e) => e.key).join(" or "),
          { owner, token: property },
        );
      else if (propRes.status === "unknown")
        error("property.unknown", owner + " has no protocol declaring " + property, {
          owner,
          token: property,
        });
      if (mechanic.whenProperty) {
        const whenRes = resolveSlot(propOwner, mechanic.whenProperty.key, definitions, protocolRef);
        if (whenRes.status === "ambiguous")
          error(
            "property.conflict",
            owner +
              " has ambiguous property " +
              mechanic.whenProperty.key +
              "; qualify as " +
              whenRes.entries.map((e) => e.key).join(" or "),
            { owner, token: mechanic.whenProperty.key },
          );
        else if (whenRes.status === "unknown")
          error("property.unknown", owner + " has no protocol declaring " + mechanic.whenProperty.key, {
            owner,
            token: mechanic.whenProperty.key,
          });
      }
      const hasBoundProperty =
        target &&
        (Boolean(resolveBindingRef(target.propertyRefs, target, property, definitions, protocolRef)) ||
          publishers.some(
            (m) =>
              (m.targetRef === target.id || m.targetKind === target.kind) &&
              (propRes.status === "ok"
                ? Boolean(
                    resolveBindingRef(
                      m.propertyRefs,
                      definitions[m.protocolRef] ?? target,
                      propRes.slot.key,
                      definitions,
                      m.protocolRef,
                    ),
                  )
                : Object.hasOwn(m.propertyRefs, property)),
          ));
      if (target && !(property === "maximum" && target.resource?.maximumValueRef) && !hasBoundProperty)
        error("property.unknown", definitionRef + " has no property " + property);
      const key =
        property === "maximum" && target?.resource
          ? target.resource.maximumValueRef
          : resolveBindingRef(target?.propertyRefs, target, property, definitions, protocolRef);
      if (propRes.status === "ok" && propRes.slot.spec.type === "reference")
        error("property.static", owner + " cannot modify reference property " + property);
      if (key && !mechanic.attached) addValueEdges(key, mechanic.value, owner);
      else for (const ref of expressionReferences(mechanic.value)) requireValue(ref, owner);
    }
    if (mechanic.kind === "grant") {
      requireDefinition(mechanic.definitionRef, `${owner} grant`);
      if (!grantGraph.has(owner)) grantGraph.set(owner, new Set());
      grantGraph.get(owner).add(mechanic.definitionRef);
      for (const ref of expressionReferences(mechanic.condition))
        requireValue(ref, `${owner} grant condition`);
    }
    if (mechanic.kind === "derive") {
      if (currentValues.has(mechanic.valueRef))
        error("resource.derived", owner + " cannot derive a stored quantity");
      requireValue(mechanic.valueRef, `${owner} derive target`);
      addValueEdges(mechanic.valueRef, mechanic.expression, `${owner} derive expression`);
    }
    if (mechanic.kind === "modify") {
      if (
        mechanic.targetValueRef &&
        (mechanic.property ||
          mechanic.attached ||
          mechanic.definitionRef ||
          mechanic.protocolRef ||
          mechanic.sourceProtocolRef ||
          mechanic.whenProperty)
      )
        error("property.target", owner + " cannot combine a value target with a property target");
      if (currentValues.has(mechanic.targetValueRef))
        error("resource.modifier", owner + " must change a stored quantity through a transition");
      if (mechanic.targetValueRef) requireValue(mechanic.targetValueRef, `${owner} modifier target`);
      if (!phaseOperation[mechanic.phase]?.has(mechanic.operation)) {
        error("modifier.phaseOperation", `${owner} uses ${mechanic.operation} in ${mechanic.phase}`, {
          owner,
          token: mechanic.operation,
          phase: mechanic.phase,
          allowed: [...(phaseOperation[mechanic.phase] ?? [])],
        });
      }
      if (Boolean(mechanic.stackingKey) !== Boolean(mechanic.stacking)) {
        error("modifier.stackingContract", `${owner} must provide stackingKey and stacking together`);
      }
      if (mechanic.targetValueRef)
        addValueEdges(mechanic.targetValueRef, mechanic.value, `${owner} modifier value`);
      for (const ref of expressionReferences(mechanic.condition))
        requireValue(ref, `${owner} modifier condition`);
    }
  }

  for (const [id, definition] of Object.entries(definitions)) {
    for (const ref of definition.conformsTo ?? []) requireDefinition(ref, id, "protocol");
    for (const ref of [...(definition.requiresRefs ?? []), ...(definition.onAttach ?? [])])
      requireDefinition(ref, id);
    if (definition.targetProtocol) requireDefinition(definition.targetProtocol, id, "protocol");
    if (definition.kind === "extension") requireDefinition(definition.extendsRef, id);
    checkContract(id, definition);
    if (definition.onUse && definition.kind !== "protocol")
      error("protocol.onUse", id + " must be a protocol");
    const cap = definition.capability ?? definition.onUse;
    const capScope = definition.kind === "protocol" ? id : undefined;
    for (const ref of expressionReferences(cap?.availability)) requireValue(ref, id);
    checkPropertyRefs(cap?.availability, definition, capScope, id);
    const activation = definition.onUse?.activationCost;
    if (definition.capability?.activationCost && !definition.capability.activationRef) {
      for (const mode of activationList(definition.capability.activation))
        if (!activationTerms(definitions, mode).activationCost)
          error("activation.pool", id + " needs a priced activation");
    }
    if (activation) {
      const pool = requireDefinition(activation.resourceRef, id, "resource")?.resource;
      if (pool && definitions[pool.currentValueRef]?.valueType !== "integer")
        error("activation.pool", id + " needs an integer activation resource");
    }
    const policy = definition.onUse?.continuation;
    if (policy && !activationTerms(definitions, id).activationCost)
      error("activation.pool", id + " needs a priced activation for continuation");
    for (const expr of [activation?.amount, definition.capability?.activationCost, policy?.condition]) {
      if (!expr) continue;
      for (const ref of expressionReferences(expr)) requireValue(ref, id);
      checkPropertyRefs(expr, definition, capScope, id);
      if (expr !== policy?.condition && expr.kind === "literal" &&
          (!Number.isSafeInteger(expr.value) || expr.value < 0))
        error("activation.amount", id + " requires a nonnegative integer activation cost");
    }
    for (const ref of policy?.interruptedBy ?? []) requireDefinition(ref, id, "event");
    for (const ref of [policy?.effectRef, cap?.sustainRef]) {
      if (ref && requireDefinition(ref, id, "effect")?.duration)
        error("activation.duration", ref + " must be an indefinite effect");
    }
    for (const map of [cap?.gains, cap?.costs, ...(definition.contributions ?? []).map((c) => c.costs)]) {
      for (const [ref, expr] of Object.entries(map ?? {})) {
        if (!currentValues.has(ref.replace(/^rolemodel\.context\.owner\./, "")))
          error("capability.pool", id + " must spend or gain a resource quantity: " + ref);
        for (const value of expressionReferences(expr)) requireValue(value, id);
        if (map === cap?.gains || map === cap?.costs) checkPropertyRefs(expr, definition, capScope, id);
      }
    }
    for (const ref of expressionReferences(definition.requirements)) requireValue(ref, `${id} requirements`);
    for (const mechanic of definition.mechanics ?? []) inspectMechanic(mechanic, id);
    for (const milestone of definition.milestones ?? []) {
      for (const ref of milestone.grantRefs ?? []) {
        requireDefinition(ref, `${id} level ${milestone.level} grant`);
        if (!grantGraph.has(id)) grantGraph.set(id, new Set());
        grantGraph.get(id).add(ref);
      }
      for (const ref of milestone.choiceRefs ?? [])
        requireDefinition(ref, `${id} level ${milestone.level} choice`, "choice");
      for (const mechanic of milestone.mechanics ?? []) inspectMechanic(mechanic, id);
    }
  }

  for (const cycle of findCycles(grantGraph)) error("grant.cycle", `grant cycle: ${cycle.join(" -> ")}`);
  for (const cycle of findCycles(valueGraph)) error("expression.cycle", `value cycle: ${cycle.join(" -> ")}`);

  return { errors, warnings };
}
