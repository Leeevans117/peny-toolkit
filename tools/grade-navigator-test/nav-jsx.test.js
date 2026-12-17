// Runs navigator/nav.jsx (the real ExtendScript file) against the fake Premiere.
// node tools/grade-navigator-test/nav-jsx.test.js
var fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
var Fake = require("./fake-premiere.js");
var SRC = fs.readFileSync(path.join(__dirname, "..", "..", "navigator", "nav.jsx"), "utf-8");
var pass = 0;
function check(name, fn) { fn(); pass++; console.log("ok  " + name); }

var f = Fake.demo(), ctx = { app: f.app };
ctx.$ = { global: ctx };
vm.createContext(ctx);
// ES3 check: no let/const/arrow functions/JSON in the ExtendScript file.
check("nav.jsx is ES3 (no let/const/=>/JSON.)", function () { assert(!/\b(let|const)\s|=>|JSON\./.test(SRC.replace(/\/\/.*$/gm, ""))); });
vm.runInContext(SRC, ctx);
var N = ctx.PenyToolkit.nav;
function call(name, a) { return JSON.parse(N.call(name, a)); }

var snap = call("snapshot");
check("snapshot reads the active sequence", function () {
  assert.strictEqual(snap.ok, true); assert.strictEqual(snap.name, "Episode 1 GRADE"); assert.strictEqual(snap.fps, 25);
  assert.strictEqual(snap.end, 20); assert.strictEqual(snap.video.length, 3); assert.strictEqual(snap.audio.length, 2); assert.strictEqual(snap.seqs.length, 2);
});
check("clip types", function () {
  var t = snap.video[0].clips.map(function (c) { return c.t; }).join(",");
  assert.strictEqual(t, "video,video,still,nest");
  assert.strictEqual(snap.video[1].clips.map(function (c) { return c.t; }).join(","), "adjustment,graphic");
  assert.strictEqual(snap.audio[1].clips[0].t, "audio");
});
check("labels, paths, disabled, muted", function () {
  assert.strictEqual(snap.video[0].clips[0].l, 7); assert.strictEqual(snap.video[1].clips[1].l, -1);
  assert.strictEqual(snap.video[0].clips[1].p, "/media/canon/IMG_0101.MP4");
  assert.strictEqual(snap.video[2].clips[0].d, true); assert.strictEqual(snap.video[2].muted, true); assert.strictEqual(snap.video[0].muted, false);
  assert.strictEqual(snap.video[0].name, "V1");
});
check("poll gives playhead and a signature", function () {
  var p = call("poll"); assert.strictEqual(p.pos, 0); assert.strictEqual(p.sig, snap.sig); assert.strictEqual(p.id, snap.id);
});
check("go moves the playhead to a frame and selects only that clip", function () {
  f.seqs[0].videoTracks[0].clips[0]._sel = true; f.seqs[0].audioTracks[1].clips[0]._sel = true;
  var r = call("go", { id: snap.id, t: 5.013, kind: "V", track: 0, s: 4 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.selected, true);
  assert(Math.abs(r.pos - 5.0) < 1e-9, "frame-snapped: " + r.pos);
  var sel = f.seqs[0].getSelection().map(function (c) { return c.name; });
  assert.deepStrictEqual(sel, ["IMG_0101.MP4"]);
});
check("go without a clip only moves the playhead", function () {
  var before = f.seqs[0].getSelection().length;
  var r = call("go", { id: snap.id, t: 12.5 }); assert(Math.abs(r.pos - 12.48) < 1e-9, r.pos); assert.strictEqual(f.seqs[0].getSelection().length, before);
});
check("go refuses when the sequence changed", function () { assert.strictEqual(call("go", { id: "nope", t: 1 }).ok, false); });
check("signature changes when a clip is added", function () {
  var tr = f.seqs[0].videoTracks[1].clips; tr.push({}); tr.numItems++;
  assert.notStrictEqual(call("poll").sig, snap.sig); tr.pop(); tr.numItems--;
});
check("open switches sequence", function () {
  var r = call("open", { id: "1001" }); assert.strictEqual(r.ok, true); assert.strictEqual(call("snapshot").name, "Selects");
  assert.strictEqual(call("open", { id: "x" }).ok, false);
});
check("no sequence open", function () { f.app.project.activeSequence = null; var s = call("snapshot"); assert.strictEqual(s.none, true); assert.strictEqual(s.seqs.length, 2); assert.strictEqual(call("poll").none, true); });
check("names with quotes and newlines survive JSON", function () {
  var g = Fake.make({ sequences: [{ name: 'He said "hi"\nok', video: [{ clips: [{ name: 'a\\b"c', start: 0, end: 1 }] }], audio: [] }] });
  var c2 = { app: g.app }; c2.$ = { global: c2 }; vm.createContext(c2); vm.runInContext(SRC, c2);
  var s = JSON.parse(c2.PenyToolkit.nav.call("snapshot")); assert.strictEqual(s.name, 'He said "hi"\nok'); assert.strictEqual(s.video[0].clips[0].n, 'a\\b"c');
});
console.log(pass + " passed");
check("a clip start between frames lands inside that clip", function () {
  var g = Fake.demo(), c3 = { app: g.app }; c3.$ = { global: c3 }; vm.createContext(c3); vm.runInContext(SRC, c3);
  var r = JSON.parse(c3.PenyToolkit.nav.call("go", { id: "1000", t: 9.5, kind: "V", track: 0, s: 9.5 }));
  assert(r.pos >= 9.5 && r.pos < 9.5 + 0.04, r.pos);
});
console.log(pass + " passed (all)");
