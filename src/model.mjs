import { matches, rankSources } from "./progressions.mjs";
import { allowedKinds, protocolsOf } from "./protocols.mjs";
import { recordResources } from "./resources.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { resolve } from "./resolver.mjs";
import { inspectPlan } from "./advancement.mjs";

const compareSections = (a, b) =>
  (a.presentation?.order ?? 0) - (b.presentation?.order ?? 0) ||
  a.name.localeCompare(b.name) ||
  a.id.localeCompare(b.id);

export function sections(doc, kind) {
  const defs = doc?.rules?.definitions
    ? flattenDefinitions(doc.rules.definitions).definitions
    : (doc ?? {});
  return Object.values(defs)
    .filter((d) => {
      if (d.kind !== "protocol" || d.presentation?.hidden || !d.presentation?.section) return false;
      if (!kind) return true;
      const allowed = allowedKinds(d, defs);
      return !allowed || allowed.has(kind);
    })
    .sort(compareSections);
}

export function sectionOf(def, defs) {
  const map = defs?.rules?.definitions
    ? flattenDefinitions(defs.rules.definitions).definitions
    : (defs ?? {});
  const target = typeof def === "string" ? map[def] : def;
  if (!target) return null;
  const candidateIds = protocolsOf(target, map);
  if (target.kind === "protocol") candidateIds.add(target.id);
  const matching = [...candidateIds]
    .map((id) => map[id])
    .filter((d) => d?.kind === "protocol" && d.presentation?.section && !d.presentation?.hidden)
    .sort(compareSections);
  return matching[0] ?? null;
}

function grantsRelationshipChange(typeDef, defs) {
  const visited = new Set();
  const queue = [typeDef.id, ...protocolsOf(typeDef, defs)];
  while (queue.length) {
    const id = queue.pop();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const d = defs[id];
    if (!d) continue;
    if (d.capability?.relationshipChange) return true;
    for (const m of d.mechanics ?? []) {
      if (m.kind === "grant" && m.definitionRef) queue.push(m.definitionRef);
    }
    for (const milestone of d.milestones ?? []) {
      for (const ref of milestone.grantRefs ?? []) queue.push(ref);
      for (const m of milestone.mechanics ?? []) {
        if (m.kind === "grant" && m.definitionRef) queue.push(m.definitionRef);
      }
    }
  }
  return false;
}

export function describe(doc) {
  const defs = flattenDefinitions(doc.rules.definitions).definitions;
  const system = defs[doc.document.systemRef];
  const creation = system.creation ?? {};
  const ordered = Object.values(defs).sort(
    (a, b) => (a.presentation?.order ?? 0) - (b.presentation?.order ?? 0),
  );
  const ofKind = (kind) => ordered.filter((d) => d.kind === kind && !d.presentation?.hidden).map((d) => d.id);
  const types = ofKind("type");
  const trackedInstances = new Set([
    ...Object.values(defs).flatMap((d) => d.track?.instances ?? []),
    ...Object.values(doc.character?.build?.instances ?? {}).map((i) => i.definitionRef),
  ]);
  const isInstance = (id) => trackedInstances.has(id) || grantsRelationshipChange(defs[id], defs);
  const instances = types.filter(isInstance);
  const roots = types.filter((id) => !isInstance(id));
  const auto = new Set();
  for (const d of ordered) {
    if (d.resource) auto.add(d.resource.currentValueRef);
    for (const m of [...(d.mechanics ?? []), ...(d.milestones ?? []).flatMap((r) => r.mechanics ?? [])]) {
      if (m.kind === "derive") auto.add(m.valueRef);
    }
  }
  const values = ofKind("value").filter(
    (id) => !auto.has(id) || Object.hasOwn(doc.character?.baseValues ?? {}, id),
  );
  const steps = structuredClone(creation.steps ?? []);
  const defaultTrack = ofKind("progression").filter((id) => !rankSources(defs[id], defs).length);
  if (!steps.length) {
    const fields = [];
    if (defaultTrack.length && (!doc.character || doc.character.build.advancement?.steps.length))
      fields.push({ kind: "progression" });
    if (roots.length) fields.push({ kind: "types" });
    if (values.length) fields.push({ kind: "values" });
    fields.push({ kind: "identity" });
    if (instances.length) fields.push({ kind: "instances" });
    steps.push({ title: "Character", heading: system.name, fields });
  }
  const fields = steps.flatMap((s) => s.fields);
  if (!fields.some((f) => f.kind === "identity"))
    steps.push({ title: "Details", fields: [{ kind: "identity" }] });
  for (const field of fields) {
    if (!field.refs && field.optionFilter) {
      field.refs = ordered
        .filter((d) => !d.presentation?.hidden && matches(d, field.optionFilter, defs))
        .map((d) => d.id);
    }
    field.refs ??= { progression: defaultTrack, values, types: roots, instances }[field.kind] ?? [];
  }
  const progression = fields.find((f) => f.kind === "progression");
  if (progression) progression.refs = progression.refs.filter((id) => !rankSources(defs[id], defs).length);
  const tracks = progression?.refs ?? defaultTrack;
  const limit = tracks.reduce(
    (n, id) => (defs[id].milestones ?? []).reduce((n, r) => Math.max(n, r.level), n),
    0,
  );
  return { defs, system, ordered, steps, fields, tracks, limit, progression, creation };
}

export const primary = (doc) => doc.character.build.advancement?.steps[0]?.progressionRef;
// HTTP LAN clients can use getRandomValues even when randomUUID is unavailable.
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 0x40;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
export const newId = () => "hero." + uuid();
export function start(system, id = newId()) {
  const model = describe(system);
  const { fields, creation, tracks, progression } = model;
  const doc = {
    $schema: system.$schema,
    rolemodelVersion: system.rolemodelVersion,
    document: { id, kind: "character", systemRef: system.document.systemRef },
    character: {
      identity: { displayName: "" },
      baseValues: {},
      state: { values: {} },
      build: {
        typeRefs: [...(creation.typeRefs ?? [])],
        instances: {},
        origins: [],
        advancement: { attainedLevel: 0, steps: [], selections: [] },
      },
    },
    ...(system.aliases && { aliases: structuredClone(system.aliases) }),
    rules: structuredClone(system.rules),
  };
  for (const f of fields) {
    if (f.kind === "origin") doc.character.build.origins.push({ slot: f.slot, definitionRef: f.refs[0] });
    if (f.kind === "allocation") for (const ref of f.refs) doc.character.baseValues[ref] = 0;
    if (f.kind === "array") assignArray(doc, f, Object.values(f.arrays)[0], []);
  }
  if (progression && tracks.length) chooseTrack(doc, model, tracks[0]);
  return doc;
}

export function assignArray(doc, field, array, preferred) {
  const order = [...new Set([...preferred.filter((id) => field.refs.includes(id)), ...field.refs])];
  order.forEach((id, i) => (doc.character.baseValues[id] = array[i]));
}
const starterPrefix = "instance.starting.";
export function addInstance(doc, definitionRef, { starting = false } = {}) {
  const id = (starting ? starterPrefix : "instance.") + uuid();
  doc.character.build.instances[id] = { definitionRef };
  return id;
}
export function chooseTrack(doc, model, id) {
  const { build, baseValues } = doc.character;
  const plan = build.advancement;
  if (plan.steps.length > 1)
    throw new Error("The starting progression is fixed after planning another level.");
  const prior = model.defs[primary(doc)]?.track;
  for (const key of Object.keys(prior?.startingValues ?? {})) delete baseValues[key];
  // Only generated starters can be removed with links. Older builders added
  // unlinked starters, without a marker; retain their previous cleanup rule.
  const legacy = !Object.keys(build.instances).some((key) => key.startsWith(starterPrefix));
  for (const ref of prior?.instances ?? []) {
    const entry = Object.entries(build.instances).find(([key, item]) =>
      item.definitionRef === ref && (legacy
        ? Object.keys(item).length === 1
        : key.startsWith(starterPrefix) && Object.keys(item).every((k) => k === "definitionRef" || k === "links")),
    );
    if (entry) delete build.instances[entry[0]];
  }
  const track = model.defs[id].track ?? {};
  plan.steps = [{ level: 1, progressionRef: id, progressionLevel: 1 }];
  plan.attainedLevel = 1;
  Object.assign(baseValues, track.startingValues);
  for (const f of model.fields)
    if (f.kind === "array") assignArray(doc, f, Object.values(f.arrays)[0], track.preferred ?? []);
  const added = (track.instances ?? []).map((ref) => addInstance(doc, ref, { starting: true }));
  if (added.length) {
    const { defs } = model;
    const linkPass = (wantAttachment) => {
      for (const instId of added) {
        const actor = resolve(doc).instances[instId];
        if (!actor) continue;
        const capId = Object.entries(actor.capabilities).find(([cid, cap]) => {
          // Never bypass an action's availability, costs, events or other required effects.
          const op = cap.operation;
          if (!cap.available || !op || defs[cid]?.presentation?.placement !== "source" ||
              op.owner || op.diceChanges || op.events?.length || Object.keys(op.changes).length) return false;
          const rc = op.relationshipChange;
          if (rc?.operation !== "link") return false;
          return Boolean(defs[rc.relationshipRef]?.relationship?.attachment) === wantAttachment;
        })?.[0];
        if (!capId) continue;
        const relRef = actor.capabilities[capId].operation.relationshipChange.relationshipRef;
        (build.instances[instId].links ??= {})[relRef] = doc.document.id;
      }
    };
    linkPass(false);
    linkPass(true);
  }
}

export function initializeState(doc) {
  recordResources(doc, resolve(doc));
  delete doc.resolved;
  return doc;
}

export function nextRank(plan, ref, level) {
  return (
    1 +
    inspectPlan(plan.steps).filter(
      ({ step, conflict }) => !conflict && step.level < level && step.progressionRef === ref,
    ).length
  );
}
export function setStep(doc, step, advance = false) {
  const plan = doc.character.build.advancement;
  plan.steps = plan.steps
    .filter((s) => s.level !== step.level)
    .concat(step)
    .sort((a, b) => a.level - b.level);
  if (advance) plan.attainedLevel = step.level;
  delete doc.resolved;
}

export function selectOptions(list, choiceRef, optionRefs) {
  const index = list.findIndex((s) => s.choiceRef === choiceRef);
  if (!optionRefs.length) {
    if (index >= 0) list.splice(index, 1);
  } else if (index >= 0) list[index].optionRefs = optionRefs;
  else list.push({ choiceRef, optionRefs });
}

// Attachments keep their own subject, even when two copies share a definition.
export function inventory(doc, { defs }, result) {
  const rows = [];
  const counts = new Map();
  for (const [id, child] of Object.entries(doc.character.build.instances)) {
    const d = defs[child.definitionRef];
    const index = (counts.get(d.name) ?? 0) + 1;
    counts.set(d.name, index);
    rows.push({ id, d, actor: result.instances[id], index });
  }
  for (const row of rows) {
    const { d, index } = row;
    row.name = d.name + (counts.get(d.name) > 1 ? " " + index : "");
  }
  return rows;
}
