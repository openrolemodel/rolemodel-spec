// Optional, read-only profile. The mechanical resolver never imports this module.
import schema from "../schema/presentation.schema.json" with { type: "json" };
import { ajv } from "./schema.mjs";
import { protocolsOf } from "./protocols.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { CompilationError } from "./diagnostics.mjs";

export const presentationKey = "org.openrolemodel.presentation";
const valid = ajv.compile(schema);
const kinds = { valueRef: "value", resourceRef: "resource", actionRef: "capability",
  queryRef: "query", protocolRef: "protocol", whenActiveRef: null };

function fail(message) {
  throw new CompilationError([{ code: "presentation.invalid", message }]);
}

// Compile against base anchors only. Sorting the insertions before expanding
// each gap makes the result independent of package and file order.
function layouts(doc, defs) {
  const profile = doc.rules.extensions?.[presentationKey];
  if (profile === undefined) return [];
  if (!valid(profile)) {
    const issue = valid.errors.find(e => e.keyword !== "const" && e.keyword !== "required") ?? valid.errors[0];
    fail("Invalid presentation " + issue.instancePath + " " + issue.message);
  }
  defs ??= flattenDefinitions(doc.rules.definitions).definitions;
  const { views, extensions } = profile;
  const check = (id, item) => {
    if (item.sourceRef && !Object.hasOwn(doc.rules.sources, item.sourceRef))
      fail(id + " has unknown source " + item.sourceRef);
    for (const [key,kind] of Object.entries(kinds)) {
      const ref = item[key];
      if (ref && (!defs[ref] || (kind && defs[ref].kind !== kind)))
        fail(id + " has invalid " + key + " " + ref);
    }
  };
  const sorted = Object.keys(extensions).sort().sort((a,b) => (extensions[a].order ?? 0) - (extensions[b].order ?? 0));
  for (const id of sorted) {
    const ext = extensions[id];
    check(id, ext);
    if (views[id]) fail("Duplicate presentation ID " + id);
    const target = views[ext.extendsRef];
    if (!target) fail(id + " targets unknown view " + ext.extendsRef);
    if (!target.sections.some(s => s.id === ext.insert.section))
      fail(id + " targets unknown section " + ext.insert.section);
  }
  if (Object.values(views).filter(v => v.default).length > 1) fail("Multiple default views");
  return Object.keys(views).sort().map(id => {
    const view = views[id];
    check(id,view);
    const sections = new Set();
    const layout = view.sections.map(section => {
      if (sections.has(section.id)) fail(id + " has duplicate section " + section.id);
      sections.add(section.id);
      const base = section.components;
      const seen = new Set();
      const register = component => {
        if (seen.has(component.id)) fail(id + "." + section.id + " has duplicate component " + component.id);
        seen.add(component.id);
        check(id + "." + component.id,component);
      };
      base.forEach(register);
      const gaps = Array.from({length: base.length + 1}, () => []);
      for (const key of sorted) {
        const { extendsRef, insert, whenActiveRef } = extensions[key];
        if (extendsRef !== id || insert.section !== section.id) continue;
        register(insert.component);
        if (insert.before && insert.after) fail(key + " cannot use both before and after");
        const anchor = insert.before ?? insert.after;
        const position = anchor ? base.findIndex(c => c.id === anchor) : base.length;
        if (position < 0) fail(key + " targets unknown component " + anchor);
        gaps[position + Number(!!insert.after)].push({component:insert.component,whenActiveRef});
      }
      return {id: section.id, name: section.name,
        components: gaps.flatMap((gap,i) => base[i] ? [...gap,{component:base[i]}] : gap)};
    });
    return {id, name:view.name, default:view.default, includeGenerated:view.includeGenerated, sections:layout};
  });
}

export function validatePresentation(doc) {
  layouts(doc);
  return doc;
}

// Path segments are literal own keys. No expressions, method calls or templates.
function read(data, path) {
  for (const key of path) {
    if (!data || typeof data !== "object" || !Object.hasOwn(data,key)) return;
    data = data[key];
  }
  return data;
}

function facts(data, fields = []) {
  return fields.flatMap(({label,path}) => {
    const value = read(data,path);
    return ["number","string","boolean"].includes(typeof value) ? [{label,value}] : [];
  });
}

function project(c, doc, root, defs) {
  if (c.whenNonempty && !read(root,c.whenNonempty)?.length) return [];
  const ref = c.resourceRef ?? c.valueRef ?? c.queryRef ?? c.actionRef;
  const label = c.label ?? defs[ref]?.name;
  const rows = [];
  switch(c.type) {
    case "value":
      if (Object.hasOwn(root.values,ref)) rows.push({label,value:root.values[ref]});
      break;
    case "property": {
      const property = root.capabilities[ref]?.properties?.[c.property];
      if (property) rows.push({label:c.label ?? defs[property.ref]?.name ?? c.property, value:property.value});
      break;
    }
    case "query":
      for (const id of root.queries[ref] ?? []) rows.push({label,value:defs[id].name});
      break;
    case "effects":
      for (const [id,remaining] of Object.entries(root.effects))
        rows.push({label:defs[id].name,value:remaining || "Active"});
      break;
    case "resource":
    case "resourceBreakdown": {
      const pool = root.resources[defs[ref].resource.currentValueRef];
      if (!pool) break;
      rows.push({label, value:pool.current, maximum:pool.maximum, resourceRef:ref,
        ...(pool.dice?.length && {dice:pool.dice.map(d=>d.result)}),
        ...(pool.items?.length && {items:[...pool.items]})});
      rows.push(...facts(root,c.fields));
      const entries = c.entries && read(root,c.entries.path);
      if (Array.isArray(entries)) for (const entry of entries) {
        const source = read(entry,[c.entries.labelRef]);
        if (typeof source !== "string" || !Object.hasOwn(defs,source)) continue;
        const fields = facts(entry,c.entries.fields);
        if (fields.length) rows.push({label:defs[source].name, value:fields.map(f=>f.label+" "+f.value).join(" · ")});
      }
      break;
    }
    case "actions":
    case "action":
      for (const actor of [root,...Object.values(root.instances ?? {})]) {
        for (const [id,cap] of Object.entries(actor.capabilities)) {
          if (c.type === "action" ? id !== ref :
            defs[id].presentation?.hidden || !(actor.conformances[id]?.[c.protocolRef] || protocolsOf(defs[id],defs).has(c.protocolRef))) continue;
          const item = doc.character.build.instances?.[actor.subject];
          const name = (c.type === "action" && c.label) || defs[id].name;
          rows.push({label:item ? name+" · "+defs[item.definitionRef].name : name,
            actionRef:id, subject:actor.subject, available:!!cap.available, reasons:cap.reasons});
        }
      }
      break;
  }
  return rows.map(row => ({...row,componentId:c.id}));
}

// A profile failure on an imported document must never prevent ordinary play.
export function resolveViews(doc, root, defs) {
  if (!Object.hasOwn(doc.rules.extensions ?? {}, presentationKey)) return;
  try {
    defs ??= flattenDefinitions(doc.rules.definitions).definitions;
    const active = ref => !ref || root.active.includes(ref);
    const views = layouts(doc,defs).map(view => ({
      ...view,
      sections: view.sections.flatMap(({id,name,components}) => {
        const rows = components.flatMap(({component,whenActiveRef}) =>
          active(whenActiveRef) && active(component.whenActiveRef) ? project(component,doc,root,defs) : []);
        return rows.length ? [{id,name,rows}] : [];
      })
    }));
    return {views};
  } catch (error) {
    if (!(error instanceof CompilationError)) throw error;
    return {views:[],diagnostic:error.message};
  }
}

export function selectView(profile, preferred) {
  const views = profile?.views ?? [];
  const generated = {id:"generated",name:"Generated sheet",includeGenerated:true,sections:[]};
  const choices = views.length ? [...views] : [generated];
  const selected = choices.find(v=>v.id === preferred) ?? views.find(v=>v.default) ?? choices[0];
  return {choices,selected,diagnostic:profile?.diagnostic};
}
