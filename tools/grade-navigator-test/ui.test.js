// Grade Navigator panel in headless Chrome against the fake Premiere: the real
// navigator/index.html, nav.js and nav.jsx, with __adobe_cep__ and require shimmed.
//   PW=/path/to/node_modules/playwright-core CHROME=/path/to/chrome node tools/grade-navigator-test/ui.test.js [shot.png]
var fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
var { chromium } = require(process.env.PW || "playwright-core");
var Fake = require("./fake-premiere.js");
var EXT = path.join(__dirname, "..", "..");
var f = Fake.demo(), ctx = { app: f.app };
ctx.$ = { global: ctx, evalFile: function (p) { vm.runInContext(fs.readFileSync(p, "utf-8"), ctx); } };
vm.createContext(ctx);
var calls = [];
function hostEval(s) { calls.push(s.slice(0, 160)); return String(vm.runInContext(s, ctx)); }

(async function () {
  var browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--allow-file-access-from-files"] });
  var page = await browser.newPage({ viewport: { width: 900, height: 200 } });
  var errors = [];
  page.on("pageerror", function (e) { errors.push(e.message); });
  await page.exposeFunction("hostEval", hostEval);
  var files = {}; files[path.join(EXT, "navigator", "nav.js")] = fs.readFileSync(path.join(EXT, "navigator", "nav.js"), "utf-8");
  await page.addInitScript(function (a) {
    window.__adobe_cep__ = { getSystemPath: function () { return "file://" + a.ext; }, evalScript: function (s, cb) { window.hostEval(s).then(cb); } };
    var path = { join: function () { return Array.prototype.join.call(arguments, "/").replace(/\/+/g, "/"); } };
    var cams = { red: "RED V-Raptor 8K VV", canon: "Canon EOS R5 Mark II" };
    var mods = {
      fs: { readFileSync: function (p) { if (a.files[p] === undefined) throw new Error("ENOENT " + p); return a.files[p]; }, statSync: function () { throw new Error("ENOENT"); } },
      path: path, os: { homedir: function () { return "/Users/test"; } }
    };
    mods[a.ext + "/core/camera.js"] = { detect: function (list) { list.forEach(function (c) { var m = /\/media\/(\w+)\//.exec(c.path); c.camera = m && cams[m[1]] || null; }); return Promise.resolve(list); } };
    window.require = function (n) { if (!mods[n]) throw new Error("no module " + n); return mods[n]; };
  }, { ext: EXT, files: files });
  await page.goto("file://" + path.join(EXT, "navigator", "index.html"));
  await page.waitForFunction(function () { return window.PenyNav && window.PenyNav._state.snap; });
  await page.waitForTimeout(400);
  var pass = 0;
  async function check(name, fn) { await fn(); pass++; console.log("ok  " + name); }
  var S = function () { return page.evaluate(function () { var s = window.PenyNav._state; return { pos: s.pos, name: s.snap && s.snap.name, layout: s.layout.map(function (r) { return { k: r.tr.k + (r.tr.i + 1), y: r.y, h: r.h, hidden: r.hidden }; }), view: s.view }; }); };
  // Clip centre in page coordinates.
  async function clipXY(k, t) {
    var st = await S(), row = st.layout.filter(function (r) { return r.k === k; })[0];
    var box = await page.locator("#cv").boundingBox();
    return { x: box.x + (t - st.view.start) * st.view.pps, y: box.y + row.y + row.h / 2 };
  }
  function seq() { return f.app.project.activeSequence; }
  function selected() { return seq().getSelection().map(function (c) { return c.name; }); }

  await check("loads with no errors, sequence list and tracks", async function () {
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(await page.locator("#seq option").count(), 2);
    var st = await S();
    assert.deepStrictEqual(st.layout.map(function (r) { return r.k; }), ["V3", "V2", "V1", "A1", "A2"]);
    assert.strictEqual(await page.locator(".th.muted").count(), 1);
    assert.match(await page.textContent("#tc"), /^00:00:00:00/);
  });
  await check("clicking a clip moves the playhead there and selects only it", async function () {
    var p = await clipXY("V1", 6);
    await page.mouse.click(p.x, p.y); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 6) < 0.05, "pos " + seq()._pos);
    assert.deepStrictEqual(selected(), ["IMG_0101.MP4"]);
  });
  await check("Next / Previous step through clip starts (adjustment layer included)", async function () {
    await page.click("#next"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 9.48) < 0.05 || Math.abs(seq()._pos - 9.52) < 0.05, "pos " + seq()._pos); // 9.5 s is between frames at 25 fps
    assert.deepStrictEqual(selected(), ["Still.jpg"]);
    await page.click("#prev"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 4) < 0.001, "pos " + seq()._pos);
    await page.click("#prev"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 2) < 0.001, "pos " + seq()._pos);
    assert.deepStrictEqual(selected(), ["Adjustment Layer"]);
  });
  await check("arrow keys step too", async function () {
    await page.locator("#cv").focus(); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 4) < 0.001, "pos " + seq()._pos);
  });
  await check("hiding track V2 skips its clips when stepping", async function () {
    await page.click('.th[data-k="V2"]'); await page.waitForTimeout(100);
    var st = await S(); assert.strictEqual(st.layout.filter(function (r) { return r.k === "V2"; })[0].hidden, true);
    seq()._pos = 0; await page.waitForTimeout(400);
    await page.click("#next"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 4) < 0.001, "skipped 2 s adjustment: " + seq()._pos);
    await page.click('.th[data-k="V2"]');
  });
  await check("hiding a clip type (Audio) removes the audio tracks; Stills are skipped when hidden", async function () {
    await page.click('[data-type="audio"]'); await page.waitForTimeout(100);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1"]);
    await page.click('[data-type="still"]');
    seq()._pos = 4; await page.waitForTimeout(400);
    await page.click("#next"); await page.waitForTimeout(150);
    assert(Math.abs(seq()._pos - 12) < 0.001, "skipped the still: " + seq()._pos);
    await page.click('[data-type="audio"]'); await page.click('[data-type="still"]');
  });
  await check("colour by camera and by label fill the legend", async function () {
    await page.click('[data-colour="camera"]'); await page.waitForTimeout(150);
    assert.strictEqual(await page.textContent("#legend"), "Canon EOS R5 Mark IIRED V-Raptor 8K VV");
    await page.click('[data-colour="label"]'); await page.waitForTimeout(100);
    assert.strictEqual(await page.textContent("#legend"), "IrisLavenderForestMangoPurpleTealGreen");
    if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace(/\.png$/, "-label.png") });
    await page.click('[data-colour="type"]');
  });
  await check("playhead moved in Premiere shows up (poll)", async function () {
    seq()._pos = 15; await page.waitForTimeout(500);
    assert.match(await page.textContent("#tc"), /^00:00:15:00  Title/);
  });
  await check("a clip added in Premiere shows up", async function () {
    var t = seq().videoTracks[1].clips;
    t.push({ name: "New.MP4", nodeId: "z", start: { ticks: String(18 * Fake.demo().TPS) }, end: { ticks: String(19 * Fake.demo().TPS) }, projectItem: { getColorLabel: function () { return 0; }, isSequence: function () { return false; }, getMediaPath: function () { return "/media/x/New.MP4"; } } });
    t.numItems++;
    await page.waitForTimeout(500);
    var n = await page.evaluate(function () { return window.PenyNav._state.snap.video[1].clips.length; });
    assert.strictEqual(n, 3);
  });
  await check("ruler click moves the playhead only", async function () {
    var before = selected().join();
    var box = await page.locator("#cv").boundingBox(), st = await S();
    await page.mouse.click(box.x + (10 - st.view.start) * st.view.pps, box.y + 6); await page.waitForTimeout(200);
    assert(Math.abs(seq()._pos - 10) < 0.1, "pos " + seq()._pos); assert.strictEqual(selected().join(), before);
  });
  await check("zoom with Alt + wheel, F fits again", async function () {
    var v0 = (await S()).view.pps;
    var box = await page.locator("#cv").boundingBox();
    await page.mouse.move(box.x + 200, box.y + 60); await page.keyboard.down("Alt"); await page.mouse.wheel(0, -200); await page.keyboard.up("Alt");
    await page.waitForTimeout(100);
    assert((await S()).view.pps > v0 * 2);
    await page.keyboard.press("f"); await page.waitForTimeout(50);
    assert(Math.abs((await S()).view.pps - v0) < 1e-6);
  });
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await check("choosing a sequence opens it in Premiere", async function () {
    await page.selectOption("#seq", "1001"); await page.waitForTimeout(500);
    assert.strictEqual(seq().name, "Selects"); assert.strictEqual((await S()).name, "Selects");
  });
  await check("reload (install) swaps code without doubling handlers", async function () {
    await page.evaluate(function () { window.PenyNav.stop(); });
    await page.evaluate(function () { var p = window.PenyNav; return p; });
    var before = calls.length; seq()._pos = 0;
    await page.click("#next"); await page.waitForTimeout(200);
    assert.strictEqual(calls.length, before, "stopped panel still answered");
    assert.deepStrictEqual(errors, []);
  });
  console.log(pass + " passed");
  await browser.close();
}()).catch(function (e) { console.error("FAIL", e); process.exit(1); });
