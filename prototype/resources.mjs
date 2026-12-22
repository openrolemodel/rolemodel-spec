import { requestDice } from "../src/rolls.mjs";
import { preferred, withDice } from "./rolling.mjs";
import { resourceForm, proposeOverride } from "../src/resource-actions.mjs";
import { applyProposal } from "../src/resolver.mjs";
import { button, esc, field, select, dieFace } from "./views.mjs";

export function overrideDialog({ doc, actor, defs, modal, show, dialog }, key) {
  const pool = actor.resources[key],
    name = defs[pool.ref].name;
  const integer = defs[key].valueType === "integer";
  const bounds = pool.maximum === null ? "0 or greater" : "0–" + pool.maximum;
  const info = pool.dice
    ? "Up to " + pool.maximum + " dice, results " + pool.minimum + "–" + pool.faces
    : pool.items
      ? pool.maximum === null
        ? "Distinct text items"
        : "Up to " + pool.maximum + " distinct text items"
      : bounds;
  const control = pool.dice
    ? `<div class="override-dice"></div><button type="button" class="quiet" data-add>Add die</button>`
    : pool.items
      ? `<div class="override-items"></div><button type="button" class="quiet" data-add>Add item</button>`
      : field(
          "amount",
          "New value",
          pool.current,
          `type="number" required min="0" step="${integer ? 1 : "any"}" ${pool.maximum === null ? "" : 'max="' + pool.maximum + '"'}`,
        );
  modal(
    "Override " + name,
    `<div class="notice"><b>Manual correction</b><br>For mistakes or unmodelled rules only. This skips normal costs, triggers and reactions. Calculated values still update.</div>
 <p>Current value · ${esc(pool.items ? pool.items.join(", ") || "None" : pool.current)}<br>Allowed · ${info}</p>${control}`,
    (form) => {
      const value = pool.dice
        ? [...dialog.querySelectorAll("[data-die]")].map((el) => ({
            kind: "rolledDie",
            id: el.dataset.die,
            faces: pool.faces,
            result: el.valueAsNumber,
          }))
        : pool.items
          ? [...dialog.querySelectorAll("[data-item]")]
              .map((el) => el.value.trim())
              .filter(Boolean)
          : Number(form.get("amount"));
      show(applyProposal(doc, actor, proposeOverride(doc, actor, key, value)));
    },
    "Override",
    true,
  );
  if (pool.items) {
    const rows = dialog.querySelector(".override-items"),
      add = dialog.querySelector("[data-add]");
    function update() {
      add.disabled = pool.maximum !== null && rows.childElementCount >= pool.maximum;
      [...rows.children].forEach(
        (row, i) => (row.querySelector("span").textContent = "Item " + (i + 1)),
      );
    }
    function insert(item = "") {
      if (pool.maximum !== null && rows.childElementCount >= pool.maximum) return;
      const row = document.createElement("div");
      row.className = "resource-line";
      row.innerHTML = `<label><span></span><input type="text" data-item value="${esc(item)}"></label><button type="button" class="quiet">Remove</button>`;
      row.querySelector("button").onclick = () => {
        row.remove();
        update();
      };
      rows.append(row);
      update();
    }
    pool.items.forEach(insert);
    add.onclick = () => insert();
    update();
    return;
  }
  if (!pool.dice) return;
  const rows = dialog.querySelector(".override-dice"),
    add = dialog.querySelector("[data-add]");
  function update() {
    add.disabled = rows.childElementCount >= pool.maximum;
    [...rows.children].forEach(
      (row, i) => (row.querySelector("span").textContent = "Die " + (i + 1) + " · d" + pool.faces),
    );
  }
  function insert(die) {
    if (rows.childElementCount >= pool.maximum) return;
    const row = document.createElement("div");
    row.className = "resource-line";
    row.innerHTML = `<label><span></span><input required type="number" data-die="${esc(die?.id ?? "die." + crypto.randomUUID())}" min="${pool.minimum}" max="${pool.faces}" value="${die?.result ?? pool.minimum}"></label><button type="button" class="quiet">Remove</button>`;
    row.querySelector("button").onclick = () => {
      row.remove();
      update();
    };
    rows.append(row);
    update();
  }
  pool.dice.forEach(insert);
  add.onclick = () => insert();
  update();
}

function fieldHtml(f, key) {
  if (f.type === "boolean")
    return `<label><input type="checkbox" name="${esc(key)}" ${f.initial ? "checked" : ""}>${esc(f.name)}</label>`;
  if (f.type === "enum")
    return select(
      key,
      f.name,
      f.options.map((t) => [t, t]),
      f.initial,
    );
  if (f.type === "selection")
    return `<fieldset class="dice-picker"><legend>${esc(f.name)}</legend><div class="held-dice">${(f.dice ?? []).map((die, i) => `<label><input type="checkbox" name="${esc(key)}" value="${esc(die.id)}" aria-label="Die ${i + 1}, rolled ${die.result}">${dieFace(die)}</label>`).join("")}</div></fieldset>`;
  if (f.type === "components")
    return `<fieldset data-collection="${f.id}"><legend>${esc(f.name)}</legend><div></div><button type="button" class="quiet" data-add>+ Add ${esc(f.name.toLowerCase())} type</button></fieldset>`;
  return field(
    key,
    f.name,
    f.initial,
    `required type="number" step="1" ${f.faces ? "readonly" : ""} ${f.minimum === undefined ? "" : 'min="' + f.minimum + '"'} ${f.maximum === undefined ? "" : 'max="' + f.maximum + '"'}`,
  );
}

function consequences(actor, defs, plan) {
  const { after, trace, rows, total } = plan;
  const lines = [];
  for (const [key, value] of Object.entries(plan.outputs)) {
    const label = key
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replaceAll("_", " ")
      .toLowerCase();
    lines.push(label[0].toUpperCase() + label.slice(1) + " · " + value);
  }
  for (const [key, r] of Object.entries(actor.resources)) {
    const next = after.resources[key];
    if (!next) continue;
    const name = defs[r.ref].name;
    if (r.items && next.items) {
      if (r.items.length !== next.items.length || r.items.some((x, i) => x !== next.items[i]))
        lines.push(name + " · " + (r.items.join(", ") || "None") + " → " + (next.items.join(", ") || "None"));
    } else if (r.current !== next.current) lines.push(name + " · " + r.current + " → " + next.current);
    if (r.maximum !== next.maximum) lines.push("Maximum " + name + " · " + r.maximum + " → " + next.maximum);
  }
  for (const id of new Set([...actor.active, ...after.active])) {
    if (
      !["effect", "feature"].includes(defs[id].kind) ||
      actor.active.includes(id) === after.active.includes(id)
    )
      continue;
    lines.push((after.active.includes(id) ? "Gain " : "End ") + defs[id].name);
  }
  const components = rows.length
    ? `<table class="resolution"><thead><tr><th>Type</th><th>Incoming</th><th>Adjusted</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.type)}</td><td>${row.original}</td><td>${row.amount}</td></tr>`).join("")}</tbody></table>
 ${trace.map((t) => `<p>${esc([t.name, t.type].filter(Boolean).join(" · "))} · ${t.before} → ${t.after}</p>`).join("")}
 <b>Total · ${total}</b>`
    : "";
  return (
    components +
    `<h3>Consequences</h3>${lines.length ? lines.map((s) => "<p>" + esc(s) + "</p>").join("") : "<p>No change</p>"}`
  );
}

export function resourceDialog(host, id, method = preferred(), answers) {
  const { doc, actor, defs, modal, show, dialog } = host;
  const spec = resourceForm(doc, actor, id),
    name = defs[id].name;
  const rolled = spec.inputs.filter((f) => f.faces);
  if (rolled.length && !answers)
    return withDice(
      modal,
      method,
      (provider) => rolled.map((f) => requestDice(provider, f.faces, 1, "roll", f.name)[0]),
      (results) => resourceDialog(host, id, method, results),
    );
  rolled.forEach((f, i) => {
    f.initial = answers[i];
    f.name += " · d" + f.faces;
  });
  const optional = spec.contributions.filter((c) => c.participation !== "automatic");
  const options = optional
    .map((c, i) => {
      const detail = [
        c.description,
        ...(c.prices ?? []).map((p) => "Costs " + p.amount + " " + p.name + " (" + p.remaining + " left)"),
      ]
        .filter(Boolean)
        .join(" · ");
      return `<div class="contribution"><label><input name="choose.${i}" type="checkbox" ${c.available ? "" : "disabled"}>${esc(c.name)}${c.available ? "" : " · Unavailable"}</label>
 ${c.participation === "required" ? "<small>required</small>" : ""}
 ${detail ? `<div>${esc(detail)}</div>` : ""}
 <fieldset hidden disabled data-detail="${i}">${c.input ? fieldHtml(c.input, "choice." + i) : c.useInputs.map((f) => fieldHtml(f, "choice." + i + "." + f.id)).join("")}</fieldset></div>`;
    })
    .join("");
  const legend = optional.some((c) => c.participation === "required") ? "Choose an option" : "Optional";
  const summary = defs[id].presentation?.summary;
  const html =
    (summary ? "<p>" + esc(summary) + "</p>" : "") +
    spec.inputs.map((f) => fieldHtml(f, "field." + f.id)).join("") +
    (options ? `<fieldset class="contributions"><legend>${legend}</legend>${options}</fieldset>` : "") +
    '<div class="change-preview" aria-live="polite"></div>';
  function read(form, f, key) {
    if (f.type === "components")
      return [...dialog.querySelectorAll('[data-collection="' + f.id + '"] [data-row]')].map((el) => ({
        amount: el.querySelector("input").valueAsNumber,
        type: el.querySelector("select").value,
        source: el.querySelector("[data-source]").value,
        tags: el
          .querySelector("[data-tags]")
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      }));
    if (f.type === "boolean") return form.has(key);
    if (f.type === "selection") return form.getAll(key);
    if (f.type === "integer") return form.get(key) === "" ? NaN : Number(form.get(key));
    return form.get(key);
  }
  function plan(form) {
    const values = Object.fromEntries(spec.inputs.map((f) => [f.id, read(form, f, "field." + f.id)]));
    const selected = {};
    optional.forEach((c, i) => {
      if (form.has("choose." + i))
        selected[c.key] = c.input
          ? read(form, c.input, "choice." + i)
          : c.useInputs.length
            ? Object.fromEntries(c.useInputs.map((f) => [f.id, read(form, f, "choice." + i + "." + f.id)]))
            : true;
    });
    return spec.preview(values, selected);
  }
  modal(
    name,
    html,
    (form) => show(applyProposal(doc, actor, plan(form).proposal)),
    defs[id].presentation?.placement === "group" ? "Apply" : esc(name),
    true,
    null,
  );

  const form = dialog.querySelector("form"),
    output = dialog.querySelector(".change-preview"),
    submit = dialog.querySelector(".primary");
  function refresh() {
    optional.forEach((c, i) => {
      const detail = dialog.querySelector('[data-detail="' + i + '"]');
      detail.disabled = detail.hidden =
        (!c.input && !c.useInputs.length) || !form.elements.namedItem("choose." + i).checked;
    });
    try {
      const next = plan(new FormData(form));
      output.innerHTML = consequences(actor, defs, next);
      submit.disabled = false;
    } catch (e) {
      output.textContent = e.message;
      submit.disabled = true;
    }
  }
  for (const f of spec.inputs.filter((f) => f.type === "components")) {
    const group = dialog.querySelector('[data-collection="' + f.id + '"]'),
      rows = group.querySelector("div"),
      add = group.querySelector("[data-add]");
    function update() {
      add.disabled = rows.children.length >= 100;
      for (const row of rows.children) row.querySelector("button").disabled = rows.children.length === 1;
      refresh();
    }
    function append(row = {}) {
      const line = document.createElement("div");
      line.dataset.row = "";
      line.innerHTML = `<div class="resource-line">${field("amount", "Amount", row.amount ?? f.minimum ?? 1, 'type="number" min="' + (f.minimum ?? 1) + '" required')}
       ${select(
         "type",
         "Type",
         f.options.map((t) => [t, t]),
         row.type ?? f.options[0],
       )}
       <button class="quiet" type="button" aria-label="Remove component">×</button></div>
       <details><summary>Source &amp; tags</summary><label>Source<input data-source></label><label>Tags, comma separated<input data-tags></label></details>`;
      line.querySelector("button").onclick = () => {
        line.remove();
        update();
      };
      rows.append(line);
      update();
    }
    add.onclick = () => append();
    f.initial.forEach(append);
  }
  function onChange({ target }) {
    if (target?.name?.startsWith("choose.") && target.checked) {
      const idx = Number(target.name.slice("choose.".length));
      const group = optional[idx]?.group;
      if (group) {
        optional.forEach((c, j) => {
          if (j !== idx && c.group === group) {
            const sibling = form.elements.namedItem("choose." + j);
            if (sibling) sibling.checked = false;
          }
        });
      }
    }
    refresh();
  }
  dialog.oninput = onChange;
  refresh();
}
