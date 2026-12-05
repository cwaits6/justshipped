// SPDX-License-Identifier: Apache-2.0
// Renders card.html to assets/img/og.png. Needs Playwright: npx -y playwright@1 install chromium,
// then run from a folder where playwright is installed: node website/og/render.mjs
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const card = new URL("./card.html", import.meta.url);
const out = fileURLToPath(new URL("../assets/img/og.png", import.meta.url));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(card.href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out });
await browser.close();
console.log(`wrote ${out}`);
