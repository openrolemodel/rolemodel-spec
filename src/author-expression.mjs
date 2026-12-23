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
    /\s*(\$?[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|<=|>=|==|!=|&&|\|\||[-+*/<>()!,])/y;
  let pos = 0,
    current,
    nodes = 0;
  const cursor = () => current ? pos-current.length : source.length;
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
    if (name.startsWith("$") || (name !== "if" && !operators.has(name))) fail("Unknown function " + name, suggestion(name,[...operators,"if"]) ?? "Use a built-in formula function.",at,name.length);
    next();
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
  if (node?.kind === "literal") return JSON.stringify(node.value);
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
