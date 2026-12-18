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
  var page = await browser.newPage({ viewport: { width: 1000, height: 230 } });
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

  function near(a, b, tol) { assert(Math.abs(a - b) < (tol || 0.001), a + " vs " + b); }
  async function sel() { await page.waitForTimeout(200); return selected().sort().join(","); }

  await check("loads with no errors, sequence list, tracks like Premiere (video over audio)", async function () {
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(await page.locator("#seq option").count(), 2);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1", "A1", "A2"]);
    assert.strictEqual(await page.locator(".th.muted").count(), 1);
    assert.strictEqual(await page.textContent("#tc"), "00:00:00:00");
    assert.strictEqual(await page.locator('[data-colour="label"].on').count(), 1); // label colours by default, as Premiere
  });
  await check("click a clip: playhead there, only that clip selected (drawn selected)", async function () {
    var p = await clipXY("V1", 6);
    await page.mouse.click(p.x, p.y);
    assert.strictEqual(await sel(), "IMG_0101.MP4"); near(seq()._pos, 6, 0.05);
    var ids = await page.evaluate(function () { return Object.keys(window.PenyNav._state.sel).length; });
    assert.strictEqual(ids, 1);
  });
  await check("Shift-click adds and removes", async function () {
    var p = await clipXY("V1", 1); await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "A001_C003.R3D,IMG_0101.MP4");
    await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "IMG_0101.MP4");
  });
  await check("click on empty track space deselects all", async function () {
    var p = await clipXY("V3", 15); await page.mouse.click(p.x, p.y);
    assert.strictEqual(await sel(), "");
  });
  await check("drag a box on empty space selects the clips it touches", async function () {
    var a = await clipXY("V3", 1), b = await clipXY("V1", 5);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
    assert.strictEqual(await sel(), "A001_C003.R3D,Adjustment Layer,IMG_0101.MP4");
  });
  await check("Select all / Deselect buttons and Cmd+A / Cmd+Shift+A", async function () {
    await page.click("#selall"); assert.strictEqual(selected().length, 10);
    await page.click("#selnone"); assert.strictEqual(await sel(), "");
    await page.keyboard.press("Meta+a"); assert.strictEqual((await sel()).split(",").length, 10);
    await page.keyboard.press("Meta+Shift+a"); assert.strictEqual(await sel(), "");
  });
  await check("Track Select Forward (A): all tracks, Shift = one track; Backward (Shift+A); V back", async function () {
    await page.keyboard.press("a");
    var p = await clipXY("V1", 12.5); await page.mouse.click(p.x, p.y);
    assert.strictEqual(await sel(), "Music.wav,Nest 1,Title");
    await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "Nest 1");
    await page.keyboard.press("Shift+A");
    p = await clipXY("V1", 3); await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "A001_C003.R3D");
    await page.keyboard.press("v"); assert.strictEqual(await page.locator('[data-tool="select"].on').count(), 1);
  });
  await check("Up/Down go to previous/next edit; Left/Right one frame, Shift five; Home/End", async function () {
    seq()._pos = 0; await page.waitForTimeout(400);
    await page.keyboard.press("ArrowDown"); await page.waitForTimeout(150); near(seq()._pos, 2);
    await page.keyboard.press("ArrowDown"); await page.waitForTimeout(150); near(seq()._pos, 4);
    await page.keyboard.press("ArrowUp"); await page.waitForTimeout(150); near(seq()._pos, 2);
    await page.keyboard.press("ArrowRight"); await page.waitForTimeout(150); near(seq()._pos, 2.04);
    await page.keyboard.press("Shift+ArrowLeft"); await page.waitForTimeout(150); near(seq()._pos, 1.84);
    await page.keyboard.press("End"); await page.waitForTimeout(150); near(seq()._pos, 20);
    await page.keyboard.press("Home"); await page.waitForTimeout(150); near(seq()._pos, 0);
    await page.click("#next"); await page.waitForTimeout(150); near(seq()._pos, 2);
  });
  await check("plus / minus keys (any form) zoom around the playhead, \\ fits, zoom buttons", async function () {
    seq()._pos = 9; await page.waitForTimeout(400);
    var v0 = (await S()).view, x0 = (9 - v0.start) * v0.pps;
    await page.keyboard.press("="); await page.keyboard.press("=");
    var v1 = (await S()).view; assert(v1.pps > v0.pps * 2.5, "zoomed");
    near((9 - v1.start) * v1.pps, x0, 1); // playhead stays put on screen
    await page.keyboard.press("-"); assert((await S()).view.pps < v1.pps);
    await page.keyboard.press("\\"); near((await S()).view.pps, v0.pps, 1e-6);
    await page.click("#zin"); assert((await S()).view.pps > v0.pps);
    await page.keyboard.press("\\");
    var keys = [["Shift+Equal", 1], ["NumpadAdd", 1], ["Shift+Minus", -1], ["NumpadSubtract", -1], ["Minus", -1], ["Equal", 1]];
    for (var i = 0; i < keys.length; i++) {
      var b0 = (await S()).view.pps, h0 = (await S()).layout[0].h;
      await page.keyboard.press(keys[i][0]); var b1 = (await S()).view.pps;
      assert(keys[i][1] > 0 ? b1 > b0 : b1 < b0, keys[i][0] + " zooms " + (keys[i][1] > 0 ? "in" : "out"));
      assert.strictEqual((await S()).layout[0].h, h0, keys[i][0] + " leaves track heights alone");
    }
    await page.click("#zfit"); near((await S()).view.pps, v0.pps, 1e-6);
  });
  await check("zoom bar: drag a round end to zoom, drag the bar to scroll", async function () {
    var v0 = (await S()).view, h = await page.locator("#zthumb .h.r").boundingBox();
    await page.mouse.move(h.x + 5, h.y + 5); await page.mouse.down(); await page.mouse.move(h.x - 400, h.y + 5, { steps: 5 }); await page.mouse.up();
    var v1 = (await S()).view; assert(v1.pps > v0.pps * 1.5, "end handle zooms: " + v1.pps);
    var b = await page.locator("#zthumb").boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 4); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2 + 200, b.y + 4, { steps: 5 }); await page.mouse.up();
    var v2 = (await S()).view; assert(v2.start > v1.start + 1, "bar scrolls: " + v2.start); near(v2.pps, v1.pps, 1e-6);
    if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace(/\.png$/, "-zoomed.png") });
    await page.keyboard.press("\\");
  });
  await check("Alt + scroll zooms; plain scroll moves along", async function () {
    var v0 = (await S()).view, box = await page.locator("#cv").boundingBox();
    await page.mouse.move(box.x + 200, box.y + 60); await page.keyboard.down("Alt"); await page.mouse.wheel(0, -200); await page.keyboard.up("Alt");
    await page.waitForTimeout(100); var v1 = (await S()).view; assert(v1.pps > v0.pps * 2);
    await page.mouse.wheel(0, 100); await page.waitForTimeout(100); assert((await S()).view.start > v1.start);
    await page.keyboard.press("\\");
  });
  await check("track height: drag the edge, Alt+scroll on the header, Alt + plus for all; tracks then scroll up/down", async function () {
    var h0 = (await S()).layout.filter(function (r) { return r.k === "V1"; })[0].h;
    var g = await page.locator('.th[data-k="V1"] .grip').boundingBox();
    await page.mouse.move(g.x + 20, g.y + 3); await page.mouse.down(); await page.mouse.move(g.x + 20, g.y + 43, { steps: 4 }); await page.mouse.up();
    var h1 = (await S()).layout.filter(function (r) { return r.k === "V1"; })[0].h; near(h1, h0 + 40, 2);
    var hd = await page.locator('.th[data-k="V2"]').boundingBox();
    await page.mouse.move(hd.x + 60, hd.y + 5); await page.keyboard.down("Alt"); await page.mouse.wheel(0, -100); await page.keyboard.up("Alt");
    assert((await S()).layout.filter(function (r) { return r.k === "V2"; })[0].h > h0);
    await page.keyboard.press("Alt+Equal"); await page.keyboard.press("Alt+Equal"); await page.keyboard.press("Alt+Equal");
    var st = await S(), total = st.layout[st.layout.length - 1].y + st.layout[st.layout.length - 1].h;
    assert(total > 200, "taller than the panel: " + total);
    var box = await page.locator("#cv").boundingBox(); await page.mouse.move(box.x + 300, box.y + 100); await page.mouse.wheel(0, 60);
    await page.waitForTimeout(100); var st2 = await page.evaluate(function () { return window.PenyNav._state.vScroll; }); assert(st2 > 0, "scrolled down");
    var p = await clipXY("A2", 10); if (p.y > box.y + 22 && p.y < box.y + box.height) { await page.mouse.click(p.x, p.y); assert.strictEqual(await sel(), "Music.wav"); }
    if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace(/\.png$/, "-tall.png") });
    await page.evaluate(function () { localStorage.removeItem("penyNav"); });
    await page.keyboard.press("Alt+Minus"); await page.keyboard.press("Alt+Minus"); await page.keyboard.press("Alt+Minus"); await page.keyboard.press("Alt+Minus");
  });
  await check("eye hides a track in the navigator; V1 box toggles Premiere targeting; Target All / None", async function () {
    await page.click('.th[data-k="V2"] .eye'); await page.waitForTimeout(100);
    assert.strictEqual((await S()).layout.filter(function (r) { return r.k === "V2"; })[0].hidden, true);
    await page.click('.th[data-k="V2"] .eye');
    await page.click('.th[data-k="V1"] .nm'); await page.waitForTimeout(200);
    assert.strictEqual(seq().videoTracks[0].isTargeted(), true);
    await page.click("#tgtall"); await page.waitForTimeout(200);
    assert.strictEqual([0, 1, 2].every(function (i) { return seq().videoTracks[i].isTargeted(); }) && seq().audioTracks[1].isTargeted(), true);
    await page.click("#tgtnone"); await page.waitForTimeout(200);
    assert.strictEqual(seq().videoTracks[0].isTargeted() || seq().audioTracks[0].isTargeted(), false);
  });
  await check("hide a clip type; colour by camera / type fill the legend", async function () {
    await page.click('[data-type="audio"]'); await page.waitForTimeout(100);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1"]);
    await page.click('[data-type="audio"]');
    await page.click('[data-colour="camera"]'); await page.waitForTimeout(150);
    assert.strictEqual(await page.textContent("#legend"), "Canon EOS R5 Mark IIRED V-Raptor 8K VV");
    await page.click('[data-colour="type"]'); await page.waitForTimeout(100);
    assert.match(await page.textContent("#legend"), /^VideoStills/);
    await page.click('[data-colour="label"]');
  });
  await check("selection made in Premiere shows up (poll)", async function () {
    seq().getSelection().forEach(function (c) { c._sel = false; }); seq().videoTracks[1].clips[1]._sel = true; await page.waitForTimeout(600);
    var ids = await page.evaluate(function () { return Object.keys(window.PenyNav._state.sel); });
    assert.deepStrictEqual(ids, [seq().videoTracks[1].clips[1].nodeId]);
  });
  await check("ruler drag moves the playhead only", async function () {
    var before = selected().join(), box = await page.locator("#cv").boundingBox(), st = await S();
    await page.mouse.move(box.x + (10 - st.view.start) * st.view.pps, box.y + 8); await page.mouse.down();
    await page.mouse.move(box.x + (11 - st.view.start) * st.view.pps, box.y + 8, { steps: 3 }); await page.mouse.up(); await page.waitForTimeout(250);
    near(seq()._pos, 11, 0.1); assert.strictEqual(selected().join(), before);
  });
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await check("choosing a sequence opens it in Premiere", async function () {
    await page.selectOption("#seq", "1001"); await page.waitForTimeout(500);
    assert.strictEqual(seq().name, "Selects"); assert.strictEqual((await S()).name, "Selects");
  });
  await check("stop() (install reload) leaves no handlers behind", async function () {
    await page.evaluate(function () { window.PenyNav.stop(); });
    var before = calls.length;
    await page.click("#next"); await page.keyboard.press("Meta+a"); await page.waitForTimeout(200);
    assert.strictEqual(calls.length, before, "stopped panel still answered");
    assert.deepStrictEqual(errors, []);
  });
  console.log(pass + " passed");
  await browser.close();
}()).catch(function (e) { console.error("FAIL", e); process.exit(1); });
