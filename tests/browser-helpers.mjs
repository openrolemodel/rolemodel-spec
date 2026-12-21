import { chromium } from "playwright";
import { serve } from "../prototype/server.mjs";
import assert from "node:assert/strict";
export async function withPreview(system, run) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  let server;
  try {
    server = await serve(0, system);
    const url = "http://127.0.0.1:" + server.address().port;
    const page = await browser.newPage({ viewport: { width: 1366, height: 920 } });
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.setDefaultTimeout(3200);
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const field = (name) => page.locator('[name="' + name + '"]');
    async function screen(name) {
      if (process.env.SHOTS)
        await page.screenshot({ path: process.env.SHOTS + "/" + name + ".png", fullPage: true });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.goto(url);
    const attribution = () => page.locator("footer").innerText();
    const json = async () => JSON.parse(await page.getByLabel("Raw JSON").inputValue());
    await run({ page, url, click, field, screen, attribution, json, serve });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server?.close();
  }
}
