import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { parseRolemodel } from "../src/documents.mjs";
import { withPreview } from "./browser-helpers.mjs";
await withPreview(null, async ({ page, click, field, screen, attribution, json }) => {
  async function roundTripYaml(expected) {
    const download = page.waitForEvent("download");
    await click("Export YAML");
    const file = await download;
    assert.match(file.suggestedFilename(), /\.rolemodel\.yaml$/);
    const buffer = await readFile(await file.path());
    assert.deepEqual(
      parseRolemodel(buffer.toString(), "yaml"),
      parseRolemodel(JSON.stringify(expected), "json"),
    );
    if (expected.document.kind === "ruleset") {
      await click("Remove");
      await click("Remove system");
      assert.equal(await page.locator(".system-card").count(), 0);
    } else {
      await click("Systems");
    }
    await page.locator("#import").setInputFiles({ name: "copy.yml", mimeType: "application/yaml", buffer });
    if (expected.document.kind === "ruleset")
      await page.getByRole("heading", { name: "Starfarers" }).waitFor();
    else await page.getByText("Oxygen · 5 / 6").waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
  }
  await screen("desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await screen("mobile");
  await page.locator("#import").setInputFiles("examples/invalid/unknown-core-field.json");
  await page.getByText("Could not open", { exact: false }).waitFor();
  const diagnostic = page.getByRole("alert");
  assert.match(await diagnostic.innerText(),/unknown-core-field.json:33:3/);
  assert.match(await diagnostic.innerText(), /Unknown field "unexpected"/);
  await click("Dismiss");
  assert.equal(await diagnostic.innerText(),"");
  await page.setViewportSize({ width: 1140, height: 820 });
  assert.equal(await page.locator(".system-card").count(), 0);
  await page.locator("#import").setInputFiles("tests/fixtures/starfarers.rolemodel.json");
  await page.getByRole("heading", { name: "Starfarers" }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Starfarers" }).waitFor();
  await screen("selector");
  const exporting = page.waitForEvent("download");
  await click("Export JSON");
  const bundled = JSON.parse(await readFile(await (await exporting).path()));
  assert.equal(bundled.document.kind, "ruleset");
  assert.equal(bundled.character, undefined);
  await roundTripYaml(bundled);
  await click("New character");
  await page.getByRole("heading", { name: "Join the crew" }).waitFor();
  assert.equal(await page.locator(".tile").count(), 0);
  assert.match(await attribution(), /CC0/);
  await field("voyage.job").selectOption({ label: "Scout" });
  await field("voyage.experience").fill("7");
  await field("voyage.experience").blur();
  await field("voyage.station").selectOption({ label: "Io" });
  await field("voyage.certified").check();
  await click("Systems");
  await click("Resume builder");
  assert.equal(await field("voyage.experience").inputValue(), "7");
  await screen("crew");
  await click("Continue");
  await field("name").fill("Mara");
  await click("Create character");
  await page.getByText("Oxygen · 6 / 6").waitFor();
  await click("Explain Oxygen");
  await page.locator("dialog").getByText("4 + 2 → 6").waitFor();
  await click("Close");
  await page.locator(".sheet details summary").filter({ hasText: "Scout" }).click();
  assert.equal(await page.locator(".markdown ul li").count(), 2);
  assert.equal(await page.locator(".markdown strong").innerText(), "Capacity");
  assert.equal(await page.locator(".markdown img").count(), 0);
  await click("Spacewalk");
  await click("Apply");
  await page.getByText("Oxygen · 5 / 6").waitFor();
  await screen("voyage");
  await click("View JSON");
  const crew = await json();
  assert.deepEqual(crew.character.baseValues, {
    "voyage.experience": 7,
    "voyage.station": "Io",
    "voyage.certified": true,
  });
  assert.equal(crew.character.state.values["voyage.air"], 5);
  await screen("json");
  await click("Close");
  await roundTripYaml(crew);
  await page.reload();
  await click("Remove");
  await click("Remove system");
  await page.reload();
  assert.equal(await page.locator(".system-card").count(), 0);
  await page.locator(".saved-character").click();
  await page.getByText("Oxygen · 5 / 6").waitFor();
  await click("Systems");
  await page.locator("#import").setInputFiles({
    name: "crew.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(crew)),
  });
  await click("Edit character");
  assert.equal(await field("voyage.job").inputValue(), "voyage.scout");
  await field("voyage.certified").uncheck();
  await click("Continue");
  await click("Save changes");
  assert(await page.getByRole("button", { name: "Spacewalk" }).isDisabled());
  await click("Dock");
  await click("Apply");
  await page.getByText("Oxygen · 6 / 6").waitFor();
  await click("New character");
  await page.getByRole("heading", { name: "Join the crew" }).waitFor();
  assert.equal(await field("voyage.job").inputValue(), "");
  await page.locator("#import").setInputFiles("examples/valid/minimal.rolemodel.json");
  await click("Edit character");
  await field("name").fill("Ada II");
  await click("Save changes");
  await page.getByRole("heading", { name: "Ada II" }).waitFor();
  await page.locator("#import").setInputFiles("examples/valid/throwing.rolemodel.json");
  await click("Throw · Hammer");
  await page.locator("dialog").getByText("Hammer · Throwable from Improvised Throwing").waitFor();
  await click("Close");
  await click("Unequip Hammer");
  assert.equal(await page.getByRole("button", { name: "Throw · Hammer" }).count(), 0);
  await click("Equip Hammer");
  await click("Edit character");
  await field("demo.training").uncheck();
  await click("Save changes");
  await page.getByRole("button", { name: "Unequip Hammer" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Throw · Hammer" }).count(), 0);
});
console.log("Rolemodel browser checks passed.");
