import { flattenDefinitions } from "./semantic.mjs";
import { hasRollContract, protocolsOf, resolveBindingRef, resolveRollConfig } from "./protocols.mjs";
import { availability } from "./capabilities.mjs";
import { boolean, evaluate, typed } from "./expressions.mjs";
import { roll, planDice, rollable, requestDice, selectedDice, filterAndBind, updatePart } from "./rolls.mjs";
import { activeInput, resolve } from "./resolver.mjs";
import { proposeOperation } from "./events.mjs";
import { makeReader, prepareFields, bindInputs, settleAction } from "./resource-actions.mjs";

const prefix = "rolemodel.context.roll.";
const ownerPrefix = "rolemodel.context.owner.";
const useOutputPrefix = "rolemodel.context.use.outputs.";
const sum = (parts) => parts.reduce((total, part) => total + part.total, 0);

function usesOutputs(expr) {
  if (!expr || typeof expr !== "object") return false;
  if (expr.kind === "reference") return expr.valueRef.startsWith(useOutputPrefix);
  if (expr.kind === "operator") return expr.args.some(usesOutputs);
  if (expr.kind === "conditional")
    return usesOutputs(expr.condition) || usesOutputs(expr.whenTrue) || usesOutputs(expr.whenFalse);
  if (expr.kind === "lookup")
    return (
      usesOutputs(expr.input) ||
      Object.values(expr.cases).some(usesOutputs) ||
      usesOutputs(expr.default)
    );
  return false;
}

// Operation state belongs to one invocation. Previews never draw randomness or write state.
export function startOperation(doc, actor, id, { situational = 0, activation } = {}) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const system = defs[doc.document.systemRef];
  const cap = actor.capabilities[id];
  if (!cap || actor.projected) throw new Error("Unavailable roll");
  const selectedActivation = activation ?? cap.activation;
  if (activation !== undefined && (!cap.activations || !Object.hasOwn(cap.activations, activation)))
    throw new Error("Invalid activation " + activation + " for " + id);
  const branch = selectedActivation && cap.activations?.[selectedActivation]
    ? cap.activations[selectedActivation]
    : cap;
  const baseOp = branch.operation;
  const protocols = [
    ...new Set([
      ...Object.keys(actor.conformances[id] ?? {}),
      ...(selectedActivation && defs[selectedActivation]
        ? [selectedActivation, ...protocolsOf(defs[selectedActivation], defs)]
        : []),
    ]),
  ];
  const spec = defs[id]?.capability?.roll ?? {};
  if (!hasRollContract(defs[id], defs, protocols) || !baseOp?.roll)
    throw new Error("Unavailable roll");
  const owner = actor.subject === doc.document.id ? undefined : resolve(doc, { context: actor.context });
  const root = owner ?? actor;
  const inherited = protocols.filter((p) => defs[p].onUse).map((p) => ({ ...defs[p].onUse, protocol: p }));
  const candidates = [...new Set([...root.active, ...actor.active])].flatMap((source) =>
    (defs[source].contributions ?? [])
      .filter(
        (c) =>
          c.value === undefined &&
          (c.actionRef === id || (c.protocolRef && protocols.includes(c.protocolRef))),
      )
      .map((c) => ({
        ...c,
        name: c.name ?? defs[source].name,
        description: c.description ?? (c.useRef === source ? defs[source].presentation?.summary : undefined),
        key: source + "/" + c.id,
        source,
      })),
  );
  const ruleSources = {};
  const rule = resolveRollConfig(spec, defs, protocols, undefined, ruleSources);
  const contribScope = (c) => c.protocolRef ?? (defs[c.source]?.kind === "protocol" ? c.source : undefined);
  if (!Number.isSafeInteger(situational) || (situational && !rule?.adjustmentInput))
    throw new Error("Invalid situational adjustment");
  if (baseOp.call?.outcome) {
    const outcome = rule.outcomes?.find((o) => o.id === baseOp.call.outcome);
    if (!outcome) throw new Error("Unknown included outcome");
    rule.outcomes = [{ ...outcome, when: undefined }];
  }
  // An attack may use a different weapon than the one that supplied the total.
  // Keep only the outcome ID in character state and resolve its events from rules.
  const stored = doc.character.state.storedRolls ?? {};
  const repeaters = candidates.filter((c) => {
    if (!c.repeatRoll) return false;
    const read = reader(undefined, undefined, [], undefined, contribScope(c));
    return !c.condition || boolean(evaluate(c.condition, read));
  });
  function replacement(c) {
    const saved = stored[c.key];
    if (!saved || !c.repeatRoll.outcomes.includes(saved.outcome)) return;
    if (baseOp.call?.outcome && baseOp.call.outcome !== saved.outcome) return;
    const outcomes = defs[c.repeatRoll.outcomeProtocolRef]?.roll?.outcomes ?? rule?.outcomes;
    const outcome = outcomes?.find((o) => o.id === saved.outcome);
    if (outcome) return { outcome, total: saved.total };
  }
  const original = baseOp.roll;
  const dice = [original.value].flat();
  const stepReader = (adj, extraProps, baseRead) => (key) => {
    if (key === prefix + "adjustment") return adj;
    if (extraProps && key.startsWith("rolemodel.context.property.")) {
      const prop = key.slice("rolemodel.context.property.".length);
      if (Object.hasOwn(extraProps, prop)) return extraProps[prop];
    }
    return baseRead(key);
  };
  function config(r, { read: stepRead, includeBindings = true } = {}) {
    if (!r) return {};
    const resolved = r.protocolRef
      ? resolveRollConfig(r, defs, [r.protocolRef, ...protocolsOf(defs[r.protocolRef], defs)])
      : r;
    return {
      steps: resolved.steps,
      bindings: includeBindings ? resolved.bindings : undefined,
      groups: resolved.groups,
      ...(stepRead && { read: stepRead }),
    };
  }
  function inputs(parts, bindings = rule?.bindings) {
    const values = {};
    for (const binding of bindings ?? []) {
      const selected = selectedDice(parts, binding.id);
      if (binding.count === 1 && selected.length === 1)
        for (const key of ["result", "naturalResult", "faces", "position", "id"])
          values[prefix + binding.id + "." + key] = selected[0][key];
      values[prefix + binding.id + ".results"] = selected.map((d) => d.result);
    }
    return values;
  }
  const shared = new Set(doc.character.build.instances[actor.subject]?.sharedValues ?? []);
  const propertyRefs = Object.fromEntries(Object.entries(cap.properties).map(([key, p]) => [key, p.ref]));

  function context(parts, outcome, bonus = 0, bindings = rule?.bindings) {
    if (!parts) return {};
    return {
      ...inputs(parts, bindings),
      [prefix + "total"]: outcome?.zero ? 0 : sum(parts) + bonus,
      ...(outcome && { [prefix + "outcome"]: outcome.id }),
    };
  }
  function resolveOutcome(rollSpec, parts, evalRead, random, offset, bonus = 0) {
    const match = rollSpec?.outcomes?.find(
      (o) => !o.when || boolean(evaluate(o.when, evalRead(parts, undefined, bonus))),
    );
    if (match?.draw) {
      const { target, count = 1, repeatWhile } = match.draw;
      const targets = selectedDice(parts, target);
      if (targets.length !== 1) throw new Error("Draw requires a single die");
      const { faces } = targets[0];

      let repeat = true,
        drawn = 0;
      while (repeat) {
        if ((drawn += count) > 1000) throw new Error("Additional dice limit exceeded");
        random.progress?.(parts);
        const [part] = roll(
          { kind: "dice", faces, count, label: match.name },
          { request: (q) => requestDice(random, q.faces, q.count, "draw", q.label) },
          0,
          { offset: offset() },
        );
        parts.push(part);
        const drawRead = evalRead(parts, match, bonus);
        repeat =
          repeatWhile &&
          boolean(
            evaluate(repeatWhile, (key) =>
              key === prefix + "draw.result" ? part.rolls[0] : drawRead(key),
            ),
          );
      }
    }
    const emits = match
      ? [...new Set([...(match.emits ?? []), ...(rollSpec?.onOutcome?.[match.id]?.emits ?? [])])]
      : [];
    return { outcome: match, emits };
  }
  function prepareCheck(check, entryName, baseRead) {
    const checkRule = check.protocolRef
      ? resolveRollConfig(check, defs, [check.protocolRef, ...protocolsOf(defs[check.protocolRef], defs)])
      : check;
    const checkProps = Object.fromEntries(
      Object.entries(check.properties ?? {}).map(([k, expr]) => [k, evaluate(expr, baseRead)]),
    );
    const rawDice = evaluate(check.dice, baseRead);
    const mod = check.modifier ? typed("integer", evaluate(check.modifier, baseRead)) : 0;
    const rawList = [rawDice].flat();
    if (!rollable(rawList)) throw new Error("Unsupported check roll");
    const diceList = rawList.map((d) => (d.kind === "dice" ? { ...d, label: d.label ?? entryName } : d));
    let bonus = mod;
    if (mod && diceList.length === 1 && diceList[0].kind === "dice") {
      diceList[0].modifier = (diceList[0].modifier ?? 0) + mod;
      bonus = 0;
    }
    const adj = check.adjustment ? typed("integer", evaluate(check.adjustment, baseRead)) : 0;
    return { diceList, bonus, adj, checkRule, checkProps };
  }
  function reader(parts, outcome, entries = [], useOutputs, propertyScope) {
    const inputs = context(
      parts,
      outcome,
      entries.reduce((n, c) => n + c.bonus, 0),
    );
    return (key) => {
      if (useOutputs && key.startsWith(useOutputPrefix))
        return useOutputs[key.slice(useOutputPrefix.length)];
      if (key.startsWith(prefix) && inputs[key] !== undefined) return inputs[key];
      if (key === "rolemodel.context.characterLevel" || key.startsWith("rolemodel.context.progressionLevel."))
        return root.context[key];
      const activity = activeInput(key, actor.active, owner?.active);
      if (activity !== undefined) return activity;
      if (key.startsWith(ownerPrefix)) return root.values[key.slice(ownerPrefix.length)];
      if (key.startsWith("rolemodel.context.property."))
        return resolveBindingRef(
          cap.properties,
          defs[id],
          key.slice("rolemodel.context.property.".length),
          defs,
          propertyScope,
          protocols,
        )?.value;
      if (Object.hasOwn(actor.context, key)) return actor.context[key];
      if (Object.hasOwn(actor.values, key)) return actor.values[key];
      throw new Error("Unresolved operation input " + key);
    };
  }
  function compose(entries) {
    const payment = availability(
      defs[id].capability,
      reader(),
      actor.resources,
      defs,
      owner,
      propertyRefs,
      [...inherited, ...entries],
      shared,
      defs[id],
      protocols,
      system,
      selectedActivation,
      { replay: true, payment: branch.payment, call: baseOp.call },
    );
    if (!payment.available) throw new Error(payment.reasons.join(" · "));
    const merged = { ...baseOp, ...payment.operation };
    if (merged.owner)
      merged.owner = {
        ...merged.owner,
        changes: { ...merged.owner.changes },
        ...(merged.owner.events && { events: [...merged.owner.events] }),
      };
    return merged;
  }
  function applyUseRef(e, targetBase, seenUseRefs, { simulate = false } = {}) {
    if (!e.useRef) return undefined;
    if (seenUseRefs.has(e.useRef)) throw new Error("Already used " + e.name);
    seenUseRefs.add(e.useRef);
    const useSubject = actor.capabilities[e.useRef] ? actor : root;
    const useCap = useSubject.capabilities[e.useRef];
    const useOp = useCap?.operation;
    if (!useCap?.available || !useOp || useOp.payment?.partial || useOp.subActions) throw new Error(e.name + " unavailable");
    if (useOp.owner || useOp.diceChanges || useOp.relationshipChange || useOp.roll)
      throw new Error("Expected a local numeric cost");
    const isOwner = Boolean(owner && useSubject === root);
    const target = isOwner ? (targetBase.owner ??= { changes: {} }) : targetBase;
    for (const [k, n] of Object.entries(useOp.changes)) {
      const pool = useSubject.resources[k];
      if (!pool || pool.dice) throw new Error("Expected a local numeric cost");
      if (pool.items) {
        const removed = pool.items.filter((x) => !n.includes(x));
        const added = n.filter((x) => !pool.items.includes(x));
        const current = target.changes[k] ?? pool.items;
        if (removed.some((x) => !current.includes(x)))
          throw new Error("Insufficient " + (defs[pool.ref]?.name ?? k));
        const next = current.filter((x) => !removed.includes(x));
        for (const item of added) if (!next.includes(item)) next.push(item);
        if (pool.maximum !== null && next.length > pool.maximum)
          throw new Error("Exceeds maximum " + (defs[pool.ref]?.name ?? k));
        target.changes[k] = next;
        continue;
      }
      const current = target.changes[k] ?? pool.current;
      const next = current + (n - pool.current);
      if (next < 0) throw new Error("Insufficient " + (defs[pool.ref]?.name ?? k));
      target.changes[k] = typed(defs[k].valueType, Math.min(pool.maximum ?? Infinity, next));
    }
    if (useOp.events?.length) target.events = [...(target.events ?? []), ...useOp.events];
    const action = useCap.resourceAction;
    if (!action) return {};
    if (action.stages?.length) throw new Error("Nested stages are not supported");
    if (simulate && e.useInputs.length > 0) {
      for (const row of action.changes) {
        if (row.operation !== "remove") continue;
        const k = defs[row.resourceRef]?.resource?.currentValueRef;
        if (k && target.diceChanges?.[k])
          throw new Error(
            "Cannot combine dice selection with numeric dice cost on " + (defs[k]?.name ?? k),
          );
      }
      return undefined;
    }
    const bound = bindInputs(e.useInputs, e.useValues, useSubject, defs);
    const useChanges = { ...target.changes };
    const useEvents = [];
    const useOutputs = settleAction(
      action,
      bound,
      useSubject,
      defs,
      useChanges,
      makeReader(useSubject, useSubject === actor ? owner : undefined),
      useEvents,
    );
    if (useEvents.length) target.events = [...(target.events ?? []), ...useEvents];
    for (const [k, val] of Object.entries(useChanges)) {
      if (Array.isArray(val) && target.diceChanges?.[k])
        throw new Error(
          "Cannot combine dice selection with numeric dice cost on " + (defs[k]?.name ?? k),
        );
      target.changes[k] = val;
    }
    return useOutputs;
  }
  function stage(stageName, prior = [], parts, outcome, history = []) {
    const read = reader(parts, outcome, prior);
    const choices = candidates
      .filter((c) => {
        if (c.stage !== stageName) return false;
        if (c.repeatRoll) return repeaters.includes(c) && Boolean(replacement(c));
        if (c.useRef === c.source) {
          const useSubject = actor.capabilities[c.useRef] ? actor : root;
          if (!useSubject.capabilities[c.useRef]?.available) return false;
        }
        return !c.condition || boolean(evaluate(c.condition, reader(parts, outcome, prior, undefined, contribScope(c))));
      })
      .map((c) => {
        if (c.repeatRoll) {
          const saved = replacement(c);
          const label = c.name + " · " + saved.outcome.name;
          c = { ...c, repeatLabel: label, name: label + " · " + saved.total };
        }
        const cRead = reader(parts, outcome, prior, undefined, contribScope(c));
        const useSubject = c.useRef ? (actor.capabilities[c.useRef] ? actor : root) : undefined;
        const useCap = c.useRef ? useSubject.capabilities[c.useRef] : undefined;
        const useInputs =
          useCap?.available && useCap?.resourceAction?.inputs?.length
            ? prepareFields(useCap.resourceAction.inputs, useSubject, defs, useSubject === actor ? owner : undefined)
            : [];
        const costs = Object.fromEntries(
          Object.entries(c.costs ?? {}).map(([k, expr]) => {
            const pool = k.startsWith(ownerPrefix)
              ? root.resources[k.slice(ownerPrefix.length)]
              : actor.resources[k];
            if (pool?.items) {
              const raw = evaluate(expr, cRead);
              const list = [...new Set(Array.isArray(raw) ? raw : [raw])];
              if (!list.every((x) => typeof x === "string"))
                throw new Error("Expected string item for " + (defs[pool.ref]?.name ?? k));
              return [k, { kind: "literal", value: list }];
            }
            return [k, { kind: "literal", value: typed("number", evaluate(expr, cRead)) }];
          }),
        );
        const input = c.dieOperations?.find((o) => o.input);
        const faces = input && selectedDice(parts, input.target)[0]?.faces;
        if (input && !faces) throw new Error("Missing input selection");
        const entry = {
          ...c,
          faces,
          costs,
          useInputs,
          ...(c.bonus && { bonusExpr: c.bonus }),
          ...(c.adjustment && { adjustmentExpr: c.adjustment }),
          ...(c.extraDice && { extraDiceExpr: c.extraDice }),
        };
        const prices = Object.entries(costs).map(([k, v]) => {
          const pool = k.startsWith(ownerPrefix)
            ? root.resources[k.slice(ownerPrefix.length)]
            : actor.resources[k];
          return {
            amount: Array.isArray(v.value) ? v.value.join(", ") : v.value,
            name: defs[pool?.ref]?.name ?? k,
            remaining: pool?.current ?? 0,
          };
        });
        let affordable = true;
        let previewOutputs;
        if (
          c.useRef &&
          useInputs.some((f) => f.type === "selection" && (f.dice?.length ?? 0) < (f.minimum ?? 1))
        )
          affordable = false;
        if (affordable) {
          try {
            const testBase = compose([...prior, entry]);
            const seen = new Set();
            for (const p of prior) applyUseRef(p, testBase, seen);
            if (c.useRef) previewOutputs = applyUseRef(entry, testBase, seen, { simulate: true });
          } catch {
            affordable = false;
            previewOutputs = undefined;
          }
        }
        const evalRead = previewOutputs
          ? reader(parts, outcome, prior, previewOutputs, contribScope(c))
          : cRead;
        const defer = (expr) => usesOutputs(expr) && (useInputs.length > 0 || (c.useRef && !previewOutputs));
        const amount = (expr) => (!expr || defer(expr) ? 0 : typed("integer", evaluate(expr, evalRead)));
        const extra = c.extraDice && !defer(c.extraDice) ? [evaluate(c.extraDice, evalRead)].flat() : [];
        if (extra.length && !rollable(extra)) throw new Error("Invalid extra dice");
        return {
          ...entry,
          extra,
          bonus: amount(c.bonus),
          adjustment: amount(c.adjustment),
          prices,
          affordable,
        };
      });
    function preview(selected = {}) {
      for (const key of Object.keys(selected))
        if (!choices.some((c) => c.key === key && c.participation !== "automatic"))
          throw new Error("Ineligible contribution");
      const added = choices
        .filter((c) => c.participation === "automatic" || Object.hasOwn(selected, c.key))
        .map((c) => {
          if (c.useRef && c.useInputs.length) {
            const value = selected[c.key];
            if (!value || typeof value !== "object" || Array.isArray(value))
              throw new Error("Invalid selection");
            return { ...c, useValues: value };
          }
          if (c.faces) {
            const value = selected[c.key];
            if (!Number.isInteger(value) || value < 1 || value > c.faces)
              throw new Error("Choose a valid die face");
            return { ...c, input: value };
          }
          if (c.participation !== "automatic" && selected[c.key] !== true)
            throw new Error("Invalid selection");
          return c;
        });
      const repeat = added.find((c) => c.repeatRoll);
      if (repeat && added.some((c) => c !== repeat && !c.check && c.participation !== "automatic"))
        throw new Error("Choose a stored result or roll modifiers separately");
      const groups = added.map((c) => c.group).filter(Boolean);

      if (new Set(groups).size !== groups.length) throw new Error("Choose only one option per group");
      const required = choices.some(
        (c) =>
          c.participation === "required" &&
          !added.some((a) => a.group === c.group && a.participation === "required"),
      );
      const rawEntries = [...prior, ...added];
      const base = compose(rawEntries);
      const seenUseRefs = new Set();
      const entries = rawEntries.map((e, i) => {
        if (!e.useRef) return e;
        const useOutputs = applyUseRef(e, base, seenUseRefs);
        if (i < prior.length) return e;
        const localRead = reader(parts, outcome, prior, useOutputs, contribScope(e));
        const amount = (expr) => (expr ? typed("integer", evaluate(expr, localRead)) : 0);
        const extra = e.extraDiceExpr ? [evaluate(e.extraDiceExpr, localRead)].flat() : [];
        if (extra.length && !rollable(extra)) throw new Error("Invalid extra dice");
        return {
          ...e,
          useOutputs,
          bonus: amount(e.bonusExpr),
          adjustment: amount(e.adjustmentExpr),
          extra,
        };
      });
      const calculated = entries.reduce((a, c) => a + c.adjustment, original.adjustment);
      const adjustment = calculated + situational;
      const replacing = entries.find((c) => c.repeatRoll);
      const bonus = replacing ? 0 : entries.reduce((a, c) => a + c.bonus, 0);
      const value = [...dice, ...entries.flatMap((c) => c.extra)];
      if (!replacing && !rollable(value, adjustment)) throw new Error("Roll limit exceeded");
      let firstGroup, mainGroup;
      if (stageName === "beforeRoll") {
        if (!replacing) mainGroup = planDice(
          value,
          adjustment,
          config(rule, {
            read: stepReader(adjustment, undefined, reader(parts, outcome, prior, undefined, ruleSources.steps)),
          }),
        ).find((p) => p.size);
        const checkEntry = entries.find((c) => c.check);
        if (checkEntry) {
          const { diceList, adj, checkRule, checkProps } = prepareCheck(
            checkEntry.check,
            checkEntry.name,
            read,
          );
          firstGroup = planDice(
            diceList,
            adj,
            config(checkRule, { read: stepReader(adj, checkProps, read), includeBindings: false }),
          ).find((p) => p.size);
        } else {
          firstGroup = mainGroup;
        }
      }
      base.roll = { value, adjustment };
      const rollContext = context(parts, outcome, bonus);
      // Post-outcome dice can drive event responses even on a zeroed miss.
      for (const entry of entries) {
        if (entry.extraTotal === undefined) continue;
        const key = prefix + "extra." + entry.id;
        rollContext[key] = (rollContext[key] ?? 0) + entry.extraTotal;
      }
      base.rollContext = rollContext;
      const checkEmits = entries.flatMap((e) => e.test?.emits ?? []);
      const outcomeEmits = outcome
        ? [...new Set([...(outcome.emits ?? []), ...(rule?.onOutcome?.[outcome.id]?.emits ?? [])])]
        : [];
      if (owner && (outcomeEmits.length || checkEmits.length)) base.owner ??= { changes: {} };
      if (base.owner) base.owner.rollContext = rollContext;
      if (stageName === "complete" && repeaters.length) {
        const saved = { ...stored };
        for (const c of repeaters) {
          if (!replacing && c.repeatRoll.outcomes.includes(outcome?.id))
            saved[c.key] = { total: rollContext[prefix + "total"], outcome: outcome.id };
          else delete saved[c.key];
        }
        if (owner) base.owner ??= { changes: {}, rollContext };
        (base.owner ?? base).storedRolls = saved;
      }
      const recipient = base.owner ?? base;
      recipient.events = [...(recipient.events ?? []), ...checkEmits, ...outcomeEmits];
      return {
        entries,
        ...(replacing && { replacement: replacing.name }),
        firstGroup,
        mainGroup,
        adjustmentInput: rule?.adjustmentInput,
        baseAdjustment: original.adjustment,
        situational,
        required,
        adjustment,
        bonus,
        value,
        base,
        propose: (decide) => {
          if (stageName !== "complete") throw new Error("Finish the operation before proposing state changes");
          return proposeOperation(doc, actor, base, decide);
        },
      };
    }
    function advance(selected = {}, random = Math.random) {
      const { entries, required, adjustment, value } = preview(selected);
      if (required) throw new Error("Choose a required option");
      const rollRead = (key, binding) =>
        stepReader(
          adjustment,
          undefined,
          reader(
            undefined,
            undefined,
            [],
            undefined,
            binding ? ruleSources.bindings?.[binding.id] : ruleSources.steps,
          ),
        )(key);
      if (stageName === "beforeRoll") {
        const tested = entries.map((entry) => {
          const check = entry.check;
          if (!check) return entry;
          const { diceList, bonus, adj, checkRule, checkProps } = prepareCheck(check, entry.name, read);
          const checkParts = roll(
            diceList,
            random,
            adj,
            config(checkRule, {
              read: stepReader(adj, checkProps, read),
              includeBindings: Boolean(checkRule.outcomes?.length),
            }),
          );
          const checkEvalRead = (cParts, cOutcome, cBonus) => {
            const ctx = context(cParts, cOutcome, cBonus, checkRule.bindings);
            return (key) => {
              if (key.startsWith(prefix) && ctx[key] !== undefined) return ctx[key];
              if (key.startsWith("rolemodel.context.property.")) {
                const prop = key.slice("rolemodel.context.property.".length);
                if (Object.hasOwn(checkProps, prop)) return checkProps[prop];
              }
              return read(key);
            };
          };
          const { outcome: checkOutcome, emits } = resolveOutcome(
            checkRule,
            checkParts,
            checkEvalRead,
            random,
            () => checkParts.reduce((n, p) => n + (p.dice?.length ?? 0), 0),
            bonus,
          );
          return {
            ...entry,
            test: {
              parts: checkParts,
              outcome: checkOutcome,
              emits,
              total: checkOutcome?.zero ? 0 : sum(checkParts) + bonus,
            },
          };
        });
        const repeat = tested.find((c) => c.repeatRoll);
        if (repeat) {
          const saved = replacement(repeat);
          const held = { held: true, label: repeat.repeatLabel, total: saved.total, dice: [], rolls: [] };
          // Checks still run. The saved result already includes every roll bonus
          // and extra die, so skip the draw and both modification stages.
          return stage("complete", tested, [held], saved.outcome);
        }
        return stage(
          "afterRoll",
          tested,
          roll(
            value,
            random,
            adjustment,
            config(rule, {
              read: rollRead,
            }),
          ),
        );
      }
      let next = structuredClone(parts),
        changes = [...history];
      const offset = () => next.reduce((n, p) => n + (p.dice?.length ?? 0), 0);
      for (const c of entries.slice(prior.length)) {
        for (const op of c.dieOperations ?? []) {
          if (op.operation === "rerollAll") {
            const fresh = roll(
              [...dice, ...prior.flatMap((e) => e.extra)],
              random,
              adjustment,
              config(rule, {
                read: rollRead,
              }),
            );
            changes.push({ name: c.name, before: sum(next), after: sum(fresh) });
            next = fresh;
            continue;
          }
          const targets = selectedDice(next, op.target);
          if (!targets.length) {
            const binding = rule?.bindings?.find((b) => b.id === op.target);
            if (!binding || binding.count !== undefined) throw new Error("Missing die selection " + op.target);
            continue;
          }
          for (const die of targets) {
            const before = die.result;
            if (op.operation === "reroll") {
              const rolled = requestDice(random, die.faces, 1, "reroll", c.name)[0];
              if (op.keep === "playerChoice") {
                const choice = random.choose?.({ name: c.name, before, rolled });
                if (!["old", "new"].includes(choice)) throw new Error("Choose a reroll result");
                if (choice === "old") {
                  changes.push({ name: c.name + " (kept original)", before: rolled, after: before });
                  continue;
                }
              }
              die.naturalResult = die.result = rolled;
            } else {
              const n = op.input
                ? c.input
                : typed(
                    "integer",
                    evaluate(op.value, reader(next, undefined, entries, c.useOutputs, contribScope(c))),
                  );
              die.result = typed("integer", op.operation === "add" ? before + n : n);
            }
            if (op.clamp) die.result = Math.min(die.faces, Math.max(1, die.result));
            updatePart(next.find((p) => p.dice?.includes(die)));
            changes.push({ name: c.name, before, after: die.result });
          }
          if (op.reselect) filterAndBind(next, rule.bindings ?? [], rollRead);
        }
      }
      for (let i = prior.length; i < entries.length; i++) {
        const c = entries[i];
        if (!c.extra.length) continue;
        random.progress?.(next);
        const extra = roll(c.extra, random, 0, { offset: offset() });
        if (stageName === "afterOutcome") entries[i] = { ...c, extraTotal: sum(extra) };
        next.push(...extra);
      }
      if (stageName === "afterRoll") {
        const { outcome: match } = resolveOutcome(
          rule,
          next,
          (p, o) => reader(p, o, entries, undefined, ruleSources.outcomes),
          random,
          offset,
        );
        return stage("afterOutcome", entries, next, match, changes);
      }
      if (stageName !== "afterOutcome") throw new Error("Already resolved");
      return stage("complete", entries, next, outcome, changes);
    }
    const bonus = prior.some((c) => c.repeatRoll) ? 0 : prior.reduce((n, c) => n + c.bonus, 0);
    const total = parts && (outcome?.zero ? 0 : sum(parts) + bonus);
    return { stage: stageName, choices, parts, outcome, history, total, preview, advance };
  }
  return stage("beforeRoll");
}
