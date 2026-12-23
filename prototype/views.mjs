import { markdown } from "./markdown.mjs";
import { icon, scene } from "./art.mjs";
import { diceNames, show, rollable } from "./rolls.mjs";
import { primary, inventory } from "./model.mjs";
import { inspectPlan } from "../src/advancement.mjs";
import { hasRollContract, resolveBindingRef, resolveRollConfig } from "../src/protocols.mjs";

export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export function rollLabel(labels, n) {
  if (!labels) return "Roll adjustment " + (n > 0 ? "+" : "") + n;
  return n === 0 ? labels.neutral : (n > 0 ? labels.positive : labels.negative) + " " + Math.abs(n);
}
const format = (v) =>
  esc(typeof v === "object" ? JSON.stringify(v) : typeof v === "boolean" ? (v ? "Yes" : "No") : v);
export function dieFace(die) {
  return `<span class="die-face"><small>d${esc(die.faces)}</small><b>${esc(die.result)}</b></span>`;
}

export const button = (action, label, cls = "quiet", key = "", props = "") =>
  `<button type="button" data-do="${action}" data-key="${esc(key)}" class="${cls}" ${props}>${label}</button>`;
export const field = (key, label, value = "", props = "") =>
  `<label>${esc(label)}<input name="${esc(key)}" value="${esc(value)}" ${props}></label>`;
export const area = (key, label, value = "", props = "") =>
  `<label>${esc(label)}<textarea rows="3" name="${esc(key)}" ${props}>${esc(value)}</textarea></label>`;
export const select = (key, label, items, value, props = "") =>
  `<label>${esc(label)}<select name="${esc(key)}" ${props}>${items.map(([key, text]) => `<option value="${esc(key)}" ${String(key) === String(value) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
export const options = (refs, defs) => refs.map((id) => [id, defs[id].name]);
export const features = (ids = [], defs) =>
  ids
    .map(
      (id) =>
        `<div class="feature-description"><strong>${esc(defs[id].name)}</strong>${markdown(defs[id].rulesText)}</div>`,
    )
    .join("");
const facts = (rows) =>
  rows.map(([k, v]) => `<div><small>${esc(k)}</small><b>${format(v)}</b></div>`).join("");
const box = (html) => `<div class="box">${html}</div>`;
const label = (d) => d.presentation?.shortName ?? d.name;
const score = (v) => (typeof v === "number" && v > 0 ? "+" + v : v);
function explainable(d, content, kind = "value", id = d.id, cls = "") {
  const description = content.replace(/<[^>]+>/g, " ").trim();
  return button(
    "explain",
    content,
    "explain " + cls,
    id,
    `aria-description="${description}" data-kind="${kind}" aria-label="Explain ${esc(d.name)}" title="Show calculation"`,
  );
}
export function scores(model, values) {
  const rows = model.ordered
    .filter((d) => d.presentation?.prominent && !d.presentation.hidden && Object.hasOwn(values, d.id))
    .map(
      (d) =>
        `<div>${explainable(d, `<small>${esc(label(d))}</small><b>${format(score(values[d.id]))}</b>`)}</div>`,
    );
  return rows.length ? `<div class="box scores">${rows.join("")}</div>` : "";
}
export const progressionLabel = (model) => model.progression?.label ?? "Progression";
const progressionButton = (model) =>
  model.limit
    ? button(
        "progression",
        "View " +
          (model.progression?.label ? esc(model.progression.label.toLowerCase()) + " " : "") +
          "progression",
        "quiet wide",
      )
    : "";

export function choice(id, decision, defs, props = "") {
  if (!decision) return "";
  const { eligibleRefs, optionRefs, minimum, maximum } = decision;
  const entries = options([...new Set([...eligibleRefs, ...optionRefs])], defs);
  if (maximum === 1) {
    if (!minimum || optionRefs.length === 0) entries.unshift(["", "Choose…"]);
    return select(id, defs[id].name, entries, optionRefs[0], props);
  }
  return `<fieldset><legend>${esc(defs[id].name)} · ${minimum}–${maximum}</legend>${entries.map(([key, text]) => `<label><input type="checkbox" name="${id}" value="${key}" ${optionRefs.includes(key) ? "checked" : ""} ${props}>${esc(text)}</label>`).join("")}</fieldset>`;
}
export function typedControl(d, value) {
  const props = 'data-bind="value"';
  const { id, name, valueType, constraints: c = {} } = d;
  if (valueType === "boolean")
    return `<label><input type="checkbox" name="${id}" ${value ? "checked" : ""} ${props}>${esc(name)}</label>`;
  if (valueType === "enum" && Array.isArray(c.options))
    return select(id, name, [["", "Choose…"], ...c.options.map((x) => [x, x])], value, props);
  if (["integer", "number"].includes(valueType))
    return field(
      id,
      name,
      value,
      `${props} type="number" step="${valueType === "integer" ? 1 : "any"}" min="${esc(c.minimum)}" max="${esc(c.maximum)}"`,
    );
  if (["list", "set", "quantity", "dice"].includes(valueType))
    return area(id, name + " (JSON)", JSON.stringify(value), props);
  return field(id, name, value, props);
}

export function wizard(doc, model, result, page, editing) {
  const { defs, steps } = model;
  const { build, identity, baseValues: base } = doc.character;
  const step = steps[page];
  const track = defs[primary(doc)];
  const intro = step.fields.some((f) => f.kind === "progression") && track;
  const focus = intro || model.system;
  const last = page === steps.length - 1;
  const showChoice = (id) => choice(id, result.decisions[id], defs, 'data-bind="choice"');
  function control(f, i) {
    const { refs, kind, label: title, help } = f;
    const head = (fallback = "") => `<h3>${esc(title ?? fallback)}</h3>${help ? `<p>${esc(help)}</p>` : ""}`;
    if (kind === "progression") {
      const locked = editing || build.advancement?.steps.length > 1;
      return `<div class="classes">${refs
        .map((id) => {
          const d = defs[id],
            chosen = id === track?.id;
          return button(
            "track",
            `<span class="sigil">${icon(d.presentation?.icon, 36)}</span><span><b>${esc(d.name)}</b><small>${esc(d.track?.preferred?.map((k) => label(defs[k])).join(" · ") ?? d.presentation?.shortName)}</small></span>${chosen ? `<span class="tick">${icon("check", 15)}</span>` : ""}`,
            "tile",
            id,
            `${d.presentation?.accent ? `style="--tone:${esc(d.presentation.accent)}"` : ""} aria-pressed="${chosen}" ${locked && !chosen ? "disabled" : ""}`,
          );
        })
        .join("")}</div>${help ? `<p>${esc(help)}</p>` : ""}`;
    }
    if (kind === "identity")
      return box(
        head() +
          field("name", "Character name", identity.displayName, 'data-bind="identity" required') +
          field("pronouns", "Pronouns (optional)", identity.pronouns, 'data-bind="identity"') +
          area("description", "Description", identity.description, 'data-bind="identity"') +
          area("notes", "Notes", identity.notes, 'data-bind="identity"'),
      );
    if (kind === "origin") {
      const id = build.origins.find((o) => o.slot === f.slot)?.definitionRef;
      return box(
        select(f.slot, title ?? f.slot, options(refs, defs), id, 'data-bind="origin"') +
          markdown(defs[id]?.rulesText ?? help),
      );
    }
    if (kind === "array") {
      const nums = refs.map((k) => base[k]);
      return box(
        head("Starting values") +
          `<div class="actions arrays">${Object.entries(f.arrays)
            .map(([key, a]) =>
              button(
                "array",
                esc(key),
                "pill",
                key,
                `data-field="${i}" aria-pressed="${[...a].sort().join() === [...nums].sort().join()}"`,
              ),
            )
            .join("")}</div>
   <div class="attributes">${refs
     .map((k) =>
       select(
         k,
         label(defs[k]),
         [...new Set(nums)].sort((a, b) => b - a).map((v) => [v, v]),
         base[k],
         `data-bind="swap" data-field="${i}"`,
       ),
     )
     .join("")}</div>`,
      );
    }
    if (kind === "allocation") {
      const left = f.points - refs.reduce((n, k) => n + (base[k] ?? 0), 0);
      return box(
        `<div class="row">${head("Points")}<strong>${left} remaining</strong></div><div class="skills">${refs
          .map((id) => {
            const d = defs[id],
              n = base[id] ?? 0;
            return `<div class="row skill"><span>${esc(d.name)} <small>${esc(d.presentation?.summary)}</small></span><div class="actions">
    ${button("minus", "−", "round", id, `aria-label="Remove ${esc(d.name)}" ${n ? "" : "disabled"}`)}<b>${esc(n)}</b>
    ${button("plus", "+", "round", id, `aria-label="Add ${esc(d.name)}" ${left <= 0 ? "disabled" : ""}`)}</div></div>`;
          })
          .join("")}</div>`,
      );
    }
    if (kind === "choice") return result.decisions[f.choiceRef] ? box(head() + showChoice(f.choiceRef)) : "";
    if (kind === "values")
      return box(
        head("Values") + refs.map((k) => typedControl(defs[k], base[k] ?? defs[k].default)).join(""),
      );
    if (kind === "types")
      return box(
        head("Types") +
          refs
            .map(
              (id) =>
                `<label><input type="checkbox" data-bind="type" name="${id}" ${build.typeRefs?.includes(id) ? "checked" : ""}>${esc(defs[id].name)}</label>`,
            )
            .join(""),
      );
    if (kind === "instances")
      return box(
        head("Instances") +
          Object.entries(build.instances)
            .filter(([, o]) => refs.includes(o.definitionRef))
            .map(
              ([id, item]) =>
                `<div class="row">${esc(defs[item.definitionRef].name)}${button("remove", "Remove", "quiet", id)}</div>`,
            )
            .join("") +
          select("instances", "Add", [["", "Select…"], ...options(refs, defs)], "", 'data-bind="instance"'),
      );
  }
  const more = Object.keys(result.decisions).filter(
    (id) =>
      !model.fields.some((f) => f.choiceRef === id) &&
      !build.advancement?.steps.some((s) => s.selections?.some((x) => x.choiceRef === id)),
  );
  const data = Object.entries(focus.presentation?.facts ?? {});
  return `<div class="steps">${steps.map((s, j) => button("step", `<span>${page > j ? icon("check", 16) : j + 1}</span>${esc(s.title)}`, j === page ? "current" : page > j ? "done" : "", j, j > page ? "disabled" : "")).join("<i></i>")}</div>
 <div class="layout"><section><div class="eyebrow">${editing ? "Edit" : "New"} character <em>✦</em> Step ${page + 1} of ${steps.length}</div>
 <h1>${esc(step.heading ?? step.title)}</h1><p class="intro">${esc(step.help)}</p>${step.fields.map(control).join("")}
 ${last && more.length ? box("<h3>Choices</h3>" + more.map(showChoice).join("")) : ""}</section>
 <aside>${scene(track?.presentation?.icon)}<div class="info"><div class="kicker"><i></i>${intro ? esc(progressionLabel(model)) + " overview" : "Your character"}<i></i></div>
 <h2>${esc(intro ? track.name : identity.displayName || track?.name || focus.name)}</h2>
 <p>${esc(intro ? (track.presentation?.summary ?? track.rulesText) : [...build.origins.map((o) => defs[o.definitionRef].name), track?.name, result.level ? "Level " + result.level : null].filter(Boolean).join(" · ") || focus.presentation?.summary)}</p>
 ${data.length ? `<div class="facts">${facts(data)}</div>` : ""}
 ${intro ? `<details><summary>Starting features</summary>${features(track.milestones?.find((r) => r.level === 1)?.grantRefs, defs)}</details>${progressionButton(model)}` : scores(model, result.values)}
 ${button("next", last ? (editing ? "Save changes" : "Create character") : "Continue " + icon("next", 19), "primary wide")}
 ${page ? button("back", "Back", "quiet wide") : ""}</div></aside></div>`;
}

function advancement(plan, model, result, live) {
  if (!plan?.steps.length) return "";
  const { defs, limit } = model;
  const current = plan.attainedLevel;
  const editable = model.progression && (model.creation.steps || model.tracks.some((id) => defs[id].track));
  const rows = inspectPlan(plan.steps);
  const incomplete = rows.some(
    ({ step: s, conflict }) =>
      !conflict &&
      s.level > 1 &&
      s.level <= result.level &&
      defs[s.progressionRef].track?.inputs?.some((input) => s.inputs?.[input.id] === undefined),
  );
  const timeline = [];
  let previous = current;
  for (const { step: s, expected, conflict } of rows) {
    if (s.level <= current) continue;
    if (previous + 1 < s.level)
      timeline.push(
        `<div class="plan-row"><b>Level ${previous + 1}${s.level > previous + 2 ? "–" + (s.level - 1) : ""} · Undecided</b>${editable ? button("slot", "Plan", "pill", previous + 1) : ""}</div>`,
      );
    previous = s.level;
    const inputs = (defs[s.progressionRef].track?.inputs ?? []).map(
      (f) => f.label + " · " + (defs[s.inputs?.[f.id]]?.name ?? s.inputs?.[f.id] ?? "pending"),
    );
    const picks = (s.selections ?? []).flatMap((x) => x.optionRefs.map((k) => defs[k]?.name));
    timeline.push(
      `<div class="plan-row ${conflict ? "conflict" : ""}"><div><b>Level ${s.level} · ${esc(defs[s.progressionRef].name)} ${s.progressionLevel ?? expected}</b><div>${esc([...inputs, ...picks].join(" · "))}</div></div><div class="actions">${button("preview", "Preview", "quiet", s.level)}${editable ? button("slot", "Edit", "pill", s.level) + button("clear", "Clear", "quiet", s.level) : ""}</div></div>`,
    );
  }
  return box(`<div class="row"><h3>Advancement</h3><strong>Level ${current}</strong></div><div class="actions levels">
 ${plan.steps.map((s) => button("preview", s.level, "round", s.level, `aria-label="Preview level ${s.level}" aria-pressed="${s.level === result.level}"`)).join("")}</div>
 ${live ? "" : `<p>Previewing level ${result.level}. Your current level is ${current}.</p>${button("return", "Return to current level", "pill")}`}
 ${incomplete ? '<p class="notice">Partial preview. Pending inputs are excluded from totals.</p>' : ""}
 ${editable && result.level > 1 && result.level <= current ? button("slot", "Edit level " + result.level, "pill", result.level) : ""}
 ${timeline.join("")}<div class="actions plan-actions">
 ${editable && limit > current ? button("advance", "Level up", "primary") + button("plan", "Plan a level", "pill") : ""}
 ${progressionButton(model)}</div>`);
}
function resourcePanel(result, defs, live, id, r, label) {
  const d = defs[r.ref];
  const owner = r.display === "owner" ? r.owners.map((k) => esc(defs[k].name)).join(", ") : "";

  const controls = live
    ? Object.entries(result.capabilities)
        .filter(
          ([key, c]) =>
            c.resourceAction?.resourceRef === r.ref && defs[key].presentation?.placement !== "group",
        )
        .map(([key, c]) =>
          button("resource-use", esc(defs[key].name), "pill", key, c.available ? "" : "disabled"),
        )
        .join("")
    : "";
  const menu = live
    ? `<details class="resource-menu"><summary aria-label="${esc(d.name)} options">⋯</summary><div>${button("override", "Override value…", "quiet", id)}</div></details>`
    : "";
  const held = r.dice?.length
    ? `<div class="held-dice" aria-label="${esc(d.name)}">${r.dice.map(dieFace).join("")}<strong>Total ${r.dice.reduce((n, d) => n + d.result, 0)}</strong></div>`
    : "";
  const items = r.items?.length ? `<p class="muted">${esc(r.items.join(", "))}</p>` : "";
  return `<div class="pool-heading"><h3>${explainable(d, `${owner ? owner + " · " : ""}${label} · ${r.current}${r.maximum === null ? "" : " / " + r.maximum}`, "pool", id)}</h3>${menu}</div>${r.maximum === null ? "" : `<progress max="${Math.max(1, r.maximum)}" value="${r.current}"></progress>`}${held}${items}${controls ? `<div class="actions">${controls}</div>` : ""}`;
}

function mechanics(result, { defs, system }, live, items) {
  const groups = new Map((system.mechanicTypes ?? []).map((t) => [t.id, { ...t, rows: [] }]));
  function add(kind, ref, name, row) {
    const key = system.mechanicTypes && ref ? ref : kind;
    if (!groups.has(key)) groups.set(key, { kind, name, rows: [] });
    groups.get(key).rows.push(row);
  }
  const ids = [...Object.values(result.resources).map((r) => r.ref), ...Object.keys(result.capabilities)];
  function display(d, text = d.name) {
    const group = d.presentation?.group;
    return esc(
      group && ids.some((id) => id !== d.id && defs[id].name === d.name) ? group + " · " + text : text,
    );
  }
  const order = (pool) => defs[pool.ref].presentation?.order ?? 0;
  for (const [id, r] of Object.entries(result.resources).sort(([, a], [, b]) => order(a) - order(b))) {
    const d = defs[r.ref];
    if (["inline", "hidden"].includes(r.display)) continue;
    add("resource", d.mechanicTypeRef, "Resources", resourcePanel(result, defs, live, id, r, display(d)));
  }
  const root = result;
  function actions(result, item) {
    const names = diceNames(defs, root, result);
    for (const [id, c] of Object.entries(result.capabilities)) {
      const d = defs[id];
      if (
        (c.resourceAction && d.presentation?.placement !== "group") ||
        (item && d.presentation?.placement === "source")
      )
        continue;
      const hook = d.contributions?.find((c) => c.useRef === id);
      const triggerLabel =
        d.capability.trigger ??
        (hook?.actionRef ? defs[hook.actionRef]?.name : hook?.protocolRef ? defs[hook.protocolRef]?.name : undefined);
      const { activation } = c;
      const owners = (result.grantedBy[id] ?? [])
        .filter((k) => k !== system.id && !defs[k].presentation?.hidden && !(item && defs[k].kind === "protocol"))
        .map((k) => defs[k].name)
        .filter((n) => n !== d.name);
      const info = [...owners.filter((n) => n !== item?.d.name), triggerLabel];
      for (const { value } of Object.values(c.properties ?? {}))
        if (rollable(value)) info.push(show(value, names));

      const costs = Object.entries(c.costs ?? {}).map(([path, amount]) => {
        const prefix = "rolemodel.context.owner.";
        const actor = path.startsWith(prefix) ? root : result;
        const key = path.startsWith(prefix) ? path.slice(prefix.length) : path;
        return { path, key, actor, pool: actor.resources[key], amount };
      });
      for (const { pool, amount, actor } of costs) {
        if (pool?.items && amount.length)
          info.push("Costs " + amount.join(", ") + " (" + defs[pool.ref].name + ")");
        else if (pool?.display === "primary" && !pool.dice)
          info.push(
            item && item.actor === actor
              ? defs[pool.ref].name + " " + pool.current + " remaining"
              : "Costs " + amount + " " + (amount === 1 ? label(defs[pool.ref]) : defs[pool.ref].name),
          );
      }
      const activeProtocols = Object.keys(result.conformances[id] ?? {});
      const rollSources = {};
      const rollConfig = hasRollContract(d, defs, activeProtocols)
        ? resolveRollConfig(d.capability.roll ?? {}, defs, activeProtocols, undefined, rollSources)
        : undefined;
      const adj = rollConfig?.adjustmentProperty;
      const adjProp =
        adj && resolveBindingRef(c.properties, d, adj, defs, rollSources.adjustmentProperty, activeProtocols);
      if (adjProp?.value) {
        const labels = rollConfig.adjustmentInput;
        info.push(
          labels ? rollLabel(labels, adjProp.value) : defs[adjProp.ref].name + " " + adjProp.value,
        );
      }
      if (live) {
        for (const reason of c.reasons) {
          const pool = costs.find(({ path }) => reason === "Insufficient " + path)?.pool;
          if (pool?.display === "inline") continue;
          info.push(pool ? "Insufficient " + defs[pool.ref].name : reason);
        }
      }
      const text = esc(info.filter(Boolean).join(" · "));
      const remaining = costs
        .filter((c) => c.amount > 0)
        .flatMap(({ key, pool: r, actor }) => {
          if (r?.display !== "inline") return [];
          const reset = actor.responses
            .filter((x) => x.resourceRef === r.ref)
            .map((x) => label(defs[x.eventRef]));
          return [
            `<span data-subject="${esc(actor.subject)}" title="${esc(reset.join(" · "))}">` +
              explainable(
                defs[r.ref],
                esc(
                  [
                    `${r.current}${r.maximum === null ? "" : " / " + r.maximum} remaining`,
                    ...reset.slice(0, 1),
                  ].join(" · "),
                ),
                "pool",
                key,
              ) +
              "</span>",
          ];
        })
        .join(" · ");
      const title = item ? esc(d.name + " · " + item.name) : display(d);
      const control = live
        ? button(c.resourceAction ? "resource-use" : "use", title, "pill", id, c.available ? "" : "disabled")
        : `<b>${title}</b>`;
      add(
        "capability",
        activation,
        "Actions",
        `<div class="mechanic" data-subject="${esc(result.subject)}">${control}<span>${remaining}${text && remaining ? " · " : ""}${text}</span></div>`,
      );
    }
  }
  actions(result);
  for (const item of items) if (item.actor) actions(item.actor, item);
  for (const id of result.active) {
    const d = defs[id];
    if (d.kind === "feature" && d.mechanicTypeRef && !d.presentation?.hidden)
      add("feature", d.mechanicTypeRef, "Features", featureDetails(d));
  }
  const sidebar = [],
    main = [];
  for (const group of groups.values()) {
    if (group.rows.length)
      (group.kind === "resource" ? sidebar : main).push(
        box(`<h3>${esc(group.name)}</h3>${group.rows.join("")}`),
      );
  }
  const effects = Object.entries(result.effects).map(
    ([id, n]) =>
      `<p>${esc(defs[id].name)}${n ? " · " + n + " × " + esc(defs[defs[id].duration.eventRef].name) : ""}</p>`,
  );
  const controls = live
    ? result.events
        .filter((id) => !defs[id].watch && !defs[id].presentation?.hidden)
        .map((id) => button("event", esc(defs[id].name), "pill", id))
    : [];
  if (controls.length || effects.length)
    sidebar.push(box(`<h3>Events</h3>${effects.join("")}<div class="actions">${controls.join("")}</div>`));
  return { main: main.join(""), sidebar: sidebar.join("") };
}
// Older embedded rules include generic instructions alongside specific limitations.
const boilerplate = new Set([
  "Apply descriptive effects manually",
  "Resolve any remaining descriptive effects at the table.",
]);
export function automationNotes(d) {
  return (d.automation.unsupported ?? []).filter((text) => !boilerplate.has(text));
}
function featureDetails(d) {
  return `<details><summary>${esc(d.name)}</summary>${markdown(d.rulesText ?? d.presentation?.summary ?? d.kind)}${automationNotes(
    d,
  )
    .map((t) => `<p>${esc(t)}</p>`)
    .join("")}</details>`;
}
export function protocolDetails(defs, table, targets) {
  const rows = [];
  for (const target of targets) {
    for (const [protocol, owners] of Object.entries(table[target] ?? {})) {
      const names = owners.map((ref) => defs[ref].name);
      rows.push("<li>" + esc(defs[protocol].name + " · " + names.join(", ")) + "</li>");
    }
  }
  return rows.length ? "<details><summary>Protocols</summary><ul>" + rows.join("") + "</ul></details>" : "";
}

export function sheetView(doc, model, result, live) {
  const { defs, ordered } = model;
  const { identity, build } = doc.character;
  const { active, values } = result;
  const groups = new Map();
  for (const d of ordered) {
    if (
      d.kind !== "value" ||
      !Object.hasOwn(values, d.id) ||
      d.presentation?.hidden ||
      d.presentation?.prominent
    )
      continue;
    const used = result.capacityUsage?.[d.id];
    const usage = used === undefined ? "" : (used === null ? "?" : used) + " / ";
    const group = d.presentation?.group ?? "Values";
    if (!groups.has(group)) groups.set(group, []);
    groups
      .get(group)
      .push(
        explainable(
          d,
          `<span>${esc(d.name)}${usage ? " used" : ""}</span><b>${usage}${format(values[d.id])}</b>`,
          "value",
          d.id,
          "row skill",
        ),
      );
  }
  const instances = new Map();
  const items = inventory(doc, model, result);
  for (const { id, d, actor, name } of items) {
    const type = model.system.mechanicTypes?.find((t) => t.id === d.mechanicTypeRef);
    const group = type?.name ?? "Instances";
    if (!instances.has(group)) instances.set(group, []);
    const buttons = [],
      notes = [d.presentation?.summary];
    for (const [key, c] of Object.entries(actor.capabilities)) {
      const cap = defs[key];
      if (cap.presentation?.placement !== "source") continue;
      if (live) {
        buttons.push(
          button(
            "use",
            esc(cap.name),
            "pill",
            key,
            `data-subject="${esc(id)}" aria-label="${esc(cap.name + " " + name)}" ${c.available ? "" : "disabled"}`,
          ),
        );
        notes.push(...c.reasons);
      } else buttons.push("<b>" + esc(cap.name) + "</b>");
    }
    const pools = Object.entries(actor.resources).filter(
      ([, r]) => !["inline", "hidden"].includes(r.display),
    );
    const supplies = pools
      .map(([key, r]) =>
        resourcePanel(actor, defs, live, key, r, esc(defs[r.ref].name === d.name ? name : defs[r.ref].name)),
      )
      .join("");
    const title = pools.some(([, r]) => defs[r.ref].name === d.name) ? "" : esc(name);
    const note = notes.filter(Boolean).join(" · ");
    const controls = buttons.length ? `<div class="actions">${buttons.join("")}</div>` : "";
    instances
      .get(group)
      .push(
        `<div class="equipment-item" data-subject="${esc(id)}"><div class="row"><p>${title}${note ? (title ? "<br>" : "") + "<small>" + esc(note) + "</small>" : ""}</p>${controls}</div>${supplies}${protocolDetails(defs, actor.conformances, [d.id])}</div>`,
      );
  }
  const panels = mechanics(result, model, live, items);
  const details = active
    .map((id) => defs[id])
    .filter(
      (d) =>
        !d.presentation?.hidden &&
        !d.mechanicTypeRef &&
        (d.rulesText || d.kind === "feature"),
    );
  const notes = [
    identity.description,
    identity.notes,
    ...inspectPlan(build.advancement?.steps ?? []).flatMap(({ step, conflict }) =>
      !conflict && step.level <= result.level
        ? Object.values(step.recordedValues ?? {})
            .filter((v) => typeof v === "string")
            .map((v) => "Level " + step.level + " · " + v)
        : [],
    ),
  ].filter(Boolean);
  return `<div class="layout sheet"><section><div class="eyebrow">Character sheet${live ? "" : " · Preview"}</div>
 <h1>${esc(identity.displayName)}</h1><p class="intro">${esc(
   [
     identity.pronouns,
     ...build.origins.map((o) => defs[o.definitionRef].name),
     ...Object.entries(result.progressionLevels)
       .filter(([, n]) => n)
       .map(([id, n]) => defs[id].name + " " + n),
     ...details.filter((d) => d.progressionRef).map((d) => d.name),
   ]
     .filter(Boolean)
     .join(" · "),
 )}</p>
 ${result.diagnostics
   .filter((d) => d.severity === "error" || d.code.startsWith("advancement."))
   .map((d) => `<p class="notice">${esc(d.message)}</p>`)
   .join("")}
 ${scores(model, values)}${advancement(build.advancement, model, result, live)}
 ${panels.main}
 ${[...groups].map(([group, rows]) => box(`<h3>${esc(group)}</h3><div class="skills">${rows.join("")}</div>`)).join("")}
 ${details.length ? box("<h3>Features &amp; choices</h3>" + details.map(featureDetails).join("")) : ""}</section>
 <div><aside>${scene(defs[primary(doc)]?.presentation?.icon)}<div class="info"><div class="actions">${button("edit", "Edit character", "primary")}${button("export", "Export JSON", "pill")}${button("export-yaml", "Export YAML", "pill")}</div></div></aside>
 ${panels.sidebar}
 ${[...instances].map(([group, rows]) => box(`<h3>${esc(group)}</h3>` + rows.join(""))).join("")}
 ${notes.length ? box('<h3>Notes</h3><p class="wrap">' + esc(notes.join("\n")) + "</p>") : ""}</div></div>`;
}
