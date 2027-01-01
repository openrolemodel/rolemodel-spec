import { boolean, evaluate, typed } from "./expressions.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { proposeOperation } from "./events.mjs";
import { activeInput, applyProposal, resolve } from "./resolver.mjs";

const ctx = "rolemodel.context.";
const operation = ctx + "operation.";
const amount = (n) => typed("integer", n);
const clamp = (n, r) => Math.min(r.maximum ?? Infinity, Math.max(0, n));

export function proposeOverride(doc, actor, key, value, reason = "") {
  const pool = actor.resources[key];
  if (actor.projected || !pool) throw new Error("Choose a live resource");
  const { definitions } = flattenDefinitions(doc.rules.definitions);
  if (pool.dice) {
    if (!Array.isArray(value) || value.length > pool.maximum) throw new Error("Too many dice");
    const ids = new Set();
    value = value.map((d) => {
      if (
        !d ||
        d.kind !== "rolledDie" ||
        d.faces !== pool.faces ||
        !Number.isSafeInteger(d.result) ||
        d.result < pool.minimum ||
        d.result > pool.faces ||
        typeof d.id !== "string" ||
        !/^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)+$/.test(d.id) ||
        ids.has(d.id)
      )
        throw new Error("Invalid die");
      ids.add(d.id);
      return { id: d.id, kind: "rolledDie", faces: d.faces, result: d.result };
    });
  } else if (pool.items) {
    if (
      !Array.isArray(value) ||
      !value.every((x) => typeof x === "string") ||
      new Set(value).size !== value.length ||
      value.length > (pool.maximum ?? Infinity)
    )
      throw new Error("Invalid set items");
    value = [...value];
  } else if (typed(definitions[key].valueType, value) !== clamp(value, pool))
    throw new Error("Value outside the allowed range");
  return { changes: { [key]: value }, events: [], log: [], correction: { reason: String(reason) } };
}

function inputValue(f, value, actor, defs) {
  if (f.type === "boolean") return typed("boolean", value);
  if (f.type === "integer") {
    if (amount(value) < (f.minimum ?? -Infinity) || value > (f.maximum ?? Infinity))
      throw new Error("Invalid " + f.name);
    return value;
  }
  if (f.type === "enum" && f.options.includes(value)) return value;
  if (f.type === "components" && Array.isArray(value) && value.length > 0 && value.length <= 100) {
    return value.map((row) => {
      if (
        !f.options.includes(row.type) ||
        amount(row.amount) < (f.minimum ?? 1) ||
        row.amount > (f.maximum ?? Infinity)
      )
        throw new Error("Invalid " + f.name);
      return {
        amount: row.amount,
        type: row.type,
        source: String(row.source ?? ""),
        tags: typed("list", row.tags ?? []).map(String),
      };
    });
  }
  if (f.type === "selection") {
    const pool = actor.resources[defs[f.resourceRef].resource.currentValueRef];
    if (
      Array.isArray(value) &&
      value.length >= (f.minimum ?? 1) &&
      value.length <= (f.maximum ?? Infinity) &&
      new Set(value).size === value.length &&
      value.every((id) => pool?.dice?.some((d) => d.id === id))
    )
      return value;
  }
  throw new Error("Choose " + f.name);
}

export function makeReader(actor, owner) {
  return (id) => {
    const activity = activeInput(id, actor.active, owner?.active);
    if (activity !== undefined) return activity;
    if (Object.hasOwn(actor.values, id)) return actor.values[id];
    if (Object.hasOwn(actor.context, id)) return actor.context[id];
    throw new Error("Missing value " + id);
  };
}

export function prepareFields(inputs, actor, defs, owner) {
  const read = makeReader(actor, owner);
  return (inputs ?? []).map((f) => {
    if (f.facesRef) {
      const faces = amount(read(f.facesRef));
      if (faces < 2 || faces > 1000000) throw new Error("Invalid die size");
      return f.countInput
        ? { ...f, faces, minimum: 1, initial: "" }
        : { ...f, faces, minimum: 1, maximum: faces, initial: "" };
    }
    const maximum = f.maximumRef ? amount(read(f.maximumRef)) : f.maximum;
    const dice =
      f.type === "selection"
        ? actor.resources[defs[f.resourceRef].resource.currentValueRef]?.dice
        : undefined;
    const initial = f.initial
      ? evaluate(f.initial, read)
      : f.type === "boolean"
        ? false
        : f.type === "enum"
          ? f.options[0]
          : f.type === "components"
            ? [{ type: f.options[0], amount: f.minimum ?? 1 }]
            : f.type === "selection"
              ? []
              : (f.minimum ?? 1);
    return { ...f, ...(maximum !== undefined && { maximum }), initial, dice };
  });
}

export function bindInputs(fields, values, actor, defs) {
  const result = {};
  for (const f of fields) {
    if (f.facesRef && f.countInput) {
      const count = result[operation + f.countInput] ?? values?.[f.countInput] ?? 1;
      const raw = values?.[f.id];
      if (Array.isArray(raw)) {
        if (raw.length !== count || raw.some((v) => amount(v) < 1 || v > f.faces))
          throw new Error("Invalid " + f.name);
        result[operation + f.id] = raw.reduce((s, n) => s + n, 0);
        result[operation + f.id + ".results"] = raw;
        result[operation + f.id + ".max"] = Math.max(...raw);
      } else {
        const val = inputValue({ ...f, maximum: count * f.faces }, raw, actor, defs);
        result[operation + f.id] = val;
        result[operation + f.id + ".results"] = [val];
        result[operation + f.id + ".max"] = val;
      }
      continue;
    }
    const value = inputValue(f, values?.[f.id], actor, defs);
    result[operation + f.id] = value;
    if (f.facesRef) {
      result[operation + f.id + ".results"] = [value];
      result[operation + f.id + ".max"] = value;
    }
    if (f.type === "selection") {
      const dice = actor.resources[defs[f.resourceRef].resource.currentValueRef].dice;
      result[operation + f.id + ".results"] = value.map((id) => dice.find((d) => d.id === id).result);
    }
  }
  return result;
}

function makeScopedRead(scope, changes, read) {
  return (key) => {
    if (Object.hasOwn(scope, key)) return scope[key];
    if (key.startsWith(ctx + "before.")) return read(key.slice((ctx + "before.").length));
    if (key.startsWith(ctx + "after.")) {
      const target = key.slice((ctx + "after.").length);
      return changes[target] ?? read(target);
    }
    return read(key);
  };
}

// Both entry points stage writes in one transaction. Inputs remain local.
export function settleAction(action, scope, actor, defs, changes, read = makeReader(actor), emitted) {
  const lookup = makeScopedRead(scope, changes, read);
  for (const change of action.changes) {
    if (change.condition && !boolean(evaluate(change.condition, lookup))) continue;
    const key = defs[change.resourceRef].resource.currentValueRef;
    const pool = actor.resources[key];
    if (!pool) throw new Error("Inactive target " + change.resourceRef);
    const before = changes[key] ?? pool.current;
    if (change.operation === "remove") {
      const ids = scope[operation + change.inputId];
      const dice = changes[key] ?? pool.dice;
      const kept = dice.filter((d) => !ids.includes(d.id));
      if (kept.length + ids.length !== dice.length) throw new Error("Selection already spent");
      changes[key] = kept;
      continue;
    }
    if (change.operation === "set" && change.inputId) {
      const ids = scope[operation + change.inputId];
      const dice = changes[key] ?? pool.dice;
      const target = amount(evaluate(change.value, lookup));
      if (target < pool.minimum || target > pool.faces)
        throw new Error("Die value outside the allowed range");
      const idSet = new Set(ids);
      let matched = 0;
      changes[key] = dice.map((d) => {
        if (!idSet.has(d.id)) return d;
        matched++;
        return { ...d, result: target };
      });
      if (matched !== ids.length) throw new Error("Selection already spent");
      continue;
    }
    if (change.operation === "clear") {
      changes[key] = pool.dice || pool.items ? [] : 0;
      continue;
    }
    if (pool.items) {
      const beforeItems = changes[key] ?? pool.items;
      const raw = evaluate(change.value, lookup);
      if (change.operation === "set") {
        const next = typed("set", raw);
        if (!next.every((x) => typeof x === "string")) throw new Error("Expected string items");
        if (pool.maximum !== null && next.length > pool.maximum)
          throw new Error("Resource maximum exceeded");
        changes[key] = [...next];
      } else if (change.operation === "add") {
        const add = Array.isArray(raw) ? raw : [raw];
        if (!add.every((x) => typeof x === "string")) throw new Error("Expected string items");
        const next = [...beforeItems];
        for (const item of add) if (!next.includes(item)) next.push(item);
        if (pool.maximum !== null && next.length > pool.maximum)
          throw new Error("Resource maximum exceeded");
        changes[key] = next;
      } else if (change.operation === "subtract") {
        const drop = Array.isArray(raw) ? raw : [raw];
        if (!drop.every((x) => typeof x === "string")) throw new Error("Expected string items");
        changes[key] = beforeItems.filter((x) => !drop.includes(x));
      } else {
        throw new Error("Unsupported set resource operation " + change.operation);
      }
      continue;
    }
    if (pool.dice) throw new Error("Use a dice selection");
    const n = change.operation === "restore" ? pool.maximum : evaluate(change.value, lookup);
    if (n === null || !Number.isFinite(n) || n < 0) throw new Error("Invalid resource amount");
    const next =
      change.operation === "add" ? before + n : change.operation === "subtract" ? before - n : n;
    changes[key] = clamp(typed(defs[key].valueType, next), pool);
  }
  if (emitted) {
    for (const row of action.emits ?? []) {
      if (!row.condition || boolean(evaluate(row.condition, lookup))) {
        emitted.push(row.eventRef);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(action.outputs ?? {}).map(([k, expr]) => [k, evaluate(expr, lookup)]),
  );
}

export function resourceForm(doc, actor, id, { activation } = {}) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const cap = actor.capabilities[id],
    spec = cap?.resourceAction;
  const selected = activation === undefined ? cap : cap?.activations[activation];
  if (actor.projected || !spec || !selected?.available || selected.payment?.partial)
    throw new Error("Unavailable resource operation");
  const base = selected.operation;
  const owner = actor.subject === doc.document.id ? undefined : resolve(doc, { context: actor.context });
  const root = owner ?? actor;
  const ownerPrefix = ctx + "owner.";
  const read = makeReader(actor, owner);
  const inputs = prepareFields(spec.inputs, actor, defs, owner);
  const protocols = Object.keys(actor.conformances[id] ?? {});
  const stageIds = new Set((spec.stages ?? []).map((s) => s.id));
  const contributions = actor.active
    .flatMap((source) => {
      const d = defs[source];
      return (d.contributions ?? []).map((c) => ({
        ...c,
        name: c.name ?? d.name,
        description: c.description ?? (c.useRef === source ? d.presentation?.summary : undefined),
        key: source + "/" + c.id,
        source,
      }));
    })
    .filter(
      (c) =>
        c.value !== undefined &&
        stageIds.has(c.stage) &&
        (c.actionRef === id || (c.protocolRef && protocols.includes(c.protocolRef))) &&
        (!c.condition || boolean(evaluate(c.condition, read))) &&
        (c.useRef !== c.source || !!actor.capabilities[c.source]?.available),
    )
    .map((c) => {
      const input = c.input && prepareFields([c.input], actor, defs, owner)[0];
      const use = c.useRef && actor.capabilities[c.useRef];
      const useInputs = use?.available
        ? prepareFields(use.resourceAction?.inputs ?? [], actor, defs, owner)
        : [];
      const costs = Object.fromEntries(
        Object.entries(c.costs ?? {}).map(([k, expr]) => {
          const pool = k.startsWith(ownerPrefix)
            ? root.resources[k.slice(ownerPrefix.length)]
            : actor.resources[k];
          if (pool?.items) {
            const raw = evaluate(expr, read);
            const list = [...new Set(Array.isArray(raw) ? raw : [raw])];
            if (!list.every((x) => typeof x === "string"))
              throw new Error("Expected string item for " + (defs[pool.ref]?.name ?? k));
            return [k, list];
          }
          return [k, typed("number", evaluate(expr, read))];
        }),
      );
      const prices = Object.entries(costs).map(([k, val]) => {
        const pool = k.startsWith(ownerPrefix)
          ? root.resources[k.slice(ownerPrefix.length)]
          : actor.resources[k];
        return {
          amount: Array.isArray(val) ? val.join(", ") : val,
          name: defs[pool?.ref]?.name ?? k,
          remaining: pool?.current ?? 0,
        };
      });
      const affordable = Object.entries(costs).every(([k, val]) => {
        const pool = k.startsWith(ownerPrefix)
          ? root.resources[k.slice(ownerPrefix.length)]
          : actor.resources[k];
        if (pool?.items) return Array.isArray(val) && val.every((x) => pool.items.includes(x));
        if (val < 0) return false;
        return pool && !pool.dice && pool.current >= val;
      });
      return {
        ...c,
        input,
        useInputs,
        costs,
        prices,
        available:
          affordable &&
          (!c.useRef || (use?.available && !use.payment?.partial && !use.operation?.subActions)) &&
          (input?.type !== "selection" || input.dice?.length >= (input.minimum ?? 1)),
      };
    });
  function preview(values = {}, selected = {}, decide) {
    const changes = { ...base.changes },
      ownerChanges = { ...base.owner?.changes },
      events = [...base.events],
      bindings = bindInputs(inputs, values, actor, defs),
      trace = [],
      spent = new Set();
    if (base.diceChanges || base.owner?.diceChanges)
      throw new Error("Use explicit dice selections");
    for (const key of Object.keys(selected))
      if (!contributions.some((c) => c.key === key && c.participation !== "automatic"))
        throw new Error("Unknown contribution");
    const rows = inputs
      .filter((f) => f.type === "components")
      .flatMap((f) => bindings[operation + f.id].map((row) => ({ ...row, original: row.amount })));
    const total = () => rows.reduce((n, row) => amount(n + row.amount), 0);
    const lookup = makeScopedRead(bindings, changes, read);
    bindings[operation + "total"] = spec.total ? amount(evaluate(spec.total, lookup)) : total();
    const chosen = contributions.filter(
      (c) => c.participation === "automatic" || Object.hasOwn(selected, c.key),
    );
    const groups = chosen.map((c) => c.group).filter(Boolean);
    if (new Set(groups).size !== groups.length) throw new Error("Choose only one option per group");
    const requiredMissing = contributions.some(
      (c) =>
        c.participation === "required" &&
        !chosen.some((a) => a.group === c.group && a.participation === "required"),
    );
    if (requiredMissing) throw new Error("Choose a required option");
    for (const stage of spec.stages ?? []) {
      for (const c of chosen.filter((c) => c.stage === stage.id)) {
        if (!c.available) throw new Error(c.name + " unavailable");
        if (c.input) {
          const v = inputValue(c.input, selected[c.key], actor, defs);
          bindings[operation + "selection"] = v;
        } else if (!c.useInputs.length && c.participation !== "automatic" && selected[c.key] !== true)
          throw new Error("Invalid selection");
        for (const [costKey, costVal] of Object.entries(c.costs ?? {})) {
          const external = owner && costKey.startsWith(ownerPrefix);
          const targetKey = costKey.startsWith(ownerPrefix) ? costKey.slice(ownerPrefix.length) : costKey;
          const pool = (external ? root.resources : actor.resources)[targetKey];
          const targetMap = external ? ownerChanges : changes;
          if (!pool) throw new Error("Inactive resource: " + (defs[targetKey]?.name ?? targetKey));
          if (pool.items) {
            const before = targetMap[targetKey] ?? pool.items;
            if (costVal.some((x) => !before.includes(x)))
              throw new Error("Insufficient " + (defs[pool.ref]?.name ?? targetKey));
            targetMap[targetKey] = before.filter((x) => !costVal.includes(x));
            continue;
          }
          if (costVal < 0) throw new Error("Negative cost");
          const before = targetMap[targetKey] ?? pool.current;
          if (before < costVal) throw new Error("Insufficient " + (defs[pool.ref]?.name ?? targetKey));
          if (pool.dice) throw new Error("Use a dice selection");
          targetMap[targetKey] = clamp(typed(defs[targetKey].valueType, before - costVal), pool);
        }
        let outputs = {};
        if (c.useRef) {
          if (spent.has(c.useRef)) throw new Error("Already used " + c.name);
          spent.add(c.useRef);
          const use = actor.capabilities[c.useRef].operation;
          if (use.owner || use.diceChanges || use.relationshipChange || use.roll)
            throw new Error("Expected a local numeric cost");
          for (const [k, n] of Object.entries(use.changes)) {
            const pool = actor.resources[k];
            if (pool.items) {
              const removed = pool.items.filter((x) => !n.includes(x));
              const added = n.filter((x) => !pool.items.includes(x));
              const current = changes[k] ?? pool.items;
              if (removed.some((x) => !current.includes(x)))
                throw new Error("Insufficient " + defs[pool.ref].name);
              const next = current.filter((x) => !removed.includes(x));
              for (const item of added) if (!next.includes(item)) next.push(item);
              if (pool.maximum !== null && next.length > pool.maximum)
                throw new Error("Exceeds maximum " + defs[pool.ref].name);
              changes[k] = next;
              continue;
            }
            const next = (changes[k] ?? pool.current) + n - pool.current;
            if (next < 0) throw new Error("Insufficient " + defs[pool.ref].name);
            changes[k] = clamp(typed(defs[k].valueType, next), pool);
          }
          events.push(...use.events);
          const action = actor.capabilities[c.useRef].resourceAction;
          if (action) {
            if (action.stages?.length) throw new Error("Nested stages are not supported");
            outputs = settleAction(
              action,
              bindInputs(c.useInputs, selected[c.key], actor, defs),
              actor,
              defs,
              changes,
              read,
              events,
            );
          }
        }
        function adjust(n, row) {
          bindings[operation + "value"] = n;
          const local = (k) =>
            k.startsWith(ctx + "use.outputs.")
              ? outputs[k.slice((ctx + "use.outputs.").length)]
              : row && k.startsWith(ctx + "item.")
                ? row[k.slice((ctx + "item.").length)]
                : lookup(k);
          if (c.when && !boolean(evaluate(c.when, local))) return n;
          const after = Math.max(0, amount(evaluate(c.value, local)));
          trace.push({ name: c.name, type: row?.type, before: n, after });
          return after;
        }
        if (stage.scope === "each") {
          for (const row of rows) row.amount = adjust(row.amount, row);
          bindings[operation + "total"] = total();
        } else bindings[operation + "total"] = adjust(bindings[operation + "total"]);
        delete bindings[operation + "selection"];
      }
    }
    const outputs = settleAction(spec, bindings, actor, defs, changes, read, events);
    const proposal = proposeOperation(
      doc,
      actor,
      {
        ...base,
        changes,
        events,
        inputs: bindings,
        ...(Object.keys(ownerChanges).length && { owner: { changes: ownerChanges } }),
      },
      decide,
    );
    const after = resolve(applyProposal(doc, actor, proposal), { subject: actor.subject });
    return { rows, trace, outputs, total: bindings[operation + "total"], proposal, after };
  }
  return { inputs, contributions, preview };
}
