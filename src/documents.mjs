import { parseDocument, stringify } from "yaml";
import rulesSchema from "../schema/rules.schema.json" with { type: "json" };
import { mapDocument } from "./formula-fields.mjs";
import { collectChildren } from "./namespaces.mjs";
import { withSource } from "./diagnostics.mjs";
import { validate } from "./library.mjs";

export function fileFormat(path) {
  return /\.ya?ml$/i.test(path) ? "yaml" : "json";
}

export function parseYaml(source) {
  const doc = parseDocument(source, { stringKeys: true, prettyErrors: false, resolveKnownTags: false });
  const issue = doc.errors[0] ?? doc.warnings[0];
  if (issue) throw issue;
  return doc.toJS({ maxAliasCount: 0 });
}

function declaration(key, body) {
  const [, kind, id] = /^(\w+) (\S+)$/.exec(key) ?? [];
  if (!id) return;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.hasOwn(body, "id") ||
    Object.hasOwn(body, "kind")
  )
    throw new Error("Invalid declaration " + key);
  return { kind, id, ...body };
}

// These two records have disjoint field names in 0.2. Preserve the full
// structure when it is supplied explicitly instead of merging competing forms.
function nest(fields, key) {
  const child = {};
  for (const name of Object.keys(rulesSchema.$defs[key].properties)) {
    if (!Object.hasOwn(fields, name)) continue;
    child[name] = fields[name];
    delete fields[name];
  }
  if (Object.keys(child).length) {
    if (Object.hasOwn(fields, key)) throw new Error("Duplicate " + key);
    fields[key] = child;
  }
}

function compactCapability({ capability, ...fields }) {
  if (!capability) return fields;
  const { resourceAction, ...cap } = capability;
  const result = { ...fields, ...cap, ...resourceAction };
  if (cap.emits?.length || resourceAction?.emits?.length)
    result.emits = [...(cap.emits ?? []), ...(resourceAction?.emits ?? [])];
  const inputs = result.inputs;
  if (
    inputs?.every((input) => /^[A-Za-z][A-Za-z0-9_]*$/.test(input.id)) &&
    new Set(inputs.map((input) => input.id)).size === inputs.length
  )
    result.inputs = Object.fromEntries(inputs.map(({ id, ...input }) => [id, input]));
  return result;
}

function expandCapability(fields) {
  const inputs = fields.inputs;
  if (inputs && typeof inputs === "object" && !Array.isArray(inputs)) {
    fields.inputs = Object.entries(inputs).map(([id, input]) => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.hasOwn(input, "id"))
        throw new Error("Invalid input " + id);
      return { id, ...input };
    });
  }
  let plainEmits;
  if (Array.isArray(fields.emits)) {
    const cond = [];
    const plain = [];
    for (const item of fields.emits) {
      if (typeof item === "string") plain.push(item);
      else cond.push(item);
    }
    if (cond.length) fields.emits = cond;
    else delete fields.emits;
    if (plain.length) plainEmits = plain;
  }
  nest(fields, "resourceAction");
  if (plainEmits) fields.emits = plainEmits;
  nest(fields, "capability");
}

// Only visit definition tables and their declaration bodies, never extension data.
function definitions(table, reading) {
  if (!table || typeof table !== "object" || Array.isArray(table)) return table;
  const entries = new Map();
  for (let [key, body] of Object.entries(table)) {
    if (reading) {
      if (key.startsWith("namespace ")) {
        entries.set(key, definitions(body, true));
        continue;
      }
      const expanded = declaration(key, body);
      if (expanded) {
        key = expanded.id;
        body = collectChildren(expanded);
        if (body.kind === "capability") expandCapability(body);
      } else if (body?.kind) {
        body = collectChildren(body);
      }
    } else if (body.id === key) {
      const { kind, id, ...fields } = body;
      key = kind + " " + id;
      body = kind === "capability" ? compactCapability(fields) : fields;
    }
    if (body && Object.hasOwn(body, "definitions")) {
      const { definitions: children, ...fields } = body;
      const nested = definitions(children, reading);
      body = !reading && Object.keys(nested).length ? { ...fields, ...nested } : { ...fields, definitions: nested };
    }
    if (entries.has(key)) throw new Error("Duplicate definition " + key);
    entries.set(key, body);
  }
  return Object.fromEntries(entries);
}

function checkValues(key, value) {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Expected a finite number");
  return value;
}

export function decodeDocument(doc) {
  return validate(mapDocument(doc, false));
}

export function parseRolemodel(source, format, file) {
  return withSource(source,file,()=>readDocument(source,format));
}

function readDocument(source,format) {
  if (format === "json") {
    const doc = JSON.parse(source, checkValues);
    if (doc?.rules?.definitions) doc.rules.definitions = definitions(doc.rules.definitions, true);
    return decodeDocument(doc);
  }
  if (format !== "yaml") throw new Error("Unknown document format " + format);
  const yaml = parseDocument(source, { stringKeys: true, prettyErrors:false, resolveKnownTags: false });
  const issue = yaml.errors[0] ?? yaml.warnings[0];
  if (issue) throw issue;
  if (yaml.directives.yaml.version !== "1.2") throw new Error("Expected YAML 1.2");
  const doc = yaml.toJS({ maxAliasCount: 0, reviver: checkValues });
  for (const [key, body] of Object.entries(doc ?? {})) {
    const header = declaration(key, body);
    if (!header) continue;
    if (Object.hasOwn(doc, "document")) throw new Error("Duplicate document header");
    doc.document = header;
    delete doc[key];
  }
  if (doc?.rules?.definitions) doc.rules.definitions = definitions(doc.rules.definitions, true);
  return decodeDocument(doc);
}

export function stringifyRolemodel(doc, format, { validate: doValidate = true, mapped = false } = {}) {
  if (doValidate) validate(doc);
  if (!mapped) doc = mapDocument(doc, true);
  const { $schema, rolemodelVersion, document, using, rules, ...fields } = doc;
  const header = {
    $schema,
    rolemodelVersion,
    ...(using !== undefined && { using }),
  };
  if (format === "json")
    return JSON.stringify({ ...header, document, ...fields, rules }, checkValues, 2) + "\n";
  if (format !== "yaml") throw new Error("Unknown document format " + format);
  const { kind, id, ...metadata } = document;
  const data = {
    [kind + " " + id]: metadata,
    ...header,
    ...fields,
    rules: { ...rules, definitions: definitions(rules.definitions, false) },
  };
  return stringify(data, { aliasDuplicateObjects: false, lineWidth: 0 });
}
