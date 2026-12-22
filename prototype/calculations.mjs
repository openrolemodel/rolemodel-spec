import { diceNames, show as formatValue, rollable } from "./rolls.mjs";
import { esc } from "./views.mjs";

const symbols = {
  add: "+",
  subtract: "−",
  multiply: "×",
  divide: "÷",
  equal: "=",
  notEqual: "≠",
  lessThan: "<",
  lessThanOrEqual: "≤",
  greaterThan: ">",
  greaterThanOrEqual: "≥",
  and: "and",
  or: "or",
  contains: "contains",
};

function formulaText(node, reference, show, nested = false) {
  if (node.kind === "reference") return reference(node);
  if (node.kind === "literal") return show(node.result);
  const args = node.args.map((a) => formulaText(a, reference, show, true));
  if (node.kind === "conditional") return `If ${args[0]} (${show(node.args[0].result)}) → ${args[1]}`;
  if (node.kind === "lookup") return `Lookup ${args[0]} → ${args[1]}`;
  if (node.operator === "list") return args.join(" + ");
  if (node.operator === "addDiceModifier")
    return args[1].startsWith("-") ? args[0] + " − " + args[1].slice(1) : args.join(" + ");
  const symbol = symbols[node.operator];
  if (!symbol) return `${node.operator}(${args.join(", ")})`;
  const expression = args.join(" " + symbol + " ");
  return nested ? "(" + expression + ")" : expression;
}

function change(step, show) {
  const n = show(step.amount);
  switch (step.operation) {
    case "add":
      return step.amount < 0 ? "− " + show(-step.amount) : "+ " + n;
    case "multiply":
      return "× " + n;
    case "minimum":
      return "At least " + n;
    case "maximum":
      return "At most " + n;
    case "set":
      return "Set to " + n;
    case "appendAll":
    case "append":
      return "Append " + n;
    case "remove":
    case "removeAll":
      return "Remove " + n;
  }
}

export function rollInputs(result, ref) {
  const inputs = new Set();
  function visit(node) {
    if (node?.kind === "reference" && result.traces[node.valueRef]) inputs.add(node.valueRef);
    for (const child of node?.args ?? []) visit(child);
  }
  for (const step of result.traces[ref] ?? []) visit(step.formula);
  return inputs;
}

export function calculation(doc, model, result, key, kind = "value", root = result, contributions = []) {
  const dice = diceNames(model.defs, root, result);
  const show = (value) => formatValue(value, dice);
  const { defs } = model;
  const pool = kind === "pool" && result.resources[key];
  const id = pool?.maximumValueRef ?? key;
  const title = defs[pool ? pool.ref : id].name;
  const trace = result.traces[id] ?? [{ source: id, result: pool ? pool.maximum : result.values[id] }];
  const refs = new Map();
  function name(ref) {
    if (ref.startsWith("rolemodel.context.owner."))
      return "Owner · " + name(ref.slice("rolemodel.context.owner.".length));
    if (ref === "rolemodel.context.characterLevel") return "Character level";
    const prefix = "rolemodel.context.progressionLevel.";
    if (ref.startsWith(prefix)) return (defs[ref.slice(prefix.length)]?.name ?? ref) + " level";
    const field = model.fields.find((f) => f.kind === "allocation" && f.refs.includes(ref));
    return [defs[ref]?.name ?? ref, field?.label].filter(Boolean).join(" · ");
  }
  function formula(node) {
    if (!node || node.kind === "literal") return "";
    const names = formulaText(
      node,
      (n) => {
        refs.set(n.valueRef, n.result);
        return name(n.valueRef);
      },
      show,
    );
    const numbers = formulaText(node, (n) => show(n.result), show);
    if (rollable(node.result)) return `<small>${esc(numbers)}</small>`;
    return `<small>${esc(names)}</small>${names !== numbers && node.kind !== "reference" ? `<small>${esc(numbers)} = ${esc(show(node.result))}</small>` : ""}`;
  }
  function source(step) {
    if (step.choiceRef) {
      refs.set(step.choiceRef, result.values[step.choiceRef]);
      return step.selected ? "Selected for this use" : "Default choice";
    }
    if (step.source === "input") {
      if (Object.hasOwn(doc.character.state.values, id)) return "Recorded value";
      const track = defs[doc.character.build.advancement?.steps[0]?.progressionRef];
      if (track?.track?.startingValues?.[id] === step.result) return track.name + " · Starting value";
      return model.fields.find((f) => f.refs?.includes(id))?.label ?? "Character input";
    }
    if (step.initial) return step.initial === "empty" ? "Starts empty" : "Starts at maximum";
    if (!step.formula && !step.operation) return "Default";
    const owner = defs[step.source];
    if (owner?.id === model.system.id && !step.operation) return "Base · " + owner.name;
    const parents = (result.grantedBy[step.source] ?? [])
      .map((k) => defs[k]?.name)
      .filter((n) => n && n !== owner?.name);
    return [parents.join(", "), owner?.name ?? step.source, step.level && "Level " + step.level, step.input]
      .filter(Boolean)
      .join(" · ");
  }
  // The closed summary already shows the combined expression. Expand its
  // operands once, following the branch chosen by a stat lookup.
  if (kind === "roll") {
    const rows = [];
    function line(label, value) {
      rows.push(`<li><span>${esc(label)}</span><b>${esc(value)}</b></li>`);
    }
    function describe(node, label) {
      if (node.operator === "list") {
        for (const arg of node.args ?? []) describe(arg, label);
      } else if (node.operator === "addDiceModifier") {
        describe(node.args[0], label);
        const modifier = node.args[1],
          ref = modifier.valueRef;
        const steps = result.traces[ref];
        const lookup = steps?.[0].formula;
        const selected = lookup?.kind === "lookup" && lookup.args.at(-1).valueRef;
        const title = ref ? name(ref) : "Modifier";
        const signed = (n) => (n > 0 ? "+" + n : show(n));
        if (selected) {
          line(title + " · " + name(selected), signed(steps[0].result));
          for (const step of steps.slice(1)) line(source(step), change(step, show));
        } else if (ref && steps) {
          rows.push(
            `<li><details data-value="${esc(ref)}"><summary>${esc(title)} <b>${esc(signed(modifier.result))}</b></summary></details></li>`,
          );
        } else line(title, signed(modifier.result));
      } else line(label, show(node.result));
    }
    describe(trace[0].formula ?? trace[0], source(trace[0]));
    for (const step of trace.slice(1)) {
      if (["append", "appendAll"].includes(step.operation)) {
        const items = [step.amount].flat();
        if (!items.length) continue;
        const labels = new Set(items.map((d) => dice.get(d)));
        const pool = labels.size === 1 && dice.get(items[0]);
        line(
          [source(step), pool].filter(Boolean).join(" · "),
          "+ " + (pool ? formatValue(items) : show(items)),
        );
      } else line(source(step), change(step, show));
    }
    for (const c of contributions) {
      const terms = [
        c.extra.length && show(c.extra),
        c.bonus && (c.bonus > 0 ? "+" + c.bonus : String(c.bonus)),
      ].filter(Boolean);
      if (terms.length) line(c.name, terms.join(" "));
    }
    return { title, html: `<div class="calculation roll-breakdown"><ul>${rows.join("")}</ul></div>` };
  }
  const rows = trace.map((step, i) => {
    const math = i
      ? show(trace[i - 1].result) + " " + change(step, show) + " → " + show(step.result)
      : show(step.result);
    return `<li><div>${esc(source(step))}${formula(step.formula)}</div><b>${esc(math)}</b></li>`;
  });
  const total = trace.at(-1).result;
  const final = pool?.maximumValueRef ? `${pool.current} current · ${total} maximum` : show(total);
  if (pool?.maximumValueRef && pool.display === "inline")
    rows.push(`<li>Remaining<b>${total} − ${total - pool.current} → ${pool.current}</b></li>`);
  const inputs = [...refs].map(([ref, value]) => {
    const label = `${esc(name(ref))} <b>${esc(show(value))}</b>`;
    return result.traces[ref]
      ? `<details data-value="${esc(ref)}"><summary>${label}</summary></details>`
      : `<p>${label}</p>`;
  });
  return {
    title,
    html: `<div class="calculation">
    <div class="calculation-total">${esc(final)}</div>
    ${pool ? "<h3>Maximum</h3>" : ""}
    <ol>${rows.join("")}</ol>
    ${inputs.length ? "<h3>Inputs</h3>" + inputs.join("") : ""}
    </div>`,
  };
}
