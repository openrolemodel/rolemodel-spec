import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { parseRolemodel } from "../src/documents.mjs";
import { serve } from "../prototype/server.mjs";
import { buildSite } from "../src/site.mjs";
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
      await page.locator("dialog[open]").waitFor({ state: "detached" });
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
  await page.locator("dialog[open]").waitFor({ state: "detached" });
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

// Dynamic SPA installation: published multi-version site archive, integrity rejection,
// raw GitHub-style minimal homebrew compilation in the browser, and IndexedDB persistence.
const temp = await mkdtemp(join(tmpdir(), "rolemodel-browser-remote-"));
let assetServer;
let appServer;
let browser;
try {
  const siteDir = join(temp, "site");
  const packDir = join(temp, "starfarers-pack");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(packDir, "rules"), { recursive: true });
  const baseRuleset = parseRolemodel(await readFile("tests/fixtures/starfarers.rolemodel.json", "utf8"), "json");
  await writeFile(join(packDir, "base.rolemodel.json"), JSON.stringify(baseRuleset, null, 2));
  await writeFile(
    join(packDir, "rolemodel.yaml"),
    `module: github.com/test/starfarers\nrolemodelVersion: "0.2.0"\nbase: base.rolemodel.json\nsite:\n  title: Starfarers Archive\n  summary: Published archive test.\n`,
  );
  await buildSite({ target: packDir, version: "v1.0.0", outDir: siteDir, publishedAt: "2026-12-01T00:00:00.000Z" });
  const v2Doc = structuredClone(baseRuleset);
  v2Doc.rules.sources["voyage.source"].version = "2.0";
  await writeFile(join(packDir, "base.rolemodel.json"), JSON.stringify(v2Doc, null, 2));
  await buildSite({ target: packDir, version: "v2.0.0", outDir: siteDir, publishedAt: "2026-12-10T00:00:00.000Z" });

  let tamperV2 = false;
  const rawFiles = new Map([
    [
      "/raw/test/starfarers/v1.0.0/rolemodel.yaml",
      `module: github.com/test/starfarers\nrolemodelVersion: "0.2.0"\nbase: base.rolemodel.json\n`,
    ],
    ["/raw/test/starfarers/v1.0.0/base.rolemodel.json", JSON.stringify(baseRuleset)],
    [
      "/raw/alice/space-brew/v0.1.0/rolemodel.yaml",
      `module: github.com/alice/space-brew\nrolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/starfarers@v1.0.0\nsourceRef: voyage.source\nfiles:\n  - rules/extra.yaml\n`,
    ],
    [
      "/raw/alice/space-brew/v0.1.0/rules/extra.yaml",
      `feature alice.spaceBrew.perk:\n  name: Orbital Grit\n`,
    ],
  ]);

  assetServer = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (rawFiles.has(pathname)) {
      res.setHeader("Content-Type", pathname.endsWith(".json") ? "application/json" : "text/yaml");
      return res.end(rawFiles.get(pathname));
    }
    const target = join(siteDir, pathname === "/" ? "index.html" : pathname);
    if (!target.startsWith(siteDir) || !existsSync(target)) return res.writeHead(404).end();
    let body = await readFile(target, "utf8");
    if (tamperV2 && pathname === "/v2.0.0/ruleset.rolemodel.json") body += "\n ";
    res.setHeader(
      "Content-Type",
      target.endsWith(".json") ? "application/json" : target.endsWith(".html") ? "text/html" : "text/plain",
    );
    res.end(body);
  });
  await new Promise((ok) => assetServer.listen(0, "127.0.0.1", ok));
  const assetBase = "http://127.0.0.1:" + assetServer.address().port;

  appServer = await serve(0, null, { rawBase: assetBase + "/raw/" });
  const appUrl = "http://127.0.0.1:" + appServer.address().port;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 1140, height: 820 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(3200);
  await page.goto(appUrl);

  // Catalog card appears without inflating installed .system-card count
  assert.equal(await page.locator(".system-card").count(), 0);
  assert.equal(await page.locator(".catalog-card").count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1140, height: 820 });

  // Install multi-version published site and verify IndexedDB persistence
  const input = page.getByLabel("System URL or GitHub package");
  await input.fill(assetBase + "/");
  await page.getByRole("button", { name: "Add system", exact: true }).click();
  await page.getByRole("heading", { name: "Choose a version" }).waitFor();
  await page.locator("dialog select[name=version]").selectOption("v1.0.0");
  await page.getByRole("button", { name: "Install version", exact: true }).click();
  await page.locator(".system-card").getByRole("heading", { name: "Starfarers" }).waitFor();
  await page.locator(".system-card").getByText("Installed · v1.0.0").waitFor();
  await page.reload();
  await page.locator(".system-card").getByText("Installed · v1.0.0").waitFor();

  // Verify SHA-256 tamper rejection on v2.0.0
  tamperV2 = true;
  await input.fill(assetBase + "/");
  await page.getByRole("button", { name: "Add system", exact: true }).click();
  await page.getByRole("heading", { name: "Choose a version" }).waitFor();
  await page.locator("dialog select[name=version]").selectOption("v2.0.0");
  await page.getByRole("button", { name: "Install version", exact: true }).click();
  await page.locator("dialog [role=alert]").getByText("Integrity mismatch", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  tamperV2 = false;

  // Remove v1.0.0 and install minimal raw GitHub homebrew compiled client-side
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove system", exact: true }).click();
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  assert.equal(await page.locator(".system-card").count(), 0);

  await input.fill("github.com/alice/space-brew@v0.1.0");
  await page.getByRole("button", { name: "Add system", exact: true }).click();
  await page.locator(".system-card").getByText("Installed · v0.1.0").waitFor();
  await page.reload();
  await page.locator(".system-card").getByText("Installed · v0.1.0").waitFor();
  const exporting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON", exact: true }).click();
  const installedRaw = JSON.parse(await readFile(await (await exporting).path()));
  assert.ok(installedRaw.rules.definitions["alice.spaceBrew.perk"]);

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  appServer?.close();
  assetServer?.close();
  await rm(temp, { recursive: true, force: true });
}
console.log("Rolemodel browser checks passed.");
