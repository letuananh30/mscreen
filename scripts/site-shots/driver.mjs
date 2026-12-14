// Drives a headless Chrome over the DevTools protocol and saves screenshots. No dependencies (Node 22+).
// Usage: node driver.mjs <chrome.exe> <profile dir> <out dir> <scenario.mjs>
import { spawn } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const USAGE = "Usage: node driver.mjs <chrome.exe> <profile dir> <out dir> <scenario.mjs>";
const HERE = dirname(fileURLToPath(import.meta.url));
const BROWSERS = /^(chrome|msedge|chromium|chromium-browser|google-chrome)(\.exe)?$/i;

function fail(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  if (argv.length !== 4 || argv.some((a) => !a)) fail("Expected exactly four arguments.");
  const [chrome, profile, out, scenario] = argv.map((a) => resolve(a));
  if (!BROWSERS.test(basename(chrome)) || !isFile(chrome)) fail(`Not a Chrome or Edge executable: ${chrome}`);
  const inHere = relative(HERE, scenario);
  if (inHere.startsWith("..") || isAbsolute(inHere) || !scenario.endsWith(".mjs") || !isFile(scenario)) {
    fail(`The scenario must be a .mjs file in ${HERE}: ${scenario}`);
  }
  return { chromePath: chrome, profileDir: profile, outDir: out, scenarioPath: scenario };
}

const { chromePath, profileDir, outDir, scenarioPath } = parseArgs(process.argv.slice(2));
const PORT = 9333;
mkdirSync(outDir, { recursive: true });

const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--mute-audio",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForChrome() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("Chrome did not start");
}

async function openPage() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" });
  const target = await r.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`${msg.error.message}`));
      else res(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method).splice(0)) fn(msg.params);
    }
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const once = (method) =>
    new Promise((res) => {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(res);
    });

  await send("Page.enable");
  await send("Runtime.enable");

  const page = {
    send,
    sleep,
    async size(width, height, scale = 2) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    },
    async goto(url, settle = 900) {
      const loaded = once("Page.loadEventFired");
      await send("Page.navigate", { url });
      await Promise.race([loaded, sleep(8000)]);
      await sleep(settle);
    },
    async eval(expression) {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async rect(selector) {
      return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
        const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    },
    async mouse(type, x, y, extra = {}) {
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
    },
    async move(x, y) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    },
    async clickAt(x, y, extra = {}) {
      await page.move(x, y);
      await page.mouse("mousePressed", x, y, extra);
      await page.mouse("mouseReleased", x, y, extra);
      await sleep(150);
    },
    async click(selector, extra = {}) {
      const r = await page.rect(selector);
      if (!r) throw new Error(`No element for ${selector}`);
      await page.clickAt(r.x + r.width / 2, r.y + r.height / 2, extra);
    },
    async drag(x1, y1, x2, y2, steps = 12) {
      await page.move(x1, y1);
      await page.mouse("mousePressed", x1, y1);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, button: "left", buttons: 1 });
        await sleep(15);
      }
      await page.mouse("mouseReleased", x2, y2);
      await sleep(150);
    },
    async type(text) {
      await send("Input.insertText", { text });
      await sleep(100);
    },
    async key(key, code = key, keyCode = 0) {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      await sleep(100);
    },
    // For a window that is see-through around its shape: no page background, so the PNG keeps its transparency.
    async seeThrough() {
      await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
      await page.eval(`(() => { for (const e of [document.documentElement, document.body, document.getElementById("root")]) if (e) e.style.background = "transparent"; })()`);
      await sleep(200);
    },
    async shot(name, clip) {
      const params = { format: "png", captureBeyondViewport: false };
      if (clip) params.clip = { ...clip, scale: 1 };
      const r = await send("Page.captureScreenshot", params);
      const file = join(outDir, `${name}.png`);
      writeFileSync(file, Buffer.from(r.data, "base64"));
      console.log(`saved ${name}.png`);
    },
  };
  return page;
}

let code = 0;
try {
  await waitForChrome();
  const page = await openPage();
  const scenario = (await import(pathToFileURL(scenarioPath).href)).default;
  await scenario(page);
  await page.send("Browser.close").catch(() => {});
} catch (e) {
  console.error("FAILED:", e.message);
  code = 1;
} finally {
  await sleep(300);
  chrome.kill();
}
process.exit(code);
