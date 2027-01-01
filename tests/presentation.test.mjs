import test from "node:test";
import assert from "node:assert/strict";
import { compileModule } from "../src/authoring.mjs";
import { compose } from "../src/library.mjs";
import { resolve } from "../src/resolver.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { presentationKey, resolveViews, selectView, validatePresentation } from "../src/presentation.mjs";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

const source = `sourceRef: dusk.source
namespace: dusk
using:
  dusk: [magic, flare]
view Quick:
  name: Quick sheet
  default: true
  sections:
    - id: magic
      name: Magic
      components:
        - { id: slots, type: resource, resourceRef: magic }
        - { id: cast, type: action, actionRef: flare }
view Simple:
  name: Simple
  sections:
    - id: actions
      name: Actions
      components:
        - { id: spells, type: actions, protocolRef: dusk.cast }
`;
const extension = (id, order = 0) => `sourceRef: dusk.source
extension brew.${id}:
  extendsRef: dusk.Quick
  order: ${order}
  insert:
    section: magic
    after: slots
    component: { id: ${id}, type: value, valueRef: dusk.will }
`;
const rows = doc => selectView(resolveViews(doc,resolve(doc))).selected.sections[0].rows;

test("Views remain optional, portable, and separate from character state and rule resolution", () => {
  assert.equal(resolveViews(mage, resolve(mage)),undefined);
  const doc = compileModule(mage,source);
  assert.deepEqual(doc.rules.definitions, mage.rules.definitions);
  assert.deepEqual(resolve(doc),resolve(mage));
  const snapshot = structuredClone(doc);
  const profile = resolveViews(doc, resolve(doc));
  assert.equal(selectView(profile).selected.id,"dusk.Quick");
  assert.equal(selectView(profile,"gone").selected.id,"dusk.Quick");
  assert.equal(selectView(profile,"generated").selected.id,"dusk.Quick");
  assert.deepEqual(selectView(profile).choices.map(v=>v.id),["dusk.Quick","dusk.Simple"]);
  assert.equal(selectView(undefined).selected.id,"generated");
  assert.equal(selectView(profile,"dusk.Simple").selected.sections[0].rows[0].actionRef,"dusk.flare");
  assert.equal(rows(doc)[0].value,2);
  assert.equal(rows(doc)[1].subject,doc.document.id);
  assert.deepEqual(doc,snapshot);
  for (const format of ["json","yaml"]) {
    const saved = parseRolemodel(stringifyRolemodel(doc,format),format);
    assert.deepEqual(resolveViews(saved,resolve(saved)),profile);
  }
});

test("Pack composition deduplicates shared views and orders inserts independently of import order", () => {
  const base = compileModule(mage,source);
  const pack = text => {
    const doc = structuredClone(base);
    delete doc.character;
    doc.document.kind = "ruleset";
    return compileModule(doc,text);
  };
  const first = pack(extension("Zeta",-1)+extension("Beta").replace("sourceRef: dusk.source\n",""));
  const second = pack(extension("Alpha"));
  const left = compose(compose(base,first),second);
  const right = compose(compose(base,second),first);
  assert.deepEqual(rows(left),rows(right));
  assert.deepEqual(rows(left).map(r=>r.componentId),["slots","Zeta","Alpha","Beta","cast"]);
  assert.deepEqual(rows(compose(left,first)),rows(left));
  assert.equal(rows(base).length,2);
  assert.throws(()=>compose(left, pack(extension("Alpha",2))),/Conflicting revisions/);
});

test("Authoring rejects conflicting IDs, missing anchors, wrong references, and ambiguous defaults", () => {
  const doc=compileModule(mage,source);
  for (const [text,reason] of [
    [extension("slots"),/duplicate component/],
    [extension("Bonus").replace("after: slots","before: gone"),/unknown component/],
    [extension("Bonus").replace("section: magic","section: missing"),/unknown section/],
    [extension("Bonus").replace("dusk.Quick","dusk.Missing"),/unknown view/],
    [extension("Bonus").replace("dusk.will","dusk.flare"),/invalid valueRef/],
    [extension("Bonus").replace("dusk.source","brew.missing"),/unknown source/],
    [extension("Bonus").replace("after: slots","before: slots\n    after: cast"),/both before and after/],
  ]) assert.throws(()=>compileModule(doc,text),reason);
  assert.throws(()=>compileModule(mage,source.replace("name: Simple","name: Simple\n  default: true")),/Multiple default/);
});

test("An unsupported imported view falls back without executing content or changing the document", () => {
  const doc=compileModule(mage,source);
  const component = doc.rules.extensions[presentationKey].views["dusk.Quick"].sections[0].components[0];
  component.type = "futureWidget";
  assert.throws(()=>validatePresentation(doc),/Invalid presentation/);
  const loaded = parseRolemodel(stringifyRolemodel(doc,"json"),"json");
  const result=resolve(loaded);
  const selection=selectView(resolveViews(loaded,result),"dusk.Quick");
  assert.equal(selection.selected.id,"generated");
  assert.match(selection.diagnostic,/Invalid presentation/);
  assert.deepEqual(result,resolve(mage));
});
