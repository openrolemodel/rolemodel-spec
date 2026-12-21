import { flattenDefinitions } from "./semantic.mjs";
import { availability } from "./capabilities.mjs";
import { boolean, evaluate, typed } from "./expressions.mjs";
import { roll, planDice, rollable, requestDice, selectedDice, filterAndBind, updatePart } from "./rolls.mjs";
import { resolve } from "./resolver.mjs";
import { proposeOperation } from "./events.mjs";

const prefix = "rolemodel.context.roll.";
const ownerPrefix = "rolemodel.context.owner.";
const sum = (parts) => parts.reduce((total, part) => total + part.total, 0);

// Operation state belongs to one invocation. Previews never draw randomness or write state.
export function startOperation(doc, actor, id, { situational = 0 } = {}) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const cap = actor.capabilities[id];
  const spec = defs[id]?.capability?.roll;
  if (!spec || !cap?.operation?.roll || actor.projected) throw new Error("Unavailable roll");
  const owner = actor.subject === doc.document.id ? undefined : resolve(doc, { context: actor.context });
  const root = owner ?? actor;
  const protocols = Object.keys(actor.conformances[id] ?? {});
  const inherited = protocols.map((p) => defs[p].onUse).filter(Boolean);
  const candidates = [...new Set([...root.active, ...actor.active])].flatMap((source) =>
    (defs[source].contributions ?? [])
      .filter((c) => protocols.includes(c.protocolRef))
      .map((c) => ({ ...c, key: source + "/" + c.id, source })),
  );
  const rule = defs[spec.ruleRef];
  if (!Number.isSafeInteger(situational) || (situational && !rule?.adjustmentInput))
    throw new Error("Invalid situational adjustment");
  const original = cap.operation.roll;
  const dice = [original.value].flat();
  function config(r) {
    return { defs, steps: defs[r?.planRef]?.steps, bindings: r?.bindings, groups: r?.groups };
  }
  function inputs(parts) {
    const values = {};
    for (const binding of rule?.bindings ?? []) {
      const selected = selectedDice(parts, binding.id);
      if (selected.length === 1)
        for (const key of ["result", "naturalResult", "faces", "position", "id"])
          values[prefix + binding.id + "." + key] = selected[0][key];
      values[prefix + binding.id + ".results"] = selected.map((d) => d.result);
    }
    return values;
  }
  const shared = new Set(doc.character.build.instances[actor.subject]?.sharedValues ?? []);
  const propertyRefs = Object.fromEntries(Object.entries(cap.properties).map(([key, p]) => [key, p.ref]));

  function context(parts, outcome, bonus = 0) {
    if (!parts) return {};
    return {
      ...inputs(parts),
      [prefix + "total"]: outcome?.zero ? 0 : sum(parts) + bonus,
      ...(outcome && { [prefix + "outcome"]: outcome.id }),
    };
  }
  function reader(parts, outcome, entries = []) {
    const inputs = context(
      parts,
      outcome,
      entries.reduce((n, c) => n + c.bonus, 0),
    );
    return (key) => {
      if (key.startsWith(prefix) && inputs[key] !== undefined) return inputs[key];
      if (key === "rolemodel.context.characterLevel" || key.startsWith("rolemodel.context.progressionLevel."))
        return root.context[key];
      if (key.startsWith(ownerPrefix)) return root.values[key.slice(ownerPrefix.length)];
      if (key.startsWith("rolemodel.context.property."))
        return cap.properties[key.slice("rolemodel.context.property.".length)]?.value;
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
      defs[doc.document.systemRef].mechanicTypes,
      defs,
      owner,
      propertyRefs,
      [...inherited, ...entries],
      shared,
    );
    if (!payment.available) throw new Error(payment.reasons.join(" · "));
    return { ...cap.operation, ...payment.operation };
  }
  function stage(timing, prior = [], parts, outcome, history = []) {
    const read = reader(parts, outcome, prior);
    const choices = candidates
      .filter((c) => c.timing === timing && (!c.condition || boolean(evaluate(c.condition, read))))
      .map((c) => {
        const costs = Object.fromEntries(
          Object.entries(c.costs ?? {}).map(([k, expr]) => [
            k,
            { kind: "literal", value: typed("number", evaluate(expr, read)) },
          ]),
        );
        const amount = (expr) => (expr ? typed("integer", evaluate(expr, read)) : 0);
        const extra = c.extraDice ? [evaluate(c.extraDice, read)].flat() : [];
        if (extra.length && !rollable(extra)) throw new Error("Invalid extra dice");
        const input = c.dieOperations?.find((o) => o.input);
        const faces = input && selectedDice(parts, input.target)[0]?.faces;
        if (input && !faces) throw new Error("Missing input selection");
        const entry = { ...c, faces, costs, extra, bonus: amount(c.bonus), adjustment: amount(c.adjustment) };
        const prices = Object.entries(costs).map(([k, v]) => {
          const pool = k.startsWith(ownerPrefix)
            ? root.resources[k.slice(ownerPrefix.length)]
            : actor.resources[k];
          return { amount: v.value, name: defs[pool?.ref]?.name ?? k, remaining: pool?.current ?? 0 };
        });
        let affordable = true;
        try {
          compose([...prior, entry]);
        } catch {
          affordable = false;
        }
        return { ...entry, prices, affordable };
      });
    function preview(selected = {}) {
      for (const key of Object.keys(selected))
        if (!choices.some((c) => c.key === key && c.participation !== "automatic"))
          throw new Error("Ineligible contribution");
      const added = choices
        .filter((c) => c.participation === "automatic" || Object.hasOwn(selected, c.key))
        .map((c) => {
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
      const groups = added.map((c) => c.group).filter(Boolean);

      if (new Set(groups).size !== groups.length) throw new Error("Choose only one option per group");
      const required = choices.some(
        (c) =>
          c.participation === "required" &&
          !added.some((a) => a.group === c.group && a.participation === "required"),
      );
      const entries = [...prior, ...added];
      const calculated = entries.reduce((a, c) => a + c.adjustment, original.adjustment);
      const adjustment = calculated + situational;
      const bonus = entries.reduce((a, c) => a + c.bonus, 0);
      const value = [...dice, ...entries.flatMap((c) => c.extra)];
      if (!rollable(value, adjustment)) throw new Error("Roll limit exceeded");
      let firstGroup, mainGroup;
      if (timing === "beforeRoll") {
        mainGroup = planDice(value, adjustment, config(rule)).find((p) => p.size);
        const check = entries.find((c) => c.check)?.check;
        firstGroup = check
          ? planDice(
              { kind: "dice", count: 1, faces: check.faces },
              check.adjustment ? evaluate(check.adjustment, read) : 0,
              config(check),
            ).find((p) => p.size)
          : mainGroup;
      }
      const base = compose(entries);
      base.roll = { value, adjustment };
      const rollContext = context(parts, outcome, bonus);
      base.rollContext = rollContext;
      const failures = entries.filter((e) => e.test && !e.test.passed).map((e) => e.check.failureRef);
      if (owner && (outcome?.emits?.length || failures.length)) base.owner ??= { changes: {} };
      if (base.owner) base.owner.rollContext = rollContext;
      const recipient = base.owner ?? base;
      recipient.events = [...(recipient.events ?? []), ...failures, ...(outcome?.emits ?? [])];
      return {
        entries,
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
          if (timing !== "complete") throw new Error("Finish the operation before proposing state changes");
          return proposeOperation(doc, actor, base, decide);
        },
      };
    }
    function advance(selected = {}, random = Math.random) {
      const { entries, required, adjustment, value } = preview(selected);
      if (required) throw new Error("Choose a required option");
      if (timing === "beforeRoll") {
        const tested = entries.map((entry) => {
          const check = entry.check;
          if (!check) return entry;
          const score = (expr) => (expr ? typed("integer", evaluate(expr, read)) : 0);
          const [part] = roll(
            {
              kind: "dice",
              count: 1,
              faces: check.faces,
              modifier: score(check.modifier),
              label: entry.name,
            },
            random,
            score(check.adjustment),
            config(check),
          );
          const face = part.rolls[0];
          const passed =
            check.naturalExtremes && (face === 1 || face === check.faces)
              ? face === check.faces
              : part.total >= check.target;
          return { ...entry, test: { ...part, passed } };
        });
        return stage("afterRoll", tested, roll(value, random, adjustment, config(rule)));
      }
      let next = structuredClone(parts),
        changes = [...history];
      const offset = () => next.reduce((n, p) => n + (p.dice?.length ?? 0), 0);
      for (const c of entries.slice(prior.length)) {
        for (const op of c.dieOperations ?? []) {
          if (op.operation === "rerollAll") {
            const fresh = roll([...dice, ...prior.flatMap((e) => e.extra)], random, adjustment, config(rule));
            changes.push({ name: c.name, before: sum(next), after: sum(fresh) });
            next = fresh;
            continue;
          }
          const targets = selectedDice(next, op.target);
          if (!targets.length) throw new Error("Missing die selection " + op.target);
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
                : typed("integer", evaluate(op.value, reader(next, undefined, entries)));
              die.result = typed("integer", op.operation === "add" ? before + n : n);
            }
            if (op.clamp) die.result = Math.min(die.faces, Math.max(1, die.result));
            updatePart(next.find((p) => p.dice?.includes(die)));
            changes.push({ name: c.name, before, after: die.result });
          }
          if (op.reselect) filterAndBind(next, rule.bindings, defs);
        }
      }
      for (const c of entries.slice(prior.length)) {
        if (!c.extra.length) continue;
        random.progress?.(next);
        next.push(...roll(c.extra, random, 0, { offset: offset() }));
      }
      if (timing === "afterRoll") {
        const match = rule?.outcomes.find(
          (o) => !o.when || boolean(evaluate(o.when, reader(next, undefined, entries))),
        );
        if (match?.draw) {
          const { target, count = 1, repeatWhile } = match.draw;
          const targets = selectedDice(next, target);
          if (targets.length !== 1) throw new Error("Draw requires a single die");
          const { faces } = targets[0];

          let repeat = true,
            drawn = 0;
          while (repeat) {
            if ((drawn += count) > 1000) throw new Error("Additional dice limit exceeded");
            random.progress?.(next);
            const [part] = roll(
              { kind: "dice", faces, count, label: match.name },
              { request: (q) => requestDice(random, q.faces, q.count, "draw", q.label) },
              0,
              { offset: offset() },
            );
            next.push(part);
            const read = reader(next, match, entries);
            repeat =
              repeatWhile &&
              boolean(
                evaluate(repeatWhile, (key) => (key === prefix + "draw.result" ? part.rolls[0] : read(key))),
              );
          }
        }
        return stage("afterOutcome", entries, next, match, changes);
      }
      if (timing !== "afterOutcome") throw new Error("Already resolved");
      return stage("complete", entries, next, outcome, changes);
    }
    const total = parts && (outcome?.zero ? 0 : sum(parts) + prior.reduce((n, c) => n + c.bonus, 0));
    return { timing, choices, parts, outcome, history, total, preview, advance };
  }
  return stage("beforeRoll");
}
