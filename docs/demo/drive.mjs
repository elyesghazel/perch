// usage: node drive.mjs <steps.mjs> [desk|phone]
// steps.mjs exports default async (p, shot, ctx, lib) => {...}
import { chromium } from "playwright-core";
import { pathToFileURL } from "url";
import fs from "fs";
const [, , stepsFile, kind = "desk"] = process.argv;
const phone = kind === "phone";
const HI = !phone && process.env.HIRES === "1"; // desk: 2880x1800 CSS viewport + zoom 2 = 1440x900 layout in device pixels
const ctx = await chromium.launchPersistentContext("/tmp/perch-demo/rec/profile-" + kind, {
  executablePath: "/usr/bin/chromium", headless: true,
  viewport: phone ? { width: 393, height: 852 } : HI ? { width: 2880, height: 1800 } : { width: 1440, height: 900 },
  deviceScaleFactor: phone ? 3 : HI ? 1 : 2, isMobile: phone, hasTouch: phone, colorScheme: "dark" });
await ctx.addInitScript(() => { try { localStorage.setItem("perch.setup.done", "1"); } catch {} });
await ctx.addInitScript(() => { new MutationObserver(() => document.querySelectorAll("textarea,input,[contenteditable]").forEach(e => e.spellcheck = false)).observe(document, { subtree: true, childList: true }); });
// show the demo HOME as ~ (display only)
await ctx.addInitScript(() => {
  const fix = (root) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.nodeValue.includes("/tmp/perch-demo/home")) n.nodeValue = n.nodeValue.split("/tmp/perch-demo/home").join("~"); };
  new MutationObserver(ms => ms.forEach(m => { if (m.type === "characterData") fix(m.target.parentNode || m.target); else m.addedNodes.forEach(x => x.nodeType === 3 ? fix(x.parentNode) : fix(x)); })).observe(document, { subtree: true, childList: true, characterData: true });
});
// a visible cursor (desk) or tap dot (phone) for the recordings
await ctx.addInitScript((phone) => {
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div"); c.id = "__cur";
    c.style.cssText = phone
      ? "position:fixed;z-index:2147483647;pointer-events:none;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(255,255,255,.35);border:2px solid rgba(255,255,255,.8);opacity:0;transition:opacity .25s, transform .25s;left:-99px;top:-99px"
      : "position:fixed;z-index:2147483647;pointer-events:none;width:22px;height:22px;left:-99px;top:-99px;background:url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'><path d='M3 2 L3 18 L7.5 13.8 L10.6 20.5 L13.4 19.2 L10.4 12.7 L16.5 12.4 Z' fill='white' stroke='black' stroke-width='1.3' stroke-linejoin='round'/></svg>\") no-repeat";
    document.body.appendChild(c);
    const k = () => parseFloat(document.documentElement.style.zoom || "1") || 1;
    addEventListener("mousemove", e => { c.style.left = e.clientX / k() + "px"; c.style.top = e.clientY / k() + "px"; }, true);
    addEventListener("pointerdown", e => { c.style.left = e.clientX / k() + "px"; c.style.top = e.clientY / k() + "px"; if (phone) { c.style.opacity = 1; c.style.transform = "scale(.8)"; } else c.style.transform = "scale(.85)"; }, true);
    addEventListener("pointerup", () => { c.style.transform = ""; if (phone) setTimeout(() => c.style.opacity = 0, 250); }, true);
  });
}, phone);
if (HI) await ctx.addInitScript(() => { const z = () => { if (document.documentElement) document.documentElement.style.zoom = "2"; }; addEventListener("DOMContentLoaded", z); try { z(); } catch {} });
const p = ctx.pages()[0] || await ctx.newPage();
let n = 0;
const shot = async (name) => { const f = `/tmp/perch-demo/rec/shots/${kind}-${String(++n).padStart(2, "0")}-${name}.png`; await p.screenshot({ path: f }); console.log("shot", f); };
const controls = () => p.evaluate(() => [...document.querySelectorAll("button, [role=button], [role=tab], a, textarea, input, select")]
  .filter(e => e.offsetParent !== null)
  .map(e => `${e.tagName}|${e.getAttribute("aria-label") || ""}|${(e.innerText || e.placeholder || "").slice(0, 50).replace(/\n/g, " ")}`).join("\n"));
// screencast: frames + timestamps -> clips/<name>/
let cdp, rec;
const startRec = async (name) => {
  const dir = `/tmp/perch-demo/rec/clips/${name}`; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  cdp = cdp || await ctx.newCDPSession(p);
  rec = { dir, i: 0, list: [] };
  cdp.removeAllListeners("Page.screencastFrame");
  cdp.on("Page.screencastFrame", async (f) => {
    if (!rec) return;
    const file = `${rec.dir}/${String(rec.i++).padStart(5, "0")}.jpg`;
    fs.writeFileSync(file, Buffer.from(f.data, "base64")); rec.list.push([file, f.metadata.timestamp]);
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const vp = p.viewportSize(); const s = phone ? 3 : 2;
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: vp.width * s, maxHeight: vp.height * s, everyNthFrame: 1 });
  console.log("rec start", name);
};
const stopRec = async () => {
  await p.waitForTimeout(300);
  await cdp.send("Page.stopScreencast"); const r = rec; rec = null;
  const end = Date.now() / 1000; let txt = "";
  r.list.forEach(([f, t], k) => { const next = k + 1 < r.list.length ? r.list[k + 1][1] : t + 0.3; txt += `file '${f}'\nduration ${Math.max(0.001, next - t).toFixed(4)}\n`; });
  txt += `file '${r.list[r.list.length - 1][0]}'\n`;
  fs.writeFileSync(`${r.dir}/list.txt`, txt); console.log("rec stop", r.dir, r.list.length, "frames");
};
// smooth mouse to an element, then click
let mx = 700, my = 450;
const moveTo = async (loc, steps = 25) => { const b = await loc.boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
  for (let i = 1; i <= steps; i++) { const t = i / steps, e = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; await p.mouse.move(mx + (x - mx) * e, my + (y - my) * e); await p.waitForTimeout(16); }
  mx = x; my = y; };
const click = async (loc, pause = 250) => { if (phone) { await loc.tap(); } else { await moveTo(loc); await p.waitForTimeout(pause); await loc.click(); } };
const steps = (await import(pathToFileURL(stepsFile).href)).default;
try { await steps(p, shot, ctx, { controls, startRec, stopRec, moveTo, click }); } catch (e) { console.log("ERR", e.message.split("\n")[0]); await shot("error"); if (rec) await stopRec(); }
await ctx.close();
