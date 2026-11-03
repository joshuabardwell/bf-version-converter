// Browser parity: the built app, in headless Chromium, converts each case exactly like the Python engine.
//   PARITY_CASES=<cases.json> npm run test:browser       (cases come from the private pipeline)
// Each case: {name, text, to, mode, expected, attention}; the test sets the Output toggle to `mode`. The app is served from dist/ by `vite preview`,
// loads Pyodide from the CDN and the bundle from public/engine, and the test reads what Copy writes.
// Explorer cases ({explorer: true, hop, entity, mode, expected: [lines per example]}) open the map
// explorer at #maps/<hop>/<entity> and read each example's converted column.
// A case waits for the engine to go idle (every conversion sent to the worker since the paste has been
// answered; a shim on Worker counts them), then reads what Copy writes. A mismatch, a missing result or
// a timeout fails that one case and the run goes on; two engine timeouts in a row end it.
import { readFileSync } from "node:fs";
import { preview } from "vite";
import { chromium } from "playwright";

const cases = JSON.parse(readFileSync(process.env.PARITY_CASES, "utf-8"));
const server = await preview({ preview: { port: 4179, strictPort: true } });
const url = "http://localhost:4179/bf-version-converter/";
const browser = await chromium.launch();
const ENGINE_TIMEOUT = 60_000;
let failed = 0;

const secs = (t) => `${((Date.now() - t) / 1000).toFixed(1)} s`;
const firstLine = (e) => String(e?.message ?? e).split("\n")[0];
/** Where `got` first differs from `want`, line by line. */
function firstDiff(got, want) {
  const g = (got ?? "").split("\n"), e = want.split("\n");
  const i = e.findIndex((l, k) => l !== g[k]);
  const k = i < 0 ? e.length : i;  // -1: want is a prefix of got
  return `first difference at line ${k + 1}:\n   want: ${e[k] ?? "<end>"}\n   got:  ${g[k] ?? "<end>"}`;
}

try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__copied = null;
    navigator.clipboard.writeText = async (t) => { window.__copied = t; };
    // the engine's worker traffic: the id of the last conversion sent, of the last one answered,
    // and the message when that answer was an error (protocol.ts: ToWorker / FromWorker)
    window.__bf = { sent: 0, done: 0, error: null };
    const Base = window.Worker;
    window.Worker = class extends Base {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", (ev) => {
          const m = ev.data;
          if (m && (m.type === "result" || m.type === "error") && m.id !== undefined) {
            window.__bf.done = Math.max(window.__bf.done, m.id);
            window.__bf.error = m.type === "error" ? m.message : null;
          }
        });
      }
      postMessage(m, ...rest) {
        if (m && m.type === "convert") window.__bf.sent = Math.max(window.__bf.sent, m.id);
        return super.postMessage(m, ...rest);
      }
    };
  });
  const sent = () => page.evaluate(() => window.__bf.sent);
  // wait until a conversion sent after `since` has been answered and nothing newer is in flight
  const idle = async (since) => {
    try {
      await page.waitForFunction((s) => window.__bf.sent > s && window.__bf.done === window.__bf.sent, since,
                                 { timeout: ENGINE_TIMEOUT, polling: 50 });
    } catch {
      throw Object.assign(new Error(`engine gave no answer in ${ENGINE_TIMEOUT / 1000} s`), { hung: true });
    }
  };

  await page.goto(url);
  const t0 = Date.now();
  await page.getByText("Converts as you paste").waitFor({ timeout: 120_000 });
  console.log(`engine ready in ${secs(t0)}`);
  const conv = cases.filter((x) => !x.explorer);
  let hung = 0;
  for (const [k, c] of conv.entries()) {
    const t1 = Date.now();
    try {
      await page.evaluate(() => { window.__copied = null; });
      if (await page.getByRole("button", { name: "edit or paste again" }).isVisible().catch(() => false))
        await page.getByRole("button", { name: "edit or paste again" }).click();
      const s = await sent();
      const box = page.getByLabel("Your Betaflight CLI text");
      await box.fill("");  // so the paste below always starts a conversion (the same text again would not)
      await page.locator("#to").selectOption(c.to);
      await box.fill(c.text);
      await idle(s);
      const seg = page.getByRole("group", { name: "Output" })
        .getByRole("button", { name: c.mode === "verbose" ? "Verbose" : "Minimal" });
      if (await seg.isVisible().catch(() => false) && (await seg.getAttribute("aria-pressed")) !== "true") {
        const s2 = await sent();
        await seg.click();
        await idle(s2);
      }
      const err = await page.evaluate(() => window.__bf.error);
      if (err) throw new Error(`engine error: ${err.trim().split("\n").pop()}`);
      // the Copy button reads "Copied" for 2 s after a click, which the next case of the same dump can land inside
      const copy = page.getByRole("button", { name: /^(Copy \d+ lines?|Copied)$/ }).first();
      await copy.waitFor({ timeout: 5_000 }).catch(() => { throw new Error("no converted result (no Copy button)"); });
      let got = null;
      for (let i = 0; i < 10; i++) {  // the page may be a render behind the engine's answer
        await copy.click({ timeout: 5_000 });
        got = await page.evaluate(() => window.__copied);
        if (got === c.expected) break;
        await page.waitForTimeout(100);
      }
      const ok = got === c.expected;
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"} ${c.name} (${secs(t1)})`);
      if (!ok) console.log(`   ${firstDiff(got, c.expected)}`);
      hung = 0;
    } catch (e) {
      failed++;
      console.log(`FAIL ${c.name} (${secs(t1)}): ${firstLine(e)}`);
      hung = e.hung ? hung + 1 : 0;
      if (hung >= 2) {
        console.log(`the engine stopped answering: ${conv.length - k - 1} case(s) not run`);
        failed += conv.length - k - 1;
        break;
      }
    }
    await page.keyboard.press("Escape").catch(() => {});
    await page.locator("body").click({ position: { x: 5, y: 5 }, timeout: 5_000 }).catch(() => {});
  }
  const ex = cases.filter((x) => x.explorer);
  let exFailed = 0;
  const t2 = Date.now();
  for (const c of ex) {
    try {
      await page.evaluate((h) => { location.hash = h; }, `#maps/${c.hop}/${c.entity}`);
      const seg = page.getByRole("group", { name: "Output" })
        .getByRole("button", { name: c.mode === "verbose" ? "Verbose" : "Minimal" });
      if ((await seg.getAttribute("aria-pressed", { timeout: 10_000 })) !== "true") await seg.click();
      const card = page.locator(".edetail-card");
      let got = null;
      // the examples, then "Try your own line": wait until every one has converted (for this mode)
      for (let i = 0; i < 200; i++) {
        got = await card.evaluate((el, h) => {
          if (!el.querySelector("h2") || location.hash !== h) return null;
          const exs = [...el.querySelectorAll(".example")];
          if (exs.some((x) => x.querySelector(".loading"))) return null;
          // lines of the converted text: a numbered right cell (a row that writes nothing has none)
          return exs.map((x) => [...x.querySelectorAll(".grid > .t.right")]
            .filter((t) => t.previousElementSibling?.textContent).map((t) => t.textContent));
        }, `#maps/${c.hop}/${c.entity}`).catch(() => null);
        if (got && got.length === c.expected.length + 1 && JSON.stringify(got.slice(0, -1)) === JSON.stringify(c.expected)) break;
        await page.waitForTimeout(50);
      }
      const ok = !!got && JSON.stringify(got.slice(0, -1)) === JSON.stringify(c.expected);
      if (!ok) {
        exFailed++;
        console.log(`FAIL ${c.name}
   want: ${JSON.stringify(c.expected).slice(0, 400)}
   got:  ${JSON.stringify(got).slice(0, 400)}`);
      }
    } catch (e) {
      exFailed++;
      console.log(`FAIL ${c.name}: ${firstLine(e)}`);
    }
  }
  if (ex.length) console.log(`explorer: ${ex.length - exFailed}/${ex.length} PASS (${secs(t2)})`);
  failed += exFailed;
  if (process.env.SCREENSHOT) {
    await page.evaluate(() => { location.hash = "#maps/4.5-2025.12/set:motor_idle"; });
    await page.waitForTimeout(1500);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: process.env.SCREENSHOT, fullPage: true });
  }
  if (errors.length) { failed++; console.log("page errors:", errors); }
} finally {
  await browser.close();
  server.httpServer.close();
}
console.log(failed ? `${failed} FAILED` : `all ${cases.length} PASS`);
process.exit(failed ? 1 : 0);
