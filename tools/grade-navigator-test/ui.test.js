// Grade Navigator panel in headless Chrome against the fake Premiere: the real
// navigator/index.html, nav.js and nav.jsx, with __adobe_cep__ and require shimmed.
//   PW=/path/to/node_modules/playwright-core CHROME=/path/to/chrome node tools/grade-navigator-test/ui.test.js [shot.png]
var fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
var { chromium } = require(process.env.PW || "playwright-core");
var Fake = require("./fake-premiere.js");
var EXT = path.join(__dirname, "..", "..");
var f = Fake.demo(), ctx = { app: f.app, qe: f.qe };
ctx.$ = { global: ctx, evalFile: function (p) { vm.runInContext(fs.readFileSync(p, "utf-8"), ctx); } };
vm.createContext(ctx);
var calls = [];
// A real picture for the thumbnail stub (a JPEG made by ffmpeg when it is installed).
var THUMB = path.join(require("os").tmpdir(), "nav-test-thumb.jpg");
try { require("child_process").execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=128x72", "-frames:v", "1", THUMB]); } catch (e) {}
function hostEval(s) { calls.push(s.slice(0, 160)); return String(vm.runInContext(s, ctx)); }

(async function () {
  var browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--allow-file-access-from-files"] });
  var page = await browser.newPage({ viewport: { width: 1100, height: 300 } });
  var errors = [];
  page.on("pageerror", function (e) { errors.push(e.message); });
  await page.exposeFunction("hostEval", hostEval);
  var files = {}; files[path.join(EXT, "navigator", "nav.js")] = fs.readFileSync(path.join(EXT, "navigator", "nav.js"), "utf-8");
  await page.addInitScript(function (a) {
    window.__adobe_cep__ = { getSystemPath: function () { return "file://" + a.ext; }, evalScript: function (s, cb) { window.hostEval(s).then(cb); },
      registerKeyEventsInterest: function (j) { (window.__keys = window.__keys || []).push(j); } };
    var path = { join: function () { return Array.prototype.join.call(arguments, "/").replace(/\/+/g, "/"); }, dirname: function (p) { return p.replace(/\/[^\/]*$/, ""); } };
    var cams = { red: "RED V-Raptor 8K VV", canon: "Canon EOS R5 Mark II" };
    window.__files = a.files;
    var mods = {
      fs: { readFileSync: function (p) { if (a.files[p] === undefined) throw new Error("ENOENT " + p); return a.files[p]; }, statSync: function () { throw new Error("ENOENT"); },
        mkdirSync: function () {}, writeFileSync: function (p, d) { a.files[p] = String(d); } },
      path: path, os: { homedir: function () { return "/Users/test"; } }
    };
    window.__opened = [];
    mods.child_process = { execFile: function (cmd, args, cb) { window.__opened.push(cmd + " " + args.join(" ")); if (cb) cb(null); } };
    var peaks = new Uint8Array(20 * 50); for (var i = 0; i < peaks.length; i++) peaks[i] = (i % 50 < 25) ? 220 : 40;
    window.__media = { thumbs: 0, waves: 0 };
    mods[a.ext + "/navigator/media.js"] = { RATE: 50, hasFfmpeg: function () { return true; },
      thumb: function (f, t) { window.__media.thumbs++; return /\.r3d$/i.test(f) ? Promise.reject(new Error("unreadable")) : Promise.resolve(a.thumb); },
      wave: function (f) { window.__media.waves++; return Promise.resolve({ rate: 50, peaks: peaks }); } };
    mods[a.ext + "/core/camera.js"] = { detect: function (list) { list.forEach(function (c) { var m = /\/media\/(\w+)\//.exec(c.path); c.camera = m && cams[m[1]] || null; }); return Promise.resolve(list); } };
    window.require = function (n) { if (!mods[n]) throw new Error("no module " + n); return mods[n]; };
  }, { ext: EXT, files: files, thumb: THUMB });
  await page.goto("file://" + path.join(EXT, "navigator", "index.html"));
  await page.waitForFunction(function () { return window.PenyNav && window.PenyNav._state.snap; });
  await page.waitForTimeout(400);
  var pass = 0;
  async function check(name, fn) { await fn(); pass++; console.log("ok  " + name); }
  var S = function () { return page.evaluate(function () { var s = window.PenyNav._state; return { pos: s.pos, name: s.snap && s.snap.name, layout: s.layout.map(function (r) { return { k: r.tr.k + (r.tr.i + 1), y: r.y, h: r.h }; }), view: s.view }; }); };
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

  function near(a, b, tol) { assert(Math.abs(a - b) < (tol || 0.001), a + " vs " + b); }
  async function sel() { await page.waitForTimeout(220); return selected().sort().join(","); }
  async function press(k) { await page.keyboard.press(k); await page.waitForTimeout(160); }
  async function shot(n) { if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace(/\.png$/, "-" + n + ".png") }); }
  async function clearSel() { seq().getSelection().forEach(function (c) { c._sel = false; }); await page.waitForTimeout(400); }

  await check("audio tracks start hidden (Lee: no sound in Color mode); the Audio button brings them back", async function () {
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1"]);
    assert.strictEqual(await page.locator('[data-type="audio"].off').count(), 1);
    await page.click('[data-type="audio"]'); await page.waitForTimeout(100);
  });
  await check("loads with no errors; video tracks over audio; label colours; snap + linked selection on", async function () {
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(await page.locator("#seq option").count(), 2);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1", "A1", "A2"]);
    assert.strictEqual(await page.inputValue("#tc"), "00:00:00:00");
    assert.strictEqual(await page.locator('[data-colour="label"].on').count(), 1);
    assert.strictEqual(await page.locator("#b-snap.on").count(), 1); assert.strictEqual(await page.locator("#b-link.on").count(), 1);
  });
  await check("click a clip: playhead there, clip + its linked audio selected; Opt-click = that clip only", async function () {
    var p = await clipXY("V1", 6); await page.mouse.click(p.x, p.y);
    assert.strictEqual(await sel(), "IMG_0101.MP4,IMG_0101.MP4"); near(seq()._pos, 6, 0.05);
    p = await clipXY("V1", 1); await page.keyboard.down("Alt"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Alt");
    assert.strictEqual(await sel(), "A001_C003.R3D");
  });
  await check("Shift-click adds and removes (with links); click empty deselects", async function () {
    var p = await clipXY("V1", 6); await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "A001_C003.R3D,IMG_0101.MP4,IMG_0101.MP4");
    await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift");
    assert.strictEqual(await sel(), "A001_C003.R3D");
    p = await clipXY("V3", 15); await page.mouse.click(p.x, p.y); assert.strictEqual(await sel(), "");
  });
  await check("Linked Selection off (Shift+Cmd+E): click selects only that clip", async function () {
    await press("Meta+Shift+e"); assert.strictEqual(await page.locator("#b-link.on").count(), 0);
    var p = await clipXY("V1", 6); await page.mouse.click(p.x + 3, p.y); assert.strictEqual(await sel(), "IMG_0101.MP4");
    await page.click("#b-link"); assert.strictEqual(await page.locator("#b-link.on").count(), 1);
  });
  await check("box select on empty space (with links)", async function () {
    var a = await clipXY("V3", 1), b = await clipXY("V1", 5);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
    assert.strictEqual(await sel(), "A001_C003.R3D,A001_C003.R3D,Adjustment Layer,IMG_0101.MP4,IMG_0101.MP4");
  });
  await check("Select all / Deselect, Cmd+A / Cmd+Shift+A; clips on a track with output off (V3) are left out", async function () {
    await page.click("#selall"); await page.waitForTimeout(200); assert.strictEqual(selected().length, 9);
    assert.strictEqual(selected().indexOf("B-roll off"), -1, "V3 output is off");
    await page.click("#selnone"); assert.strictEqual(await sel(), "");
    await press("Meta+a"); assert.strictEqual((await sel()).split(",").length, 9);
    await press("Meta+Shift+a"); assert.strictEqual(await sel(), "");
  });
  await check("Clear colour: first click counts, second click removes the Lumetri from the selected R3D, Motion stays", async function () {
    var cs = f.seqs[0].videoTracks[0].clips[0].components, keep = cs.slice();
    cs.forEach(function (c) { c.remove = function () { cs.splice(cs.indexOf(c), 1); cs.numItems = cs.length; }; });
    var p = await clipXY("V1", 1); await page.mouse.click(p.x, p.y); await sel();
    await page.click("#clrcol"); await page.waitForTimeout(150);
    assert.strictEqual(await page.textContent("#clrcol"), "Clear 1?");
    assert(/1 of 1 selected clip have colour \(1 effect\)/.test(await page.textContent("#msg")), await page.textContent("#msg"));
    assert.strictEqual(cs.numItems, 3, "dry run changed nothing");
    await page.click("#clrcol"); await page.waitForTimeout(300);
    assert.strictEqual(await page.textContent("#clrcol"), "Clear colour");
    assert(/Cleared colour from 1 of 1 clip \(1 effect\)/.test(await page.textContent("#msg")), await page.textContent("#msg"));
    assert.deepStrictEqual(Array.prototype.map.call(cs, function (c) { return c.displayName; }), ["Opacity", "Motion"]);
    await page.click("#clrcol"); await page.waitForTimeout(150);
    assert(/No colour effects on the 1 selected clip/.test(await page.textContent("#msg")));
    await page.click("#selnone"); await sel();
    await page.click("#clrcol"); await page.waitForTimeout(150);
    assert(/Select the clips to clear first/.test(await page.textContent("#msg")));
    keep.forEach(function (c, i) { cs[i] = c; }); cs.numItems = cs.length; // later checks want the Lumetri back
    await page.click("#refresh"); await page.waitForTimeout(300);
  });
  await check("D selects the clips at the playhead; Cmd+Down / Cmd+Up select the next / previous clip", async function () {
    seq()._pos = 5; await page.waitForTimeout(400);
    await press("d"); assert.strictEqual(await sel(), "Adjustment Layer,IMG_0101.MP4,IMG_0101.MP4,Music.wav");
    await clearSel(); var p = await clipXY("V1", 6); await page.keyboard.down("Alt"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Alt"); await sel();
    await press("Meta+ArrowDown"); assert.strictEqual(await sel(), "Still.jpg"); near(seq()._pos, 9.48, 0.05);
    await press("Meta+ArrowUp"); assert.strictEqual(await sel(), "IMG_0101.MP4,IMG_0101.MP4");
  });
  await check("Track Select Forward (A) / Backward (Shift+A), Shift-click = one track; V back", async function () {
    await press("a");
    var p = await clipXY("V1", 12.5); await page.mouse.click(p.x, p.y); assert.strictEqual(await sel(), "Music.wav,Nest 1,Title");
    await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift"); assert.strictEqual(await sel(), "Nest 1");
    await press("Shift+A"); p = await clipXY("V1", 3);
    await page.keyboard.down("Shift"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Shift"); assert.strictEqual(await sel(), "A001_C003.R3D");
    await press("v"); assert.strictEqual(await page.locator('[data-tool="select"].on').count(), 1);
  });
  await check("Up/Down edits; targeted tracks only; Shift = any track; Left/Right frames; Home/End; Shift+Home/End", async function () {
    seq()._pos = 0; await page.waitForTimeout(400);
    await press("ArrowDown"); near(seq()._pos, 2); await press("ArrowDown"); near(seq()._pos, 4); await press("ArrowUp"); near(seq()._pos, 2);
    await page.click('.th[data-k="V1"] .nm'); await page.waitForTimeout(200); // target V1 only
    await press("ArrowDown"); near(seq()._pos, 4); await press("ArrowDown"); near(seq()._pos, 9.5, 0.05);
    await press("Shift+ArrowUp"); near(seq()._pos, 8);
    await page.click('.th[data-k="V1"] .nm'); await page.waitForTimeout(200);
    await press("ArrowRight"); near(seq()._pos, 8.04); await press("Shift+ArrowLeft"); near(seq()._pos, 7.84);
    await press("End"); near(seq()._pos, 20); await press("Home"); near(seq()._pos, 0);
    var p = await clipXY("V1", 6); await page.keyboard.down("Alt"); await page.mouse.click(p.x, p.y); await page.keyboard.up("Alt"); await sel();
    await press("Shift+End"); near(seq()._pos, 9.48, 0.05); await press("Shift+Home"); near(seq()._pos, 4);
  });
  await check("plus / minus zoom around the playhead (all key forms), \\ fits, buttons, smooth zoom settles", async function () {
    await press("\\"); await page.waitForTimeout(200);
    seq()._pos = 9; await page.waitForTimeout(400);
    var v0 = (await S()).view, x0 = (9 - v0.start) * v0.pps;
    await press("Equal"); await press("Shift+Equal"); await page.waitForTimeout(200);
    var v1 = (await S()).view; assert(v1.pps > v0.pps * 2.5, "zoomed " + v1.pps); near((9 - v1.start) * v1.pps, x0, 1);
    await press("Minus"); await page.waitForTimeout(200); assert((await S()).view.pps < v1.pps);
    await press("NumpadAdd"); await page.waitForTimeout(200); var v2 = (await S()).view.pps; await press("NumpadSubtract"); await page.waitForTimeout(200); assert((await S()).view.pps < v2);
    await press("\\"); await page.waitForTimeout(200); near((await S()).view.pps, v0.pps, 1e-6);
    await page.click("#zin"); await page.waitForTimeout(200); assert((await S()).view.pps > v0.pps);
    await page.dblclick("#ztrack"); await page.waitForTimeout(200); near((await S()).view.pps, v0.pps, 1e-6);
  });
  await check("zoom bar: round end zooms, bar scrolls", async function () {
    var v0 = (await S()).view, h = await page.locator("#zthumb .h.r").boundingBox();
    await page.mouse.move(h.x + 5, h.y + 5); await page.mouse.down(); await page.mouse.move(h.x - 400, h.y + 5, { steps: 5 }); await page.mouse.up();
    var v1 = (await S()).view; assert(v1.pps > v0.pps * 1.5);
    var b = await page.locator("#zthumb").boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 4); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2 + 200, b.y + 4, { steps: 5 }); await page.mouse.up();
    var v2 = (await S()).view; assert(v2.start > v1.start + 1); near(v2.pps, v1.pps, 1e-6);
    await press("\\"); await page.waitForTimeout(200);
  });
  await check("Zoom tool: click zooms in, drag a box zooms to it; Hand tool drags along", async function () {
    var v0 = (await S()).view; await press("z");
    var p = await clipXY("V1", 10); await page.mouse.click(p.x, p.y); await page.waitForTimeout(250); assert((await S()).view.pps > v0.pps * 1.4);
    await press("\\"); await page.waitForTimeout(200);
    var a = await clipXY("V1", 4), b2 = await clipXY("V1", 8);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b2.x, b2.y, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(250);
    var v = (await S()).view, cw = await page.evaluate(function () { return document.getElementById("cv").clientWidth; }); near(v.start, 4, 0.1); near(v.start + cw / v.pps, 8, 0.2);
    await press("h"); var c = await clipXY("V1", 6);
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x - 200, c.y, { steps: 4 }); await page.mouse.up();
    assert((await S()).view.start > v.start + 0.3, "hand moved"); await press("v"); await press("\\"); await page.waitForTimeout(200);
  });
  await check("track heights: Cmd+= video, Opt+= audio, drag edge, Alt+scroll header, double-click header; scroll and scrollbar", async function () {
    var L = await S(), v0 = L.layout.filter(function (r) { return r.k === "V1"; })[0].h, a0 = L.layout.filter(function (r) { return r.k === "A1"; })[0].h;
    await press("Meta+Equal"); L = await S();
    assert(L.layout.filter(function (r) { return r.k === "V1"; })[0].h > v0); assert.strictEqual(L.layout.filter(function (r) { return r.k === "A1"; })[0].h, a0);
    await press("Alt+Equal"); assert((await S()).layout.filter(function (r) { return r.k === "A1"; })[0].h > a0);
    var g = await page.locator('.th[data-k="V2"] .grip').boundingBox(), h2 = (await S()).layout.filter(function (r) { return r.k === "V2"; })[0].h;
    await page.mouse.move(g.x + 20, g.y + 2); await page.mouse.down(); await page.mouse.move(g.x + 20, g.y + 32, { steps: 3 }); await page.mouse.up();
    near((await S()).layout.filter(function (r) { return r.k === "V2"; })[0].h, h2 + 30, 2);
    var hd = await page.locator('.th[data-k="V1"] .tn').boundingBox(); await page.mouse.dblclick(hd.x + 5, hd.y + 4);
    assert((await S()).layout.filter(function (r) { return r.k === "V1"; })[0].h >= 80);
    var st = await S(), last = st.layout[st.layout.length - 1]; assert(last.y + last.h > 300, "taller than the panel");
    assert.strictEqual(await page.locator("#vbar").isVisible(), true);
    var box = await page.locator("#cv").boundingBox(); await page.mouse.move(box.x + 300, box.y + 120); await page.mouse.wheel(0, 80); await page.waitForTimeout(100);
    assert((await page.evaluate(function () { return window.PenyNav._state.vScroll; })) > 0);
    await page.waitForTimeout(600); await shot("tall");
  });
  await check("wrench: Fit All / Minimize All tracks, display toggles", async function () {
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Fit All Tracks")'); await page.waitForTimeout(100);
    assert.strictEqual(await page.locator("#vbar").isVisible(), false);
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Show Audio Names")'); await page.waitForTimeout(50);
    assert.strictEqual(await page.evaluate(function () { return JSON.parse(localStorage.penyNav).anames; }), true);
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Show Audio Names")');
  });
  await check("thumbnails on video clips and waveforms on audio once tracks are tall enough", async function () {
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Expand All Tracks")'); await page.waitForTimeout(700);
    var m = await page.evaluate(function () { return window.__media; }); assert(m.thumbs >= 2, "thumbs " + m.thumbs); assert(m.waves >= 2, "waves " + m.waves);
    var has = await page.evaluate(function () { return Object.keys(window.PenyNav._state.thumbs).filter(function (k) { return window.PenyNav._state.thumbs[k].img; }).length; });
    assert(has >= 1, "a thumbnail loaded");
    await shot("expanded");
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Fit All Tracks")');
  });
  await check("eye = Premiere track output, M = audio mute, V1 box = targeting, Cmd+0 / Cmd+9, Target All / None", async function () {
    await page.click('.th[data-k="V3"] .eye'); await page.waitForTimeout(200); assert.strictEqual(seq().videoTracks[2].isMuted(), false);
    await page.click('.th[data-k="V3"] .eye'); await page.waitForTimeout(200); assert.strictEqual(seq().videoTracks[2].isMuted(), true);
    await page.click('.th[data-k="A2"] .eye'); await page.waitForTimeout(200); assert.strictEqual(seq().audioTracks[1].isMuted(), true);
    await page.click('.th[data-k="A2"] .eye'); await page.waitForTimeout(200); assert.strictEqual(seq().audioTracks[1].isMuted(), false);
    await press("Meta+Digit0"); await page.waitForTimeout(100); assert.strictEqual([0, 1, 2].every(function (i) { return seq().videoTracks[i].isTargeted(); }), true);
    assert.strictEqual(seq().audioTracks[0].isTargeted(), false);
    await press("Meta+Digit0"); await page.waitForTimeout(100); assert.strictEqual(seq().videoTracks[0].isTargeted(), false);
    await press("Meta+Digit9"); await page.waitForTimeout(100); assert.strictEqual(seq().audioTracks[1].isTargeted(), true);
    await page.click("#tgtnone"); await page.waitForTimeout(200); assert.strictEqual(seq().audioTracks[1].isTargeted(), false);
  });
  await check("right-click a track header: hide it in the navigator, then show all", async function () {
    await page.click('.th[data-k="V2"]', { button: "right", position: { x: 60, y: 6 } }); await page.click('#menu .mi:has-text("Hide V2 in the Navigator")'); await page.waitForTimeout(100);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V1", "A1", "A2"]);
    assert.match(await page.textContent("#legend"), /Hidden in navigator: V2/);
    await page.click('.th[data-k="V1"]', { button: "right", position: { x: 60, y: 6 } }); await page.click('#menu .mi:has-text("Show All Tracks")'); await page.waitForTimeout(100);
    assert.strictEqual((await S()).layout.length, 5);
  });
  await check("markers: M adds, Shift+M / Shift+Cmd+M move between, Opt+M clears, click on the ruler marker goes to it", async function () {
    seq()._pos = 3; await page.waitForTimeout(400); await press("m");
    seq()._pos = 11; await page.waitForTimeout(400); await page.click("#b-marker"); await page.waitForTimeout(200);
    assert.deepStrictEqual(seq()._markers.map(function (m) { return m.start.seconds; }), [3, 11]);
    await press("Home"); await press("Shift+m"); near(seq()._pos, 3); await press("Shift+m"); near(seq()._pos, 11); await press("Meta+Shift+m"); near(seq()._pos, 3);
    await press("Alt+m"); await page.waitForTimeout(150); assert.deepStrictEqual(seq()._markers.map(function (m) { return m.start.seconds; }), [11]);
    await press("Home"); var box = await page.locator("#cv").boundingBox(), st = await S();
    await page.mouse.click(box.x + (11 - st.view.start) * st.view.pps, box.y + 22); await page.waitForTimeout(200); near(seq()._pos, 11);
  });
  await check("In/Out: I, O, Shift+I / Shift+O, X marks the clip, Opt+X clears", async function () {
    seq()._pos = 2; await page.waitForTimeout(400); await press("i");
    seq()._pos = 7; await page.waitForTimeout(400); await press("o");
    near(seq()._in, 2); near(seq()._out, 7);
    await press("Shift+i"); near(seq()._pos, 2); await press("Shift+o"); near(seq()._pos, 7);
    await shot("inout");
    await press("Alt+x"); await page.waitForTimeout(150); near(seq()._in, 0); near(seq()._out, 20);
    await page.click('.th[data-k="V1"] .nm'); await page.waitForTimeout(200);
    seq()._pos = 10; await page.waitForTimeout(400); await press("x"); near(seq()._in, 9.5, 0.05); near(seq()._out, 12, 0.05);
    await press("Alt+x"); await page.click('.th[data-k="V1"] .nm'); await page.waitForTimeout(200);
  });
  await check("ruler drag snaps to edits with Snap on; S turns snap off", async function () {
    var box = await page.locator("#cv").boundingBox(), st = await S(), x4 = box.x + (4 - st.view.start) * st.view.pps;
    await page.mouse.move(x4 + 5, box.y + 8); await page.mouse.down(); await page.mouse.move(x4 + 4, box.y + 8, { steps: 2 }); await page.mouse.up(); await page.waitForTimeout(250);
    near(seq()._pos, 4);
    await press("s"); assert.strictEqual(await page.locator("#b-snap.on").count(), 0);
    await page.mouse.move(x4 + 5, box.y + 8); await page.mouse.down(); await page.mouse.move(x4 + 4, box.y + 8, { steps: 2 }); await page.mouse.up(); await page.waitForTimeout(250);
    assert(seq()._pos > 4.02, "no snap: " + seq()._pos); await press("s");
  });
  await check("timecode field: type 1000 = 10 s, +25 = one second on, Esc leaves it", async function () {
    await page.click("#tc"); await page.keyboard.type("1000"); await page.keyboard.press("Enter"); await page.waitForTimeout(250); near(seq()._pos, 10);
    await page.click("#tc"); await page.keyboard.type("+25"); await page.keyboard.press("Enter"); await page.waitForTimeout(250); near(seq()._pos, 11);
    await page.click("#tc"); await page.keyboard.type("5"); await page.keyboard.press("Escape"); await page.waitForTimeout(150); near(seq()._pos, 11);
    var r = await page.evaluate(function () { return [window.PenyNav._parseTimecode("00:01:02:12"), window.PenyNav._parseTimecode("1;00"), window.PenyNav._parseTimecode("abc")]; });
    near(r[0], 62.48); near(r[1], 1.0); assert.strictEqual(r[2], null);
  });
  await check("Space / L / J / K drive playback through the QE player", async function () {
    f.played.length = 0;
    await press("Space"); await press("l"); await press("l"); await press("k"); await press("j"); await press("j"); await press("Space");
    assert.deepStrictEqual(f.played, [1, 2, 4, 0, -1, -2, 0]);
    // playing from Premiere's own Space: the playhead keeps moving, so the navigator's Space pauses
    f.played.length = 0; var q = seq();
    for (var i = 0; i < 4; i++) { q._pos += 0.3; await page.waitForTimeout(280); }
    await page.keyboard.press("Space"); await page.waitForTimeout(150);
    assert.deepStrictEqual(f.played, [0], "pauses Premiere's playback");
    await page.waitForTimeout(800); await page.keyboard.press("Space"); await page.waitForTimeout(150);
    assert.deepStrictEqual(f.played, [0, 1], "still playhead: Space plays");
    await press("k");
  });
  await check("double-click a clip opens it in the Source Monitor; right-click menu reveals in Finder; double-click a nest opens it at that frame", async function () {
    var p = await clipXY("V1", 6); await page.mouse.dblclick(p.x, p.y); await page.waitForTimeout(250);
    assert(f.log.indexOf("source IMG_0101.MP4") >= 0, "source monitor");
    await page.mouse.click(p.x, p.y, { button: "right" }); await page.click('#menu .mi:has-text("Reveal in Finder")');
    assert.deepStrictEqual(await page.evaluate(function () { return window.__opened; }), ["open -R /media/canon/IMG_0101.MP4"]);
    await page.mouse.click(p.x, p.y, { button: "right" }); await page.click('#menu .mi:has-text("Zoom to Clip")'); await page.waitForTimeout(250);
    var v = (await S()).view; assert(v.start > 3.4 && v.start < 4.1, "zoomed to clip " + v.start);
    await press("\\"); await page.waitForTimeout(200);
    p = await clipXY("V1", 13.52); await page.mouse.dblclick(p.x, p.y); await page.waitForTimeout(600);
    assert.strictEqual(seq().name, "Selects"); near(seq()._pos, 2.52, 0.05);
    await page.selectOption("#seq", "1000"); await page.waitForTimeout(500); assert.strictEqual(seq().name, "Episode 1 GRADE");
  });
  await check("clip look: fx badge, speed in the name, Media Offline, transition drawn; tooltips", async function () {
    var c = await page.evaluate(function () { var v = window.PenyNav._state.snap.video; return { fx: v[0].clips[0].fx, sp: v[0].clips[1].sp, off: v[2].clips[0].off, tr: v[0].tr }; });
    assert.deepStrictEqual(c, { fx: ["Lumetri Color"], sp: 0.5, off: true, tr: [[3.5, 4.5]] });
    var p = await clipXY("V1", 1); await page.mouse.move(p.x, p.y); await page.waitForTimeout(100);
    assert.match(await page.textContent("#tip"), /fx: Lumetri Color/);
    await shot("look");
  });
  await check("selection made in Premiere shows up (poll); Selection Follows Playhead selects as the playhead moves", async function () {
    await clearSel(); seq().videoTracks[1].clips[1]._sel = true; await page.waitForTimeout(600);
    assert.deepStrictEqual(await page.evaluate(function () { return Object.keys(window.PenyNav._state.sel); }), [seq().videoTracks[1].clips[1].nodeId]);
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Selection Follows Playhead")');
    seq()._pos = 1; await page.waitForTimeout(700);
    assert.strictEqual(await sel(), "A001_C003.R3D,A001_C003.R3D,Music.wav");
    await page.click("#b-wrench"); await page.click('#menu .mi:has-text("Selection Follows Playhead")');
  });
  await check("type filters and colour modes still work", async function () {
    await page.click('[data-type="audio"]'); await page.waitForTimeout(100);
    assert.deepStrictEqual((await S()).layout.map(function (r) { return r.k; }), ["V3", "V2", "V1"]);
    await page.click('[data-type="audio"]');
    await page.click('[data-colour="camera"]'); await page.waitForTimeout(150);
    assert.match(await page.textContent("#legend"), /^Canon EOS R5 Mark IIRED V-Raptor 8K VV/);
    await page.click('[data-colour="label"]');
  });
  await check("camera dropdown: cameras detected automatically; picking one shows only its clips and selects them in Premiere; All cameras brings all back", async function () {
    await clearSel();
    var opts = await page.$$eval("#camdd option", function (o) { return o.map(function (x) { return x.textContent; }); });
    assert.deepStrictEqual(opts, ["All cameras", "Canon EOS R5 Mark II (2)", "RED V-Raptor 8K VV (1)", "Other (1)"]);
    var imgPI = seq().videoTracks[0].clips[1].projectItem, redPI = seq().videoTracks[0].clips[0].projectItem;
    // a label left over from V1.84 (bin labelling) is put back on the next pick
    redPI.setColorLabel(6);
    await page.evaluate(function () { window.__files["/Users/test/.peny-toolkit/nav-camera-labels.json"] = JSON.stringify({ "1000": { cam: "RED V-Raptor 8K VV", label: 6, changed: { "pi-A001_C003.R3D": 7 } } }); });
    await page.selectOption("#camdd", "Canon EOS R5 Mark II"); assert.strictEqual(await sel(), "IMG_0101.MP4,IMG_0101.MP4", "V3 output-off clip left out");
    assert.strictEqual(redPI.getColorLabel(), 7, "old bin label put back"); assert.strictEqual(imgPI.getColorLabel(), 1, "no labels changed any more");
    assert.match(await page.textContent("#camlab"), /Edit > Label/);
    var p = await clipXY("V1", 1); await page.mouse.click(p.x, p.y); assert.strictEqual(await sel(), "", "RED clip hidden");
    assert.strictEqual(await page.inputValue("#camdd"), "Canon EOS R5 Mark II");
    await page.selectOption("#camdd", "RED V-Raptor 8K VV"); assert.strictEqual(await sel(), "A001_C003.R3D,A001_C003.R3D");
    await page.selectOption("#camdd", ""); await page.waitForTimeout(300);
    assert.strictEqual(await page.locator("#camlab").count(), 0, "no hint with All cameras");
    p = await clipXY("V1", 6); await page.mouse.click(p.x, p.y); assert.strictEqual(await sel(), "IMG_0101.MP4,IMG_0101.MP4", "all shown again");
    await page.click("#selnone"); await sel();
  });
  await shot("final");
  await check("claims + - \\ and the other keys from Premiere (CEP key interest, Mac key codes, every modifier)", async function () {
    var k = await page.evaluate(function () { return window.__keys; });
    assert.strictEqual(k.length, 1); var a = JSON.parse(k[0]);
    function has(code, mods) { return a.some(function (o) { return o.keyCode === code && !!o.shiftKey === !!mods.s && !!o.altKey === !!mods.a && !!o.metaKey === !!mods.m; }); }
    assert(has(0x18, {}) && has(0x18, { s: 1 }) && has(0x1B, {}) && has(0x45, {}) && has(0x4E, {}) && has(0x2A, {}), "= + - keypad \\");
    assert(has(0x18, { m: 1 }) && has(0x18, { a: 1 }) && has(0x00, { m: 1 }) && has(0x00, { m: 1, s: 1 }), "Cmd+= Opt+= Cmd+A Cmd+Shift+A");
  });
  await check("stop() (install reload) leaves no handlers behind; no page errors", async function () {
    await page.evaluate(function () { window.PenyNav.stop(); });
    assert.strictEqual(await page.evaluate(function () { return window.__keys[window.__keys.length - 1]; }), "", "keys handed back");
    var before = calls.length;
    await page.click("#next"); await page.keyboard.press("Meta+a"); await page.keyboard.press("m"); await page.waitForTimeout(200);
    assert.strictEqual(calls.length, before, "stopped panel still answered");
    assert.deepStrictEqual(errors, []);
  });
  console.log(pass + " passed");
  await browser.close();
}()).catch(function (e) { console.error("FAIL", e); process.exit(1); });
