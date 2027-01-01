import {
  hasRollContract,
  protocolsOf,
  resolveBindingRef,
  resolveRollConfig,
  valueBindings,
} from "./protocols.mjs";
import { matches, queryDependencies, rankOf, rankSources, toposortQueries } from "./progressions.mjs";
export { matches };
import { ledgerFor, grantViews } from "./grants.mjs";
import { activationTerms, invocation } from "./activities.mjs";
import { availability } from "./capabilities.mjs";
import { rollable } from "./rolls.mjs";
import { attachedTo, resolveRelationships } from "./relationships.mjs";
import { resolveConformances } from "./conformances.mjs";
import { expandProperties, adjustedCurrent, recordResources } from "./resources.mjs";
import { inspectPlan, rankWarning } from "./advancement.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { evaluate, evaluateFormula, boolean, typed, applyModifiers } from "./expressions.mjs";

export function instantiate(template, id) {
  if (template.document.kind !== "template" || !id || id === template.document.id)
    throw new Error("Expected a template and fresh ID");
  const doc = structuredClone(template);
  const children = doc.character.build.instances;
  const ids = new Map([[doc.document.id, id]]);
  Object.keys(children).forEach((key, i) => ids.set(key, id + ".child" + (i + 1)));
  doc.character.build.instances = Object.fromEntries(
    Object.entries(children).map(([key, child]) => {
      for (const [ref, target] of Object.entries(child.links ?? {})) child.links[ref] = ids.get(target);
      return [ids.get(key), child];
    }),
  );
  for (const activity of doc.character.state.activities ?? []) activity.subject = ids.get(activity.subject);
  doc.document = { ...doc.document, id, kind: "instance" };
  delete doc.resolved;
  return doc;
}

// Calculations use live sets. Later operation and event stages read projections.
export function activeInput(id, active, ownerActive) {
  const has = (ids, ref) => ids instanceof Set ? ids.has(ref) : ids?.includes(ref) ?? false;
  if (id.startsWith("rolemodel.context.active."))
    return has(active, id.slice("rolemodel.context.active.".length));
  if (id.startsWith("rolemodel.context.owner.active."))
    return has(ownerActive, id.slice("rolemodel.context.owner.active.".length));
}

function calculations(defs, inputs, context, mechanics, blocked, capacities, subject, activeSet, ownerActiveSet) {
  const selections = {};
  const values = {},
    traces = {},
    visiting = new Set();
  const initial = new Map(
    mechanics.filter((m) => m.kind === "resource" && m.initial).map((m) => [m.currentValueRef, m]),
  );
  const derived = new Map(),
    modifiers = new Map();
  for (const m of mechanics) {
    if (m.kind !== "derive" && m.kind !== "modify") continue;
    const group = m.kind === "derive" ? derived : modifiers;
    const ref = m.valueRef ?? m.targetValueRef;
    if (!group.has(ref)) group.set(ref, []);
    group.get(ref).push(m);
  }
  function read(id) {
    if (blocked.has(id)) throw new Error("Ambiguous replacement for " + id);
    const activity = activeInput(id, activeSet, ownerActiveSet);
    if (activity !== undefined) return activity;
    if (Object.hasOwn(context, id)) return context[id];
    if (Object.hasOwn(values, id)) return values[id];
    if (visiting.has(id)) throw new Error("Calculation cycle at " + id);
    visiting.add(id);
    try {
      const d = defs[id];
      const candidates = derived.get(id) ?? [];
      const explicit = Object.hasOwn(inputs, id);
      if (!explicit && candidates.length > 1) throw new Error("Conflicting derivations for " + id);
      const formula =
        !explicit && candidates.length ? evaluateFormula(candidates[0].expression, read) : undefined;
      let base = explicit
        ? inputs[id]
        : candidates.length
          ? formula.result
          : initial.has(id)
            ? initial.get(id).initial === "maximum"
              ? read(initial.get(id).maximumValueRef)
              : initial.get(id).dice || d.valueType === "set"
                ? []
                : 0
            : d?.default;
      if (d?.selectFromRef) {
        const options = [...new Set(read(d.selectFromRef))];
        if (!options.length || !options.every((x) => typeof x === "string"))
          throw new Error("No valid choices for " + d.name);
        const inputRef = "rolemodel.context.input." + subject + "." + id;
        if (Object.hasOwn(context, inputRef)) {
          base = context[inputRef];
          if (!options.includes(base)) throw new Error("Invalid choice for " + d.name);
        } else if (!options.includes(base)) base = options[0];
        selections[id] = { inputRef, options };
      }
      if (base === undefined) throw new Error("Missing value " + id);
      const pool = initial.get(id);
      if (pool?.maximumValueRef && !pool.dice && d.valueType !== "set" && explicit)
        base = adjustedCurrent(
          base,
          capacities[id],
          read(pool.maximumValueRef),
          pool.capacityPolicy,
          d.valueType === "integer",
        );
      const trace = [
        {
          source: explicit ? "input" : (candidates[0]?.owner ?? id),
          result: base,
          ...(selections[id]
            ? { choiceRef: d.selectFromRef, selected: Object.hasOwn(context, selections[id].inputRef) }
            : formula && { formula }),
          ...(!explicit && !formula && initial.has(id) && { initial: initial.get(id).initial }),
        },
      ];
      const result = applyModifiers(base, modifiers.get(id) ?? [], read, trace);
      if (selections[id]) {
        if (!selections[id].options.includes(result)) throw new Error("Invalid choice for " + d.name);
        if (trace.length > 1) selections[id].options = [result];
      }
      values[id] = typed(d.valueType, result);
      traces[id] = trace;
      return result;
    } finally {
      visiting.delete(id);
    }
  }
  const keys = new Set([...Object.keys(inputs), ...derived.keys(), ...modifiers.keys(), ...initial.keys()]);
  for (const d of Object.values(defs)) if (d.kind === "value" && d.default !== undefined) keys.add(d.id);
  return { values, traces, read, keys, selections };
}

// Resolution is pure. Children have independent inputs, resources and effects.
export function resolve(doc, options = {}) {
  const catalog = flattenDefinitions(doc.rules.definitions);
  const queryPlan = prepareQueries(catalog.definitions);
  const { subject = doc.document.id, ...projection } = options;
  const root = resolveSubject(doc, projection, catalog, undefined, queryPlan);
  root.instances = {};
  for (const [id, child] of Object.entries(doc.character.build.instances)) {
    const actor = resolveSubject(doc, { subject: id, context: options.context, [invocation]: options[invocation] }, catalog, root, queryPlan);
    root.instances[id] = actor;
    for (const problem of actor.diagnostics)
      if (problem.code.startsWith("conformance."))
        root.diagnostics.push({
          ...problem,
          subject: id,
          message: catalog.definitions[child.definitionRef].name + " · " + problem.message,
        });
  }
  resolveRelationships(doc, root, catalog.definitions);
  if (subject === root.subject) return root;
  if (!Object.hasOwn(root.instances, subject)) throw new Error("Unknown instance " + subject);
  return root.instances[subject];
}

function prepareQueries(defs) {
  const queryOrder = toposortQueries(defs).order;
  const allDefIds = Object.keys(defs);
  const activeDepQueries = new Set();
  const queryPools = new Map();
  const baseQueries = Object.fromEntries(queryOrder.map((id) => [id, []]));
  const staticVars = {};
  // Initialize defined-scope queries once and cache static candidate pools so
  // fixed-point iterations and child instances do not rescan every definition.
  for (const queryId of queryOrder) {
    const filter = defs[queryId].query;
    if (!filter) continue;
    const isDynamic =
      filter.scope !== "defined" || [...queryDependencies(filter)].some((dep) => activeDepQueries.has(dep));
    if (isDynamic) activeDepQueries.add(queryId);
    if (filter.scope === "defined") {
      if (!isDynamic) {
        baseQueries[queryId] = staticVars[queryId] = allDefIds
          .filter((id) => matches(defs[id], filter, defs, { queries: baseQueries }))
          .sort();
      } else {
        const pool =
          !filter.anyOf && !filter.not && !filter.allOf
            ? allDefIds.filter((id) => matches(defs[id], filter, defs, { queries: baseQueries, ignoreComposition: true }))
            : allDefIds;
        queryPools.set(queryId, pool);
        baseQueries[queryId] = staticVars[queryId] = pool
          .filter((id) => matches(defs[id], filter, defs, { queries: baseQueries }))
          .sort();
      }
    }
  }
  return { queryOrder, allDefIds, activeDepQueries, queryPools, baseQueries, staticVars };
}

function resolveSubject(doc, { level, subject = doc.document.id, context = {}, [invocation]: request }, catalog, owner, queryPlan) {
  const { definitions: defs, effectiveSources } = catalog;
  const { build, baseValues, state } = doc.character;

  const child = subject === doc.document.id ? null : build.instances[subject];
  if (child === undefined) throw new Error("Unknown instance " + subject);
  const plan = (!child && build.advancement) || { steps: [], attainedLevel: 0, selections: [] };
  level ??= plan.attainedLevel;
  if (!Number.isInteger(level) || level < 0 || level > (plan.steps.at(-1)?.level ?? 0))
    throw new RangeError("Outside plan");
  const inputs = child ? { ...child.values, ...child.state } : { ...baseValues, ...state.values };
  const sharedValues = new Set(child?.sharedValues ?? []);
  for (const id of sharedValues) inputs[id] = state.values[id];
  const capacities = { ...(child ?? state).capacities };
  for (const id of sharedValues) capacities[id] = state.capacities?.[id];
  const variables = {
    "rolemodel.context.characterLevel": level,
    "rolemodel.context.attached": attachedTo(child, doc.document.id, defs),
  };
  for (const d of Object.values(defs)) {
    if (d.grantPolicy) {
      const prefix = "rolemodel.context.ledger." + d.id + ".";
      for (const key of ["currentUnits", "lastUnits", "totalUnits", "currentCost"])
        variables[prefix + key] = state.ledgers?.[d.id]?.[key] ?? 0;
      variables[prefix + "remaining"] = state.values[d.resource.currentValueRef] ?? 0;
    }
    if (d.relationship)
      variables["rolemodel.context.linked." + d.id] = child?.links?.[d.id] === doc.document.id;
    if (d.kind === "query") variables[d.id] = [];
  }
  for (const [key, value] of Object.entries(context)) {
    if (key.startsWith("rolemodel.context.input.")) variables[key] = value;
  }
  const gaps = [];
  let previousLevel = 0;
  const progressionLevels = {},
    selectionStatuses = {};
  const seeds = new Set(
    child
      ? [child.definitionRef, ...(child.typeRefs ?? [])]
      : [doc.document.systemRef, ...(build.typeRefs ?? []), ...build.origins.map((x) => x.definitionRef)],
  );
  const effects = (child ?? state).effects ?? {};
  for (const id of Object.keys(effects)) seeds.add(id);
  const planned = new Set(),
    reached = new Set();
  const ranked = inspectPlan(plan.steps);
  const perLevel = [];
  const selections = [...plan.selections];
  for (const { step, conflict } of ranked) {
    if (!conflict) selections.push(...(step.selections ?? []));
    const ref = step.progressionRef;
    progressionLevels[ref] ??= 0;
    if (step.level <= level) {
      if (previousLevel + 1 < step.level) gaps.push([previousLevel + 1, step.level - 1]);
      previousLevel = step.level;
      if (!conflict) {
        progressionLevels[ref]++;
        seeds.add(ref);
        Object.assign(variables, step.recordedValues);
        for (const input of defs[ref].track?.inputs ?? []) {
          const value = step.inputs?.[input.id];
          if (value === undefined) continue;
          perLevel.push({
            kind: "modify",
            owner: ref,
            level: step.level,
            input: input.label,
            targetValueRef: input.targetRef ?? value,
            phase: "add",
            operation: "add",
            priority: 10,
            value: { kind: "literal", value: input.targetRef ? value : 1 },
          });
        }
      }
    }
    variables["rolemodel.context.progressionLevel." + ref] = progressionLevels[ref];
  }
  if (previousLevel < level) gaps.push([previousLevel + 1, level]);
  for (const ref of Object.keys(progressionLevels)) {
    const end = ranked.filter(({ step, conflict }) => !conflict && step.progressionRef === ref).length;
    for (const m of defs[ref].milestones ?? []) {
      for (const id of m.choiceRefs ?? []) {
        if (m.level <= end) planned.add(id);
        if (m.level <= progressionLevels[ref]) reached.add(id);
      }
    }
  }
  const overrides = new Map(
    [...(build.overrides ?? []), ...(plan.overrides ?? [])].map((o) => [o.targetRef, o.replacementRef]),
  );
  // Independently enabled replacement definitions compete only for their declared target.
  const replacing = new Map();
  for (const id of seeds) {
    const target = defs[id].replaces;
    if (!target || overrides.has(target)) continue;
    if (!replacing.has(target)) replacing.set(target, []);
    replacing.get(target).push(id);
  }
  const blocked = new Set(),
    conflicts = new Set();
  for (const [target, options] of replacing) {
    if (options.length === 1) overrides.set(target, options[0]);
    else {
      for (const ref of [target, ...options]) {
        conflicts.add(ref);
        for (const m of defs[ref].mechanics ?? []) {
          if (m.kind === "derive" || m.kind === "modify") blocked.add(m.valueRef ?? m.targetValueRef);
        }
      }
    }
  }
  const diagnostics = [];
  const issue = (code, id, message) => diagnostics.push({ code, id, message, severity: "error" });
  const links = Object.values(build.instances).filter((x) => attachedTo(x, subject, defs));
  if (child) {
    for (const id of build.typeRefs ?? []) if (defs[id].kind === "extension") seeds.add(id);
    for (const [key, value] of Object.entries(owner.values))
      variables["rolemodel.context.owner." + key] = value;
  }
  const attached = variables["rolemodel.context.attached"];
  const inherited = attached ? owner.attachedModifiers : [];
  const inheritedGrants = (owner?.childGrants ?? []).filter((row) => row.scope === "owned" || attached);
  let effective = { conformances: {}, properties: {}, providers: new Set() };
  let childGrants = [],
    lastSignature;
  let attachedModifiers = [];
  const ownerActive = owner ? new Set(owner.active) : undefined;
  let active = new Set(),
    mechanics = [];
  let calc = calculations(defs, inputs, variables, [], blocked, capacities, subject, active, ownerActive);
  const seen = new Set();
  const decisions = {};
  const { queryOrder, allDefIds, activeDepQueries, queryPools, baseQueries, staticVars } =
    queryPlan ?? prepareQueries(defs);
  const prevDirect = new Set();
  let queries = { ...baseQueries };
  Object.assign(variables, staticVars);
  let grantedBy;
  let derived = {};
  // Repeat activation against fully modified values. Do not depend on map order.
  for (;;) {
    const ranks = {};
    const next = new Set(),
      contributions = [...perLevel],
      queue = [...seeds, ...effective.providers];
    const requests = [...inheritedGrants],
      sources = [...seeds];
    childGrants = [];
    const direct = new Set();
    grantedBy = {};
    function recordGrant(ref, owner) {
      const id = overrides.get(ref) ?? ref;
      const owners = (grantedBy[id] ??= []);
      if (!owners.includes(owner)) owners.push(owner);
      queue.push(ref);
      return id;
    }
    function grant(ref, owner) {
      direct.add(recordGrant(ref, owner));
    }
    const meetsRequirements = (ref) =>
      (defs[ref].requiresRefs ?? []).every((req) => {
        if (defs[req].kind !== "value") return active.has(req);
        try {
          calc.read(req);
          return true;
        } catch {
          return false;
        }
      });
    diagnostics.length = 0;
    for (const id of Object.keys(decisions)) delete decisions[id];
    for (const id of Object.keys(selectionStatuses)) delete selectionStatuses[id];
    function enabled(expr, id, report = true) {
      if (!expr) return true;
      try {
        return boolean(evaluate(expr, calc.read));
      } catch (e) {
        if (report) issue("condition.unknown", id, e.message);
        return false;
      }
    }
    for (const link of links) {
      for (const ref of [link.definitionRef, ...(link.typeRefs ?? [])]) {
        const d = defs[ref];
        if (!d.onAttach) continue;
        if (d.targetProtocol && !active.has(d.targetProtocol)) {
          issue("attachment.incompatible", ref, "Requires " + d.targetProtocol);
        } else {
          queue.push(...d.onAttach);
          sources.push(...d.onAttach);
        }
      }
    }
    for (const [target, options] of replacing) {
      if (options.length > 1)
        issue("override.conflict", target, "Choose one of " + options.sort().join(", "));
    }
    while (queue.length) {
      const ref = queue.pop();
      const id = overrides.get(ref) ?? ref;
      if (next.has(id) || conflicts.has(id)) continue;
      const d = defs[id];
      if (!d) {
        issue("definition.missing", id, "Missing definition");
        continue;
      }
      if (d.replaces && overrides.has(d.replaces) && overrides.get(d.replaces) !== id) continue;
      if (d.extendsRef && !active.has(d.extendsRef)) continue;
      if (!meetsRequirements(id)) {
        issue("contract.unsatisfied", id, "Required definition inactive");
        continue;
      }
      if (!enabled(d.requirements, id)) continue;
      next.add(id);
      if (d.kind === "protocol") queue.push(...(d.conformsTo ?? []));
      if (d.resource) contributions.push({ kind: "resource", resourceRef: id, ...d.resource });
      const rows = [...(d.mechanics ?? [])];
      let rank = progressionLevels[d.progressionRef ?? id];
      if (d.kind === "progression" && rankSources(d, defs).length) {
        try {
          ranks[id] = rank = rankOf(d, defs, progressionLevels, level, calc.read);
        } catch (error) {
          rank = undefined;
          issue("rank.unresolved", id, error.message);
        }
      }
      for (const milestone of d.milestones ?? []) {
        if (!(milestone.level <= rank)) continue;
        for (const target of milestone.grantRefs ?? []) grant(target, id);
        for (const choiceRef of milestone.choiceRefs ?? []) recordGrant(choiceRef, id);
        rows.push(...(milestone.mechanics ?? []));
      }
      for (const m of rows) {
        if (m.kind === "grant") {
          if (enabled(m.condition, id)) grant(m.definitionRef, id);
        } else if (m.kind === "confer") {
          if (enabled(m.condition, id)) {
            const rows = m.scope && m.scope !== "local" ? childGrants : requests;
            rows.push({ ...m, owner: id });
          }
        } else contributions.push({ ...m, owner: id });
      }
      if (d.choice) {
        const selection = selections.find((x) => x.choiceRef === id);
        const options = selection?.optionRefs ?? [];
        const { minimum, maximum, optionFilter } = d.choice;
        const isExcluded = (o, qId) => {
          const q = defs[qId]?.query;
          if (!q) return false;
          if (q.scope === "defined") return queries[qId]?.includes(o.id) ?? false;
          if (!matches(o, q, defs, { queries })) return false;
          if (prevDirect.has(o.id)) return true;
          return selections.some(
            (s) => s.choiceRef !== id && active.has(s.choiceRef) && s.optionRefs.includes(o.id),
          );
        };
        const filterCtx = {
          queries,
          isExcluded,
          inQuery: (o, qId) => {
            const q = defs[qId]?.query;
            if (q?.scope === "defined") return matches(o, q, defs, filterCtx);
            const res = queries[qId];
            return Array.isArray(res) ? res.includes(o.id) : false;
          },
        };
        const eligibleRefs = Object.values(defs)
          .filter(
            (o) =>
              matches(o, optionFilter, defs, filterCtx) &&
              meetsRequirements(o.id) &&
              enabled(o.requirements, o.id, options.includes(o.id)),
          )
          .map((o) => o.id);
        decisions[id] = { minimum, maximum, eligibleRefs, optionRefs: options };
        if (
          options.length < minimum ||
          options.length > maximum ||
          !options.every((o) => eligibleRefs.includes(o))
        ) {
          issue("selection.invalid", id, "Choose valid options for " + d.name);
          selectionStatuses[id] = "invalid";
        } else {
          selectionStatuses[id] = "active";
          for (const opt of options) recordGrant(opt, id);
        }
      }
    }
    // An attached type/effect contributes its protocols to this particular instance.
    if (child)
      for (const source of sources) {
        if (source === child.definitionRef || !next.has(source) || defs[source].extendsRef) continue;
        for (const protocolRef of defs[source].conformsTo ?? [])
          requests.push({
            targetRef: child.definitionRef,
            protocolRef,
            owner: source,
            propertyRefs: valueBindings(defs[source], defs),
          });
      }
    effective = resolveConformances({
      defs,
      active: next,
      previous: effective.conformances,
      sources,
      requests,
      issue,
      read: calc.read,
      system: defs[doc.document.systemRef],
      eligible(ref) {
        if (!meetsRequirements(ref)) {
          issue("contract.unsatisfied", ref, "Required definition inactive");
          return false;
        }
        return enabled(defs[ref].requirements, ref);
      },
    });
    for (const id of Object.keys(derived)) {
      delete progressionLevels[id];
      delete variables["rolemodel.context.progressionLevel." + id];
    }
    derived = ranks;
    for (const [id, rank] of Object.entries(ranks)) {
      progressionLevels[id] = variables["rolemodel.context.progressionLevel." + id] = rank;
    }
    prevDirect.clear();
    for (const id of next) if (direct.has(id)) prevDirect.add(id);
    const nextQueries = { ...queries };
    for (const queryId of queryOrder) {
      if (!activeDepQueries.has(queryId)) continue;
      const filter = defs[queryId].query;
      const pool = filter?.scope === "defined" ? queryPools.get(queryId) : [...next];
      const entries = filter
        ? pool.filter((id) => matches(defs[id], filter, defs, { queries: nextQueries })).sort()
        : [];
      nextQueries[queryId] = variables[queryId] = entries;
    }
    queries = nextQueries;
    const signature = JSON.stringify([
      [...next].sort(),
      ranks,
      queries,
      effective.conformances,
      effective.properties,
    ]);
    if (signature === lastSignature) break;
    lastSignature = signature;
    if (seen.has(signature) || seen.size > 3 * Object.keys(defs).length + 1)
      throw new Error("Unstable activation cycle");
    seen.add(signature);
    active = next;
    attachedModifiers = contributions.filter((m) => m.kind === "modify" && m.attached);
    mechanics = expandProperties([...contributions, ...inherited], active, defs, sources, effective);
    calc = calculations(defs, inputs, variables, mechanics, blocked, capacities, subject, active, ownerActive);
  }
  for (const { choiceRef: id } of selections) {
    if (!active.has(id))
      selectionStatuses[id] = planned.has(id) && !reached.has(id) ? "future" : "inapplicable";
  }
  for (const status of ranked) {
    if (status.conflict) diagnostics.push(rankWarning(status, defs[status.step.progressionRef].name));
  }
  for (const [start, end] of gaps) {
    const range = start === end ? start : start + "–" + end;
    diagnostics.push({
      severity: "warning",
      code: "advancement.gap",
      message: "Unplanned level " + range + ". Results include only recorded steps.",
    });
  }
  const { read, values, traces, keys } = calc;
  const resources = {},
    capabilities = {},
    protocols = [];
  for (const key of keys) {
    try {
      read(key);
    } catch (e) {
      issue("calculation.unresolved", key, e.message);
    }
  }
  for (const m of mechanics.filter((m) => m.kind === "resource")) {
    try {
      const maximum = m.maximumValueRef ? typed("number", read(m.maximumValueRef)) : null;
      if (maximum < 0) throw new Error("Negative resource maximum");
      const dice = m.dice ? typed("list", read(m.currentValueRef)) : undefined;
      const items =
        !dice && defs[m.currentValueRef].valueType === "set"
          ? typed("set", read(m.currentValueRef))
          : undefined;
      if (items && !items.every((x) => typeof x === "string"))
        throw new Error("Set resources require string elements");
      const current = dice ? dice.length : items ? items.length : typed("number", read(m.currentValueRef));
      resources[m.currentValueRef] = {
        maximum,
        current,
        ...(dice && {
          dice,
          faces: typed("integer", read(m.dice.facesRef)),
          minimum: m.dice.minimumRef ? typed("integer", read(m.dice.minimumRef)) : 1,
        }),
        ...(items && { items }),
        ref: m.resourceRef,
        maximumValueRef: m.maximumValueRef,
        display: m.display ?? "primary",
        owners: grantedBy[m.resourceRef] ?? [],
        ...(m.initial && { initial: m.initial }),
      };
      if ((maximum !== null && current > maximum) || current < 0)
        issue("resource.range", m.currentValueRef, "Resource outside limits");
    } catch (e) {
      issue("resource.unresolved", m.resourceRef, e.message);
    }
  }
  const ids = [...active].sort();
  for (const id of ids) {
    const d = defs[id];
    if (d.kind === "protocol") protocols.push(id);
    if (d.capability) {
      const system = defs[doc.document.systemRef];
      const activeProtocols = Object.keys(effective.conformances[id] ?? {});
      const propertyRefs = effective.properties[id] ?? valueBindings(d, defs);
      const selected = request && (!request.subject || request.subject === subject) &&
        (!request.id || request.id === id) ? request : undefined;
      const capability = (capabilities[id] = availability(
        d.capability,
        read,
        resources,
        defs,
        owner,
        propertyRefs,
        activeProtocols.filter((p) => defs[p].onUse).map((p) => ({ ...defs[p].onUse, protocol: p })),
        sharedValues,
        d,
        activeProtocols,
        system,
        undefined,
        { state, subject, call: selected?.call, amount: selected?.amount },
      ));
      if (propertyRefs) {
        capability.properties = {};
        for (const [key, ref] of Object.entries(propertyRefs)) {
          try {
            capability.properties[key] = { ref, value: read(ref), ...calc.selections[ref] };
          } catch (e) {
            capability.available = null;
            capability.operation = null;
            capability.availableActivations = [];
            for (const branch of Object.values(capability.activations ?? {})) {
              branch.available = null;
              branch.operation = null;
            }
            capability.reasons.push(e.message);
          }
        }
      }
      if (d.grantSourceRef) capability.grantSourceRef = d.grantSourceRef;
      if (d.consumeRef) capability.consumeRef = d.consumeRef;
      if (d.grantOverride?.consumeOnGain) capability.consumeRef = d.grantOverride.resourceRef;
      if (d.capability.resourceAction) capability.resourceAction = d.capability.resourceAction;
      const rollProtocols = [
        ...new Set([
          ...activeProtocols,
          ...(capability.activation && defs[capability.activation]
            ? [capability.activation, ...protocolsOf(defs[capability.activation], defs)]
            : []),
        ]),
      ];
      const rolling = Object.values(capability.activations).filter((b) => b.operation && !b.payment?.partial);
      if (hasRollContract(d, defs, rollProtocols) && rolling.length) {
        const rollSources = {};
        const rollConfig = resolveRollConfig(
          d.capability.roll ?? {},
          defs,
          rollProtocols,
          undefined,
          rollSources,
        );
        const value = rollConfig.property
          ? resolveBindingRef(
              capability.properties,
              d,
              rollConfig.property,
              defs,
              rollSources.property,
              rollProtocols,
            )?.value
          : undefined;
        const adjustment = rollConfig.adjustmentProperty
          ? resolveBindingRef(
              capability.properties,
              d,
              rollConfig.adjustmentProperty,
              defs,
              rollSources.adjustmentProperty,
              rollProtocols,
            )?.value
          : 0;
        if (adjustment === undefined || !rollable(value, adjustment)) {
          for (const branch of rolling) {
            branch.available = null;
            branch.operation = null;
            branch.reasons.push("Unsupported roll");
          }
          capability.availableActivations = capability.availableActivations.filter(
            (id) => capability.activations[id].available,
          );
          if (!capability.availableActivations.length) {
            capability.operation = null;
            capability.available = null;
            capability.reasons.push("Unsupported roll");
          } else {
            capability.activation = capability.availableActivations[0];
            const branch = capability.activations[capability.activation];
            capability.operation = branch.operation;
            capability.payment = branch.payment;
            capability.costs = branch.costs;
          }
        } else {
          const delta = selected?.call?.adjustment ?? 0;
          for (const branch of rolling) branch.operation.roll = { value, adjustment: adjustment + delta };
        }
      }
    }
    if (d.automation.coverage !== "complete")
      diagnostics.push({
        code: "automation." + d.automation.coverage,
        severity: "warning",
        id,
        message: d.automation.unsupported?.join(", ") ?? d.name,
      });
  }

  const responses = ids.flatMap((owner) =>
    (defs[owner].on ?? []).map((response) => ({ ...response, owner })),
  );
  const events = [
    ...new Set([
      ...ids.filter((id) => defs[id].kind === "event"),
      ...responses.map((r) => r.eventRef),
      ...(!child ? (state.activities ?? []).flatMap((a) =>
        a.paused ? [] : activationTerms(defs, a.activation).continuation?.interruptedBy ?? []) : []),
      ...Object.keys(effects).flatMap((id) => defs[id].duration?.eventRef ?? []),
    ]),
  ].sort();
  const ledgers = !child && grantViews(state, resources, defs);
  return {
    ...(ledgers && Object.keys(ledgers).length && { ledgers }),
    events,
    ...(state.activities && { activities: structuredClone(state.activities) }),
    responses,
    effects: { ...effects },
    context: variables,
    conformances: effective.conformances,
    propertyRefs: effective.properties,
    childGrants,
    attachedModifiers: attachedModifiers.flatMap((m) => {
      try {
        if (m.condition && !boolean(evaluate(m.condition, read))) return [];
        return [
          {
            ...m,
            attached: false,
            condition: undefined,
            value: { kind: "literal", value: evaluate(m.value, read) },
          },
        ];
      } catch (e) {
        issue("property.unresolved", m.owner, e.message);
        return [];
      }
    }),
    subject,
    projected: owner?.projected ?? level !== plan.attainedLevel,
    level,
    progressionLevels,
    queries,
    gaps,
    selectionStatuses,
    decisions,
    grantedBy: Object.fromEntries(
      Object.entries(grantedBy)
        .filter(([id]) => active.has(id))
        .map(([id, refs]) => [id, refs.sort()]),
    ),
    active: ids,
    protocols,
    values,
    traces,
    effectiveSources,
    resources,
    capabilities,
    diagnostics,
  };
}

export function applyProposal(doc, result, proposal) {
  if (!proposal) throw new Error("No available proposal");
  if (
    result.projected ||
    (result.subject === doc.document.id &&
      result.level !== (doc.character.build.advancement?.attainedLevel ?? 0))
  ) {
    throw new Error("Cannot spend from a projected level");
  }
  if (proposal.ownerProposal) {
    doc = applyProposal(doc, resolve(doc, { context: result.context }), proposal.ownerProposal);
    result = resolve(doc, { subject: result.subject, context: result.context });
  }
  const copy = { ...doc, character: structuredClone(doc.character) };
  recordResources(copy, result);
  const child = copy.character.build.instances[result.subject];
  if (proposal.relationshipChange) {
    const { subject, target, capabilityRef, relationshipRef, operation } = proposal.relationshipChange;
    if (subject !== result.subject || !child || target !== doc.document.id)
      throw new Error("Wrong relationship subject");
    const fresh = resolve(doc, { subject, context: result.context }).capabilities[capabilityRef]?.operation
      ?.relationshipChange;
    if (!fresh || fresh.relationshipRef !== relationshipRef || fresh.operation !== operation)
      throw new Error("Relationship change no longer available");
    if (operation === "link") (child.links ??= {})[relationshipRef] = target;
    else {
      delete child.links[relationshipRef];
      if (!Object.keys(child.links).length) delete child.links;
    }
  }
  const state = child ?? copy.character.state;
  for (const [key, value] of Object.entries(proposal.changes)) {
    const target =
      child && !child.sharedValues?.includes(key) ? (child.state ??= {}) : copy.character.state.values;
    target[key] = value;
  }
  if (proposal.storedRolls) {
    if (Object.keys(proposal.storedRolls).length) copy.character.state.storedRolls = structuredClone(proposal.storedRolls);
    else delete copy.character.state.storedRolls;
  }
  if (proposal.ledgers) Object.assign(copy.character.state.ledgers ??= {}, structuredClone(proposal.ledgers));
  if (proposal.activities) {
    if (proposal.activities.length) copy.character.state.activities = structuredClone(proposal.activities);
    else delete copy.character.state.activities;
  }
  if (proposal.effects) state.effects = structuredClone(proposal.effects);
  for (const [key, max] of Object.entries(proposal.capacities ?? {})) {
    const holder = child?.sharedValues?.includes(key) ? copy.character.state : state;
    (holder.capacities ??= {})[key] = max;
  }
  if (proposal.correction) {
    const corrected = resolve(copy, { subject: result.subject });
    for (const [ref, view] of Object.entries(corrected.ledgers ?? {}))
      (copy.character.state.ledgers ??= {})[ref] = ledgerFor(view);
    recordResources(copy, corrected);
  }
  // Linking can change the owner's resource limits through onAttach.
  if (proposal.relationshipChange) recordResources(copy, resolve(copy, { context: result.context }));
  delete copy.resolved;
  let next = copy;
  for (const step of proposal.steps ?? [])
    next = applyProposal(next, resolve(next, { subject: step.subject, context: result.context }), step.proposal);
  return next;
}
