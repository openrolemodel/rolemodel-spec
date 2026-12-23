// Expressions are portable data. Never evaluate a document as JavaScript.
function check(ok, message) {
  if (!ok) throw new Error(message);
}
function number(n) {
  check(Number.isFinite(n), "Expected a finite number");
  return n;
}
export function boolean(b) {
  check(typeof b === "boolean", "Expected a boolean");
  return b;
}
function list(xs) {
  check(Array.isArray(xs), "Expected a collection");
  return xs;
}
export function evaluate(node, read) {
  return evaluateNode(node, read, (expr) => evaluate(expr, read));
}

// Capture only operands actually read, including the chosen lookup or conditional branch.
export function evaluateFormula(node, read) {
  const args = [];
  const result = evaluateNode(node, read, (expr) => {
    const child = evaluateFormula(expr, read);
    args.push(child);
    return child.result;
  });
  return {
    kind: node.kind,
    ...(node.valueRef && { valueRef: node.valueRef }),
    ...(node.operator && { operator: node.operator }),
    ...(args.length && { args }),
    result,
  };
}

function evaluateNode(node, read, run) {
  check(node, "Missing expression");
  switch (node.kind) {
    case "literal":
      return node.value;
    case "reference":
      return read(node.valueRef);
    case "conditional":
      return run(boolean(run(node.condition)) ? node.whenTrue : node.whenFalse);
    case "lookup": {
      const key = String(run(node.input));
      return run(Object.hasOwn(node.cases, key) ? node.cases[key] : node.default);
    }
    case "operator":
      break;
    default:
      throw new Error("Unknown expression");
  }
  const op = node.operator;
  const args = node.args;
  const unary = ["floor", "ceil", "abs", "count", "sum", "not"];
  const variadic = ["list", "max", "min", "and", "or", "add", "multiply"];
  check(
    variadic.includes(op) ? args.length > 0 : args.length === (unary.includes(op) ? 1 : 2),
    "Invalid argument count for " + op,
  );
  if (op === "and") return args.every((x) => boolean(run(x)));
  if (op === "or") return args.some((x) => boolean(run(x)));
  const values = args.map(run);
  const [a, b] = values;
  switch (op) {
    case "list":
      check(!values.some(Array.isArray), "Expected scalar list elements");
      return values;
    case "addDiceModifier": {
      const modifier = (a?.modifier ?? 0) + number(b);
      check(a?.kind === "dice" && Number.isSafeInteger(modifier), "Expected dice and integer modifier");
      return { ...a, modifier };
    }
    case "not":
      return !boolean(a);
    case "count":
      return list(a).length;
    case "sum":
      return number(list(a).reduce((s, x) => s + number(x), 0));
    case "contains":
      return list(a).includes(b);
    case "equal":
      return a === b;
    case "notEqual":
      return a !== b;
  }
  values.forEach(number);
  switch (op) {
    case "floor":
      return Math.floor(a);
    case "ceil":
      return Math.ceil(a);
    case "abs":
      return Math.abs(a);
    case "max":
      return Math.max(...values);
    case "min":
      return Math.min(...values);
    case "add":
      return number(values.reduce((x, y) => x + y));
    case "subtract":
      return number(a - b);
    case "multiply":
      return number(values.reduce((x, y) => x * y));
    case "divide":
      return number(a / b);
    case "lessThan":
      return a < b;
    case "lessThanOrEqual":
      return a <= b;
    case "greaterThan":
      return a > b;
    case "greaterThanOrEqual":
      return a >= b;
    default:
      throw new Error("Unknown operator " + op);
  }
}

export function typed(type, value) {
  const valid = {
    integer: Number.isSafeInteger(value),
    number: Number.isFinite(value),
    boolean: typeof value === "boolean",
    string: typeof value === "string",
    reference: typeof value === "string",
    enum: typeof value === "string",
    list: Array.isArray(value),
    set: Array.isArray(value) && new Set(value).size === value.length,
    dice: value?.kind === "dice",
    quantity: value?.kind === "quantity",
  };
  check(valid[type], "Expected " + type);
  return value;
}

const phases = ["replace", "add", "multiply", "bounds", "collection"];
const order = (a, b) =>
  phases.indexOf(a.phase) - phases.indexOf(b.phase) ||
  a.priority - b.priority ||
  (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0);

export function applyModifiers(base, contributions, read, trace) {
  const groups = new Map();
  const active = [];
  for (const m of contributions) {
    if (m.condition && !boolean(evaluate(m.condition, read))) continue;
    const formula = evaluateFormula(m.value, read);
    const item = { ...m, formula, amount: formula.result };
    if (!m.stackingKey || m.stacking === "all") active.push(item);
    else {
      const prev = groups.get(m.stackingKey);
      check(!prev || prev.stacking === m.stacking, "Incompatible stacking policies");
      const score = (x) =>
        m.stacking === "one" ? x.priority : number(x.amount) * (m.stacking === "lowest" ? -1 : 1);
      if (!prev || score(item) > score(prev) || (score(item) === score(prev) && item.owner < prev.owner))
        groups.set(m.stackingKey, item);
    }
  }
  let result = base;
  for (const m of active.concat([...groups.values()]).sort(order)) {
    const n = m.amount;
    switch (m.operation) {
      case "set":
        result = n;
        break;
      case "add":
        result = number(result) + number(n);
        break;
      case "multiply":
        result = number(result) * number(n);
        break;
      case "minimum":
        result = Math.max(number(result), number(n));
        break;
      case "maximum":
        result = Math.min(number(result), number(n));
        break;
      case "appendAll":
        if (!list(n).length) continue;
        result = [...list(result), ...list(n)];
        break;
      case "append":
        result = [...list(result), n];
        break;
      case "remove":
        result = list(result).filter((x) => x !== n);
        break;
      case "removeAll": {
        const items = list(n);
        if (!items.length) continue;
        const drop = new Set(items);
        result = list(result).filter((x) => !drop.has(x));
        break;
      }
      default:
        throw new Error("Unknown modifier");
    }
    trace.push({
      source: m.owner,
      operation: m.operation,
      amount: n,
      result,
      ...(m.formula.kind !== "literal" && { formula: m.formula }),
      ...(m.level && { level: m.level, input: m.input }),
    });
  }
  return result;
}
