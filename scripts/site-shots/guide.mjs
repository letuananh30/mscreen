// The pictures on the project page (docs/), taken from the real UI running on its sample data.
//
//   npm run dev                                   (in another terminal: the UI on http://localhost:1420)
//   node scripts/site-shots/driver.mjs "<chrome.exe>" "<empty profile dir>" "<out dir>" scripts/site-shots/guide.mjs
//
// Each PNG then becomes docs/img/<name>.webp, lossless:
//   ffmpeg -i <name>.png -c:v libwebp -lossless 1 -compression_level 6 docs/img/<name>.webp
// ONLY=capture,video limits a run to those pictures.
// docs/img/scroll.webp is not taken here: it is a real scrolling capture, by mscreen on Windows, of
// scripts/site-shots/scroll-sample.html open in a Chrome window, saved the same way as a webp.
// After changing docs/index.html, rebuild its stylesheet with `npm run site:css`.
// The page shows the light theme; the sample data asks for it with ?theme=light.
const BASE = "http://localhost:1420/?theme=light";
const fresh = async (page, route, w, h, settle = 900) => {
  await page.goto("about:blank", 80);
  await page.size(w, h, 2);
  await page.goto(`${BASE}#/${route}`, settle);
};
const byLabel = (re) => `(() => { const b = [...document.querySelectorAll("button")].find(b => ${re}.test((b.title || "") + " " + (b.getAttribute("aria-label") || "") + " " + (b.textContent || "")));
  if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height, left: r.x, top: r.y }; })()`;
const byText = (text) => `(() => { const b = [...document.querySelectorAll("button")].find(b => (b.textContent || "").trim() === ${JSON.stringify(text)});
  if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
const pressText = async (page, text) => {
  const p = await page.eval(byText(text));
  if (!p) throw new Error(`no button "${text}"`);
  await page.clickAt(p.x, p.y);
};
const pressLabel = async (page, re, extra) => {
  const p = await page.eval(byLabel(re));
  if (!p) throw new Error(`no button ${re}`);
  await page.clickAt(p.x, p.y, extra);
  return p;
};
const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const step = async (name, fn) => {
  if (only.length && !only.includes(name)) return;
  try {
    await fn();
  } catch (e) {
    console.log(`SKIPPED ${name}: ${e.message}`);
  }
};

export default async function (page) {
  // 1. The library.
  await step("library", async () => {
    await fresh(page, "library", 1100, 720);
    await page.shot("library");
  });

  // 2. Choosing where captures go.
  await step("ticket", async () => {
    await fresh(page, "library", 1100, 720);
    await page.click('input[value="AX-1234"]');
    await page.sleep(400);
    await page.shot("ticket");
  });

  // 3. Dragging an area on the frozen screen.
  await step("capture", async () => {
    await page.goto("about:blank", 80);
    await page.size(1280, 800, 1);
    await page.goto(`${BASE}#/overlay`, 1200);
    const x1 = 258, y1 = 58, x2 = 1262, y2 = 486;
    await page.move(x1, y1);
    await page.mouse("mousePressed", x1, y1);
    for (let i = 1; i <= 16; i++) {
      const t = i / 16;
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, button: "left", buttons: 1 });
      await page.sleep(20);
    }
    await page.sleep(300);
    await page.shot("capture");
    await page.mouse("mouseReleased", x2, y2);
    await page.sleep(1200);
  });

  // 4. Marking up in the editor.
  await step("editor", async () => {
    await fresh(page, "library", 1280, 840);
    const card = await page.eval(byLabel("/Customer Por/"));
    await page.clickAt(card.x, card.y, { clickCount: 2 });
    await page.sleep(1500);
    const stage = await page.rect("canvas");
    // The 1600x1000 sample sits centred in the stage; work in image coordinates.
    const img = await page.eval(`(() => { const s = document.querySelector("canvas").getBoundingClientRect(); const z = Math.min((s.width - 40) / 1600, (s.height - 40) / 1000);
      const pct = [...document.querySelectorAll("button, span, div")].map(e => e.textContent || "").find(t => /^\\d+%$/.test(t.trim()));
      const zoom = pct ? parseInt(pct) / 100 : z; return { zoom, x: s.x + (s.width - 1600 * zoom) / 2, y: s.y + (s.height - 1000 * zoom) / 2 }; })()`);
    const P = (ix, iy) => [img.x + ix * img.zoom, img.y + iy * img.zoom];
    const dragImg = async (a, b) => page.drag(...P(...a), ...P(...b));

    // A box around the error message.
    await pressLabel(page, "/Rectangle \\(R\\)/");
    await dragImg([262, 62], [1578, 132]);
    // An arrow to the first failing row.
    await pressLabel(page, "/Arrow \\(A\\)/");
    await dragImg([1330, 420], [1268, 286]);
    // Steps on the two failing rows.
    await pressLabel(page, "/Step number \\(S\\)/");
    await page.clickAt(...P(1120, 274));
    await page.clickAt(...P(1120, 406));
    // Personal data hidden for good.
    await pressLabel(page, "/Redact/");
    await dragImg([584, 214], [760, 462]);
    await dragImg([884, 214], [1010, 462]);
    // Back to the pointer, nothing selected.
    await pressLabel(page, "/Select \\(V\\)/");
    await page.clickAt(...P(800, 800));
    await page.sleep(300);
    await page.move(...P(800, 900));
    await page.shot("editor");
  });

  // The same editor used for a user guide: numbered steps, a box, a highlight and a note, no bug.
  await step("docs", async () => {
    await fresh(page, "library", 1280, 840);
    const card = await page.eval(byLabel("/Customer Por/"));
    await page.clickAt(card.x, card.y, { clickCount: 2 });
    await page.sleep(1500);
    const img = await page.eval(`(() => { const s = document.querySelector("canvas").getBoundingClientRect(); const z = Math.min((s.width - 40) / 1600, (s.height - 40) / 1000);
      const pct = [...document.querySelectorAll("button, span, div")].map(e => e.textContent || "").find(t => /^\\d+%$/.test(t.trim()));
      const zoom = pct ? parseInt(pct) / 100 : z; return { zoom, x: s.x + (s.width - 1600 * zoom) / 2, y: s.y + (s.height - 1000 * zoom) / 2 }; })()`);
    const P = (ix, iy) => [img.x + ix * img.zoom, img.y + iy * img.zoom];
    const dragImg = async (a, b) => page.drag(...P(...a), ...P(...b));

    // Step 1: the Users item in the menu, boxed.
    await pressLabel(page, "/Rectangle \\(R\\)/");
    await dragImg([12, 110], [120, 146]);
    await pressLabel(page, "/Step number \\(S\\)/");
    await page.clickAt(...P(150, 128));
    // Step 2: the person to open, highlighted.
    await page.clickAt(...P(254, 230));
    await pressLabel(page, "/Highlight \\(H\\)/");
    await dragImg([280, 212], [1560, 248]);
    // Step 3: the status to check, circled.
    await pressLabel(page, "/Ellipse \\(E\\)/");
    await dragImg([1170, 212], [1280, 250]);
    await pressLabel(page, "/Step number \\(S\\)/");
    await page.clickAt(...P(1310, 230));
    await pressLabel(page, "/Select \\(V\\)/");
    await page.clickAt(...P(1200, 850));
    await page.sleep(300);
    await page.move(...P(1200, 950));
    await page.shot("docs");
  });

  // 5. A selected capture and what can be done with it.
  await step("share", async () => {
    await fresh(page, "library", 1100, 720);
    const card = await page.eval(byLabel("/Customer Por/"));
    await page.clickAt(card.x, card.y);
    await page.sleep(400);
    await pressText(page, "Export as");
    await page.sleep(700);
    await page.shot("export");
  });

  // 6. Recording: the countdown, then the bar.
  await step("countdown", async () => {
    // The countdown window is a 200 px circle over the area; the rest of it is see-through.
    await fresh(page, "countdown?s=3&mic=0&sys=1&t=AX-1234", 200, 200, 500);
    await page.seeThrough();
    await page.shot("countdown");
  });
  await step("recorder", async () => {
    await fresh(page, "recorder?mb=3.2", 460, 46, 800);
    await page.seeThrough();
    await page.shot("recorder");
  });

  // 7. Cutting a recording.
  await step("video", async () => {
    await fresh(page, "library", 1100, 760);
    const open = async () => {
      const card = await page.eval(byLabel("/Screen rec/"));
      await page.clickAt(card.x, card.y, { clickCount: 2 });
    };
    // The sample recording is made on the first request for it and takes six seconds; open it twice.
    await open();
    await page.sleep(8500);
    await page.eval(`location.hash = "#/library"`);
    await page.sleep(900);
    await open();
    for (let i = 0; i < 30; i++) {
      const ready = await page.eval(`(() => { const v = document.querySelector("video"); return v ? v.readyState : 0; })()`);
      if (ready >= 2) break;
      await page.sleep(500);
    }
    await page.sleep(1500);
    const track = await page.rect(".timeline");
    if (track) {
      const y = track.y + track.height / 2;
      await page.drag(track.x + track.width * 0.42, y, track.x + track.width * 0.68, y, 14);
      await page.sleep(500);
    }
    await page.shot("video");
  });

  // 8. The quick panel.
  await step("quick", async () => {
    await fresh(page, "quick", 900, 540);
    await page.shot("quick");
  });

  // 9. Hotkeys in Settings.
  await step("hotkeys", async () => {
    await fresh(page, "library", 1100, 720);
    await pressLabel(page, "/^\\s*Settings/");
    await page.sleep(400);
    await pressLabel(page, "/Hotkeys/");
    await page.sleep(400);
    await page.shot("hotkeys");
  });

  // Searching by the window a capture came from.
  await step("search", async () => {
    await fresh(page, "library", 1100, 720);
    await page.click('input[placeholder^="Search"]');
    await page.type("edge");
    await page.sleep(700);
    await page.shot("search");
  });

  // 10. Several screenshots into one.
  await step("combine", async () => {
    await fresh(page, "library", 1100, 720);
    const cards = await page.eval(`[...document.querySelectorAll("button.card")].filter(b => /Customer Por|Visual Studio/.test(b.title || b.getAttribute("aria-label") || b.textContent)).slice(0, 3).map(b => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })`);
    await page.clickAt(cards[0][0], cards[0][1]);
    for (const c of cards.slice(1)) await page.clickAt(c[0], c[1], { modifiers: 2 });
    await page.sleep(400);
    const combine = await page.eval(byLabel("/Combine/"));
    if (!combine) {
      await pressLabel(page, "/More actions/");
      await page.sleep(400);
    }
    await pressLabel(page, "/Combine/");
    await page.sleep(1200);
    await page.shot("combine");
  });
}
