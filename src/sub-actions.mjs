import { invocation } from "./activities.mjs";
import { resolve, applyProposal, matches } from "./resolver.mjs";
import { proposeUse } from "./events.mjs";
import { flattenDefinitions } from "./semantic.mjs";

// Only the engine creates an included invocation. Re-project after each step:
// ammo, equipment, optional abilities and event responses can change eligibility.
export function composeActions(doc, actor, parent, specs, decide) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const steps = [];
  const { context } = actor;
  let work = applyProposal(doc, actor, parent);
  for (const spec of specs) {
    const count = spec.chooseCount
      ? decide?.({ operation: "count", maximum: spec.count ?? 100 })
      : (spec.count ?? 1);
    if (!Number.isSafeInteger(count) || count < 1 || count > (spec.count ?? 100))
      throw new Error("Invalid sub-action count");
    for (let index = 0; index < count; index++) {
      if (steps.length >= 100) throw new Error("Sub-action limit exceeded");
      const call = { activationCost: spec.activationCost, outcome: spec.outcome };
      const counter = defs[spec.counterRef]?.resource.currentValueRef;
      if (spec.accounting === "exempt" || (spec.accounting === "collective" && index < count - 1))
        call.skipGain = counter;
      if (spec.ignorePenalty ?? spec.accounting === "exempt") {
        const pool = resolve(work, { context }).resources[counter];
        if (!pool) throw new Error("Missing sub-action counter");
        call.adjustment = pool.current;
      }
      const root = resolve(work, { context, [invocation]: { call } });
      const options = [];
      const candidates = [root, ...Object.values(root.instances)];
      if (!index && spec.ifGranted && !candidates.some((c) => c.capabilities[spec.actionRef])) break;
      for (const candidate of candidates) {
        for (const [id, cap] of Object.entries(candidate.capabilities)) {
          const def = defs[id];
          if (def.capability.subActions || (spec.actionRef && id !== spec.actionRef)) continue;
          for (const activation of cap.availableActivations) {
            const branch = cap.activations[activation];
            if (branch.payment?.partial) continue;
            const active = { ...def, capability: { ...def.capability, activation } };
            if (spec.filter && !matches(active, spec.filter, defs, candidate)) continue;
            const item = work.character.build.instances[candidate.subject];
            const name = item ? defs[item.definitionRef].name + " · " + def.name : def.name;
            const damage = cap.properties?.damage?.value;
            options.push({ id, subject: candidate.subject, activation,
              name: typeof damage === "number" ? name + " · " + damage + " damage" : name });
          }
        }
      }
      if (!options.length) {
        if (!index && spec.optional) break;
        throw new Error("No eligible sub-action");
      }
      const optional = spec.optional && index === 0;
      const selected =
        options.length === 1 && !optional
          ? 0
          : decide?.({ operation: "subAction", options, optional, index, count, ...(spec.prompt && { prompt: spec.prompt }) });
      if (optional && selected === -1) break;
      if (!Number.isSafeInteger(selected) || !options[selected])
        throw new Error("Choose an eligible sub-action");
      const { id, subject, activation, name } = options[selected];
      // Only the chosen capability gets the waiver while resolving contributions.
      const project = (inputs = {}) =>
        resolve(work, { subject, context: { ...context, ...inputs }, [invocation]: { subject, id, call } });
      const child = project();
      const cap = child.capabilities[id];
      const proposal =
        cap.activations[activation].operation.roll || cap.resourceAction
          ? decide?.({
              operation: "invoke",
              doc: work,
              actor: child,
              project,
              id,
              activation,
              activationCost: spec.activationCost,
              name,
              index,
              count,
            })
          : proposeUse(work, child, id, decide, { activation });
      if (!proposal?.changes || proposal.steps) throw new Error("Sub-action requires a completed operation");
      steps.push({ subject, id, activation, proposal });
      work = applyProposal(work, child, proposal);
    }
  }
  return steps.length ? { ...parent, steps } : parent;
}
