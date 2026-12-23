import { esc, rollLabel } from "./views.mjs";
import { show } from "./rolls.mjs";

const signed = (n) => (n > 0 ? "+" + n : String(n));
function effects(c, labels) {
  return [
    c.adjustment &&
      (labels
        ? signed(Math.abs(c.adjustment)) + " " + (c.adjustment > 0 ? labels.positive : labels.negative)
        : rollLabel(null, c.adjustment)),
    c.bonus && "Bonus " + signed(c.bonus),
    c.extra.length && show(c.extra),
    c.dieOperations?.some((o) => o.operation.startsWith("reroll")) && "Reroll",
    ...c.prices.map((p) => "Costs " + p.amount + " " + p.name + " (" + p.remaining + " left)"),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function optionsHtml(stage, selected, preview) {
  if (!stage.choices.length) return "";
  const rows = stage.choices
    .map((c) => {
      const label = esc(c.name),
        key = esc(c.key);
      const needsInputs = Boolean(c.useRef && c.useInputs?.length);
      const enabled = c.affordable && !needsInputs ? "" : "disabled";
      const checked = Object.hasOwn(selected, c.key);
      const control =
        c.participation === "automatic"
          ? ""
          : c.faces && c.faces <= 100
            ? `<select aria-label="${label}" data-option="${key}" ${enabled}><option value="">Skip</option>${Array.from({ length: c.faces }, (_, i) => `<option ${selected[c.key] === i + 1 ? "selected" : ""}>${i + 1}</option>`).join("")}</select>`
            : c.faces
              ? `<input type="number" placeholder="Skip" aria-label="${label}" data-option="${key}" min="1" max="${c.faces}" value="${checked ? selected[c.key] : ""}" ${enabled}>`
              : `<input type="checkbox" data-option="${key}" aria-label="${label}" ${checked ? "checked" : ""} ${enabled}>`;
      const detail = [
        c.description,
        effects(c, preview.adjustmentInput),
        needsInputs && "Requires inputs",
      ]
        .filter(Boolean)
        .join(" · ");
      return `<label class="contribution"><span>${control}${label}</span><small>${esc(detail)}</small>${c.participation === "optional" ? "" : `<small>${esc(c.participation)}</small>`}</label>`;
    })
    .join("");
  const summary = [
    !preview.adjustmentInput && rollLabel(null, preview.adjustment),
    preview.bonus && "Bonus " + signed(preview.bonus),
  ]
    .filter(Boolean)
    .join(" · ");
  return `<fieldset class="contributions"><legend>${preview.required ? "Choose an option" : stage.choices.every((c) => c.participation === "optional") ? "Optional bonuses" : "Contributions"}</legend>${rows}
 ${summary ? `<div aria-live="polite">${esc(summary)}</div>` : ""}</fieldset>`;
}

export function updateSelection(stage, selected, target) {
  const choice = stage.choices.find((c) => c.key === target.dataset.option);
  if (!choice || (choice.useRef && choice.useInputs?.length)) return selected;
  const next = { ...selected };
  if (choice.group) for (const c of stage.choices) if (c.group === choice.group) delete next[c.key];
  if (choice.faces ? target.value !== "" : target.checked)
    next[choice.key] = choice.faces ? Number(target.value) : true;
  else delete next[choice.key];
  stage.preview(next);
  return next;
}

export function groupsHtml(parts, names = new Map(), value = []) {
  return parts
    .map((p, i) => {
      if (p.held) return `<p>${esc(names.get(value[i]) ?? "Held")} ${esc(p.label)} · ${p.total}</p>`;
      const faces = p.dice
        .map((d) => {
          const tags = d.selections.map((s) => esc(s.name));
          const label = d.kept ? tags.join(" · ") || "Kept" : "Dropped";
          const face = d.result === d.naturalResult ? d.result : d.naturalResult + " → " + d.result;
          return `<span class="roll-face ${!d.kept ? "dropped" : tags.length ? "selected" : ""}"><b>${face}</b><small>${label}</small></span>`;
        })
        .join("");
      return `<section class="roll-group"><div class="row"><strong>${esc(p.label ?? "Roll")} · d${p.dice[0]?.faces ?? "–"}</strong><b>${p.modifier ? p.rolls.join(" + ") + " " + signed(p.modifier) + " = " : ""}${p.total}</b></div><div class="held-dice">${faces}</div></section>`;
    })
    .join("");
}

export function resultHtml(stage, names, preview) {
  const rows = [
    ...preview.entries
      .filter((c) => c.test)
      .map(
        (c) =>
          groupsHtml(c.test.parts) +
          (c.test.outcome ? "<p>" + esc(c.test.outcome.name) + "</p>" : ""),
      ),
    ...stage.history.map((h) => "<p>" + esc(h.name + " · " + h.before + " → " + h.after) + "</p>"),
    ...(preview.adjustmentInput
      ? [`<p>${esc(rollLabel(preview.adjustmentInput, preview.adjustment))}</p>`]
      : []),
    groupsHtml(stage.parts, names, preview.value),
    ...preview.entries
      .filter((c) => c.bonus || c.adjustment)
      .map((c) => "<p>" + esc(c.name + " · " + effects(c, preview.adjustmentInput)) + "</p>"),
  ];
  return (
    rows.join("") +
    (stage.outcome?.note ? "<p>" + esc(stage.outcome.note) + "</p>" : "") +
    `<div class="calculation-total">Total ${stage.outcome?.zero ? 0 : stage.parts.reduce((n, p) => n + p.total, 0) + preview.bonus}</div>`
  );
}

export function adjustmentHtml(preview, baseRef, subject, defs) {
  const { adjustmentInput: labels, adjustment, baseAdjustment, situational, entries } = preview;
  if (!labels) return "";
  const group = preview.mainGroup;
  const dice = group
    ? [
        "Roll " + group.size + "d" + group.faces,
        ...(group.filters ?? [])
          .filter((f) => (f.operation === "keep" ? f.n < group.size : f.n > 0))
          .map((f) =>
            f.n === 0
              ? f.operation + " 0"
              : f.orderBy === "result"
                ? f.operation +
                  " the " +
                  (f.n === 1 ? "" : f.n + " ") +
                  (f.descending ? "highest" : "lowest")
                : f.operation + " " + f.n,
          ),
      ].join(" · ")
    : "";
  const sources = entries.filter((c) => c.adjustment).map((c) => esc(c.name) + " " + signed(c.adjustment));
  if (situational) sources.push("Situational " + signed(situational));
  const base = baseRef
    ? `<details data-value="${esc(baseRef)}"><summary>${esc(defs[baseRef].name)} ${signed(baseAdjustment)}</summary></details>`
    : "";
  return `<section class="roll-balance" data-subject="${esc(subject)}">
 <div class="row"><strong aria-live="polite">${esc(rollLabel(labels, adjustment))}</strong>
 <button type="button" data-adjust="0" title="Reset situational changes" class="quiet" ${situational ? "" : "disabled"}>Reset</button></div>
 <div class="balance-plan">${esc(dice)}</div>
 <div class="balance-sources">${base}${sources.map((s) => "<span>" + s + "</span>").join("")}</div>
 <div class="balance-buttons"><button type="button" data-adjust="-1">${esc(labels.negative)}</button><button type="button" data-adjust="1">${esc(labels.positive)}</button></div>
 </section>`;
}
