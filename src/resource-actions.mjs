import { boolean, evaluate, typed } from "./expressions.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { proposeOperation } from "./events.mjs";
import { applyProposal, resolve } from "./resolver.mjs";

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

export function resourceForm(doc, actor, id) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const cap = actor.capabilities[id],
    spec = cap?.resourceAction;
  if (actor.projected || !spec || !cap.available) throw new Error("Unavailable resource operation");
  const read = (id) => {
    if (Object.hasOwn(actor.values, id)) return actor.values[id];
    if (Object.hasOwn(actor.context, id)) return actor.context[id];
    throw new Error("Missing value " + id);
  };
  function field(f) {
    if (f.facesRef) {
      const faces = amount(read(f.facesRef));
      if (faces < 2 || faces > 1000000) throw new Error("Invalid die size");
      return { ...f, faces, minimum: 1, maximum: faces, initial: "" };
    }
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
    return { ...f, initial, dice };
  }
  const inputs = (spec.inputs ?? []).map(field);
  const contributions = actor.active
    .flatMap((source) => {
      const d = defs[source],
        trigger = d.capability?.trigger;
      const rows = (d.adjustments ?? []).map((c, i) => ({ ...c, key: source + "/" + i }));
      if (typeof trigger === "object" && actor.capabilities[source]?.available)
        rows.push({
          ...trigger,
          name: d.name,
          description: d.presentation?.summary,
          participation: "optional",
          useRef: source,
          key: source + "/trigger",
        });
      return rows;
    })
    .filter((c) => c.actionRef === id && (!c.condition || boolean(evaluate(c.condition, read))))
    .map((c) => {
      const input = c.input && field(c.input);
      const use = c.useRef && actor.capabilities[c.useRef];
      const useInputs = (use?.resourceAction?.inputs ?? []).map(field);
      return {
        ...c,
        input,
        useInputs,
        available:
          (!c.useRef || !!use?.available) &&
          (input?.type !== "selection" || input.dice?.length >= (input.minimum ?? 1)),
      };
    });
  function bind(fields, values) {
    const result = {};
    for (const f of fields) {
      const value = inputValue(f, values?.[f.id], actor, defs);
      result[operation + f.id] = value;
      if (f.type === "selection") {
        const dice = actor.resources[defs[f.resourceRef].resource.currentValueRef].dice;
        result[operation + f.id + ".results"] = value.map((id) => dice.find((d) => d.id === id).result);
      }
    }
    return result;
  }
  function preview(values = {}, selected = {}) {
    const changes = { ...cap.operation.changes },
      events = [...cap.operation.events],
      bindings = bind(inputs, values),
      trace = [],
      spent = new Set();
    if (cap.operation.owner || cap.operation.diceChanges)
      throw new Error("Use local resources and explicit dice selections");
    for (const key of Object.keys(selected))
      if (!contributions.some((c) => c.key === key && c.participation === "optional"))
        throw new Error("Unknown contribution");
    const rows = inputs
      .filter((f) => f.type === "components")
      .flatMap((f) => bindings[operation + f.id].map((row) => ({ ...row, original: row.amount })));
    const total = () => rows.reduce((n, row) => amount(n + row.amount), 0);
    bindings[operation + "total"] = total();
    function scopedRead(scope, key) {
      if (Object.hasOwn(scope, key)) return scope[key];
      if (key.startsWith(ctx + "before.")) return read(key.slice((ctx + "before.").length));
      if (key.startsWith(ctx + "after.")) {
        const target = key.slice((ctx + "after.").length);
        return changes[target] ?? read(target);
      }
      return read(key);
    }
    const lookup = (key) => scopedRead(bindings, key);
    // Both entry points stage writes in one transaction. Inputs remain local.
    function settle(action, scope) {
      const lookup = (key) => scopedRead(scope, key);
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
        if (change.operation === "clear") {
          changes[key] = pool.dice ? [] : 0;
          continue;
        }
        if (pool.dice) throw new Error("Use a dice selection");
        const n = change.operation === "restore" ? pool.maximum : evaluate(change.value, lookup);
        if (n === null || !Number.isFinite(n) || n < 0) throw new Error("Invalid resource amount");
        const next =
          change.operation === "add" ? before + n : change.operation === "subtract" ? before - n : n;
        changes[key] = clamp(typed(defs[key].valueType, next), pool);
      }
      return Object.fromEntries(
        Object.entries(action.outputs ?? {}).map(([k, expr]) => [k, evaluate(expr, lookup)]),
      );
    }
    const chosen = contributions.filter(
      (c) => c.participation === "automatic" || Object.hasOwn(selected, c.key),
    );
    for (const stage of spec.stages ?? []) {
      for (const c of chosen.filter((c) => c.stage === stage.id)) {
        if (!c.available) throw new Error(c.name + " unavailable");
        if (c.input) {
          const v = inputValue(c.input, selected[c.key], actor, defs);
          bindings[operation + "selection"] = v;
        } else if (!c.useInputs.length && c.participation === "optional" && selected[c.key] !== true)
          throw new Error("Invalid selection");
        let outputs = {};
        if (c.useRef) {
          if (spent.has(c.useRef)) throw new Error("Already used " + c.name);
          spent.add(c.useRef);
          const use = actor.capabilities[c.useRef].operation;
          if (use.owner || use.diceChanges || use.relationshipChange || use.roll)
            throw new Error("Expected a local numeric cost");
          for (const [k, n] of Object.entries(use.changes)) {
            const pool = actor.resources[k];
            changes[k] = (changes[k] ?? pool.current) + n - pool.current;
            if (changes[k] !== clamp(changes[k], pool))
              throw new Error("Insufficient " + defs[pool.ref].name);
          }
          events.push(...use.events);
          const action = actor.capabilities[c.useRef].resourceAction;
          if (action) {
            if (action.stages?.length) throw new Error("Nested stages are not supported");
            outputs = settle(action, bind(c.useInputs, selected[c.key]));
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
    const outputs = settle(spec, bindings);
    const proposal = proposeOperation(doc, actor, { changes, events, inputs: bindings });
    const after = resolve(applyProposal(doc, actor, proposal), { subject: actor.subject });
    return { rows, trace, outputs, total: bindings[operation + "total"], proposal, after };
  }
  return { inputs, contributions, preview };
}
