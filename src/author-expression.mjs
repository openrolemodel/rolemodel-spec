import { suggestion } from "./diagnostics.mjs";
// Only expressions representable by Rolemodel's JSON evaluator are accepted.
const binary = new Map([
  ["||", [1, "or"]],
  ["&&", [2, "and"]],
  ["==", [3, "equal"]],
  ["!=", [3, "notEqual"]],
  ["<", [4, "lessThan"]],
  ["<=", [4, "lessThanOrEqual"]],
  [">", [4, "greaterThan"]],
  [">=", [4, "greaterThanOrEqual"]],
  ["+", [5, "add"]],
  ["-", [5, "subtract"]],
  ["*", [6, "multiply"]],
  ["/", [6, "divide"]],
]);
const unary = new Set(["floor", "ceil", "abs", "sum", "count", "not"]);
const variadic = new Set(["max", "min", "list", "and", "or", "add", "multiply"]);
const operators = new Set([
  ...unary,
  ...variadic,
  "contains",
  "addDiceModifier",
  ...[...binary.values()].map(([, name]) => name),
]);
const literal = (value) => ({ kind: "literal", value });
const operation = (operator, args) => ({ kind: "operator", operator, args });

export function parseExpression(source, resolve) {
  if (typeof source === "boolean" || Number.isFinite(source)) return literal(source);
  if (typeof source !== "string") throw new Error("Expected a formula");
  const token =
    /\s*(\$?[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*|\d+d\d+|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|<=|>=|==|!=|&&|\|\||[-+*/<>()!,:\[\]])/y;
  let pos = 0,
    current,
    nodes = 0;
  const cursor = () => current ? pos-current.length : source.length;
  function peek() {
    token.lastIndex = pos;
    return token.exec(source)?.[1];
  }
  function fail(message, help, offset=cursor(), length=current?.length??1) {
    throw Object.assign(new Error(message),{issue:{code:"formula.syntax",offset:offset+1,length,help}});
  }
  function next() {
    const previous = current;
    token.lastIndex = pos;
    const match = token.exec(source);
    if (match) pos = token.lastIndex;
    else if (source.slice(pos).trim()) {
      const at=pos+source.slice(pos).search(/\S/);
      fail("Unexpected character " + JSON.stringify(source[at]) + ".", source[at]==="=" ? "Use == to compare values." : "Check the operators and quotes in this formula.",at,1);
    }
    current = match?.[1];
    return previous;
  }
  function expect(s) {
    if (current !== s) fail("Expected " + s, "Close the preceding parenthesis or separate arguments with a comma.");
    next();
  }
  function atom() {
    if (++nodes > 256) fail("Formula too complex");
    if (!current || current===")" || current===",") fail("Expected an expression", "Add a value or reference here, or remove the preceding operator.");
    const at=cursor();
    const name = next();
    if (name === "(") {
      const result = parse(1);
      expect(")");
      return result;
    }
    if (name === "-") return operation("subtract", [literal(0), atom()]);
    if (name === "!") return operation("not", [atom()]);
    if (name.startsWith('"') || name === "true" || name === "false") return literal(JSON.parse(name));
    if (/^\d+d\d+$/.test(name)) {
      const [count, faces] = name.split("d").map(Number);
      if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(faces) || faces < 2)
        fail(
          "Invalid dice literal " + name,
          "Use <count>d<faces> with count >= 0 and faces >= 2.",
          at,
          name.length,
        );
      const die = { kind: "dice", count, faces };
      if (current === "[") {
        next();
        if (!current?.startsWith('"'))
          fail("Expected a quoted dice label", 'Write a quoted label such as 1d10["Slashing"].');
        die.label = JSON.parse(next());
        expect("]");
      }
      return literal(die);
    }
    if (/^\d/.test(name)) {
      const value = Number(name);
      if (!Number.isFinite(value)) fail("Invalid number");
      return literal(value);
    }
    if (!/^\$?[A-Za-z]/.test(name)) fail("Unexpected token " + name);
    if (current !== "(") {
      try { return { kind:"reference",valueRef:resolve(name) }; }
      catch(error) { error.issue={...error.issue,offset:at+1,length:name.length}; throw error; }
    }
    if (name.startsWith("$") || (name !== "if" && name !== "lookup" && !operators.has(name)))
      fail(
        "Unknown function " + name,
        suggestion(name, [...operators, "if", "lookup"]) ?? "Use a built-in formula function.",
        at,
        name.length,
      );
    next();
    if (name === "lookup") {
      const input = parse(1);
      const caseEntries = [];
      const seen = new Set();
      let hasDefault = false;
      let fallback;
      while (current === ",") {
        next();
        if (hasDefault)
          fail("Unexpected argument after lookup default", "Put the default value last in lookup(...).");
        if (current?.startsWith('"') && peek() === ":") {
          const keyAt = cursor();
          const rawKey = next();
          next();
          const key = JSON.parse(rawKey);
          if (seen.has(key))
            fail("Duplicate lookup case " + rawKey, "Use each lookup key at most once.", keyAt, rawKey.length);
          seen.add(key);
          caseEntries.push([key, parse(1)]);
        } else {
          fallback = parse(1);
          hasDefault = true;
        }
      }
      expect(")");
      if (!caseEntries.length)
        fail(
          "lookup requires at least one case",
          'Add at least one "key": value pair to lookup(...).',
          at,
          name.length,
        );
      return {
        kind: "lookup",
        input,
        cases: Object.fromEntries(caseEntries),
        ...(hasDefault && { default: fallback }),
      };
    }
    const args = [];
    if (current !== ")") {
      args.push(parse(1));
      while (current === ",") {
        next();
        args.push(parse(1));
      }
    }
    expect(")");
    if (name === "if") {
      if (args.length !== 3) fail("Wrong argument count for if", "Use if(condition, whenTrue, whenFalse).",at,name.length);
      return { kind: "conditional", condition: args[0], whenTrue: args[1], whenFalse: args[2] };
    }
    if (variadic.has(name) ? !args.length : args.length !== (unary.has(name) ? 1 : 2))
      fail("Wrong argument count for " + name, name+" expects "+(variadic.has(name)?"at least one argument":unary.has(name)?"one argument":"two arguments")+". You supplied "+args.length+".",at,name.length);
    return operation(name, args);
  }
  function parse(min) {
    let left = atom();
    while (binary.has(current)) {
      const [precedence, operator] = binary.get(current);
      if (precedence < min) break;
      next();
      left = operation(operator, [left, parse(precedence + 1)]);
    }
    return left;
  }
  next();
  const result = parse(1);
  if (current) fail("Unexpected token " + current);
  return result;
}

const infix = new Map([...binary].map(([symbol, [priority, op]]) => [op, { symbol, priority }]));

// A right child at equal precedence needs parentheses to preserve the exact tree.
export function formatExpression(node, minimum = 0, nameOf = (id) => id) {
  if (node?.kind === "reference") return nameOf(node.valueRef);
  if (node?.kind === "literal") {
    const value = node.value;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value.kind === "dice" &&
      Number.isSafeInteger(value.count) &&
      value.count >= 0 &&
      Number.isSafeInteger(value.faces) &&
      value.faces >= 2 &&
      !Object.hasOwn(value, "modifier") &&
      (value.label === undefined || typeof value.label === "string")
    )
      return value.count + "d" + value.faces + (value.label !== undefined ? "[" + JSON.stringify(value.label) + "]" : "");
    if (typeof value === "boolean" || Number.isFinite(value) || typeof value === "string")
      return JSON.stringify(value);
    return undefined;
  }
  if (node?.kind === "lookup") {
    if (!node.cases || typeof node.cases !== "object" || Array.isArray(node.cases)) return undefined;
    const entries = Object.entries(node.cases);
    if (!entries.length) return undefined;
    const input = formatExpression(node.input, 0, nameOf);
    if (!input) return undefined;
    const cases = entries.map(([key, value]) => {
      const formatted = formatExpression(value, 0, nameOf);
      return formatted ? JSON.stringify(key) + ": " + formatted : undefined;
    });
    if (cases.some((c) => !c)) return undefined;
    if (Object.hasOwn(node, "default")) {
      const fallback = formatExpression(node.default, 0, nameOf);
      if (!fallback) return undefined;
      cases.push(fallback);
    }
    return "lookup(" + [input, ...cases].join(", ") + ")";
  }
  if (node?.kind === "conditional") {
    const args = [node.condition, node.whenTrue, node.whenFalse].map((arg) =>
      formatExpression(arg, 0, nameOf),
    );
    return args.every(Boolean) ? "if(" + args.join(", ") + ")" : undefined;
  }
  if (node?.kind !== "operator" || !Array.isArray(node.args)) return undefined;
  const op = infix.get(node.operator);
  if (op && node.args.length === 2) {
    const left = formatExpression(node.args[0], op.priority, nameOf);
    const right = formatExpression(node.args[1], op.priority + 1, nameOf);
    if (!left || !right) return undefined;
    const text = left + " " + op.symbol + " " + right;
    return op.priority < minimum ? "(" + text + ")" : text;
  }
  const args = node.args.map((arg) => formatExpression(arg, 0, nameOf));
  if (!operators.has(node.operator) || args.some((arg) => !arg)) return undefined;
  return node.operator + "(" + args.join(", ") + ")";
}

// Interpret only values in expression positions. A second '=' escapes the first.
export function readFormula(value, resolve = (name) => name) {
  if (typeof value === "string") {
    if (value.startsWith("==")) return literal(value.slice(1));
    if (value.startsWith("=")) {
      try {return parseExpression(value.slice(1), resolve);}
      catch(error) {error.issue={code:"formula.invalid",...error.issue,formula:value}; throw error;}
    }
    return literal(value);
  }
  return typeof value === "boolean" || Number.isFinite(value) ? literal(value) : value;
}
