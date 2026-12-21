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
check("select: replace, toggle, add, all, none", function () {
  var g = Fake.demo(), c4 = { app: g.app }; c4.$ = { global: c4 }; vm.createContext(c4); vm.runInContext(SRC, c4);
  function C(n, a) { return JSON.parse(c4.PenyToolkit.nav.call(n, a)); }
  var q = g.seqs[0], names = function () { return q.getSelection().map(function (c) { return c.name; }).sort().join(","); };
  var r = C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }, { kind: "V", track: 0, s: 4 }] });
  assert.strictEqual(names(), "A001_C003.R3D,IMG_0101.MP4"); assert.strictEqual(r.sel.length, 2);
  C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }], mode: "toggle" }); assert.strictEqual(names(), "IMG_0101.MP4");
  C("select", { id: "1000", items: [{ kind: "A", track: 1, s: 0 }], mode: "add" }); assert.strictEqual(names(), "IMG_0101.MP4,Music.wav");
  r = C("select", { id: "1000", all: true }); assert.strictEqual(r.sel.length, 10);
  r = C("select", { id: "1000", none: true }); assert.strictEqual(r.sel.length, 0); assert.strictEqual(names(), "");
  assert.strictEqual(C("poll").sel, "0::");
  assert.strictEqual(C("select", { id: "zz", all: true }).ok, false);
});
check("select track forward / backward, all tracks or one", function () {
  var g = Fake.demo(), c5 = { app: g.app }; c5.$ = { global: c5 }; vm.createContext(c5); vm.runInContext(SRC, c5);
  function C(n, a) { return JSON.parse(c5.PenyToolkit.nav.call(n, a)); }
  var q = g.seqs[0], names = function () { return q.getSelection().map(function (c) { return c.name; }).sort().join(","); };
  C("select", { id: "1000", from: 12 }); assert.strictEqual(names(), "Music.wav,Nest 1,Title"); // Music spans 12, so it is included
  C("select", { id: "1000", from: 12, kind: "V", track: 0 }); assert.strictEqual(names(), "Nest 1");
  C("select", { id: "1000", from: 4, back: true, kind: "V", track: 0 }); assert.strictEqual(names(), "A001_C003.R3D,IMG_0101.MP4");
  var snap2 = C("snapshot"); assert.strictEqual(snap2.sel.length, 2);
});
check("target: one track, all on, all off", function () {
  var g = Fake.demo(), c6 = { app: g.app }; c6.$ = { global: c6 }; vm.createContext(c6); vm.runInContext(SRC, c6);
  function C(n, a) { return JSON.parse(c6.PenyToolkit.nav.call(n, a)); }
  var r = C("target", { tracks: [{ kind: "V", track: 1, on: true }] });
  assert.deepStrictEqual(r.tracks.filter(function (t) { return t.targeted; }).map(function (t) { return t.k + t.i; }), ["V1"]);
  r = C("target", { all: true, on: true }); assert.strictEqual(r.tracks.filter(function (t) { return t.targeted; }).length, 5);
  r = C("target", { all: true, on: false }); assert.strictEqual(r.tracks.filter(function (t) { return t.targeted; }).length, 0);
  assert.strictEqual(C("snapshot").video[0].targeted, false);
});
function fresh() { var g = Fake.demo(), c = { app: g.app, qe: g.qe }; c.$ = { global: c }; vm.createContext(c); vm.runInContext(SRC, c); return { g: g, C: function (n, a) { return JSON.parse(c.PenyToolkit.nav.call(n, a)); } }; }
check("snapshot extras: in point, speed, offline, proxy, fx, nest target, transitions, markers, in/out", function () {
  var x = fresh(), s = x.C("snapshot"), v1 = s.video[0].clips;
  assert.strictEqual(v1[1].i, 10); assert.strictEqual(v1[1].sp, 0.5); assert.deepStrictEqual(v1[0].fx, ["Lumetri Color"]); assert.deepStrictEqual(v1[1].fx, []);
  assert.strictEqual(v1[0].px, "/media/red/Proxies/A001_C003_Proxy.mov"); assert.strictEqual(s.video[2].clips[0].off, true);
  assert.strictEqual(v1[3].nest, "1001"); assert.deepStrictEqual(s.video[0].tr, [[3.5, 4.5]]);
  assert.deepStrictEqual(s.markers, []); assert.deepStrictEqual(s.io, { a: 0, b: 20, set: false });
  assert.strictEqual(x.C("snapshot", { fx: false }).video[0].clips[0].fx, undefined);
});
check("markers: add, signature changes, remove", function () {
  var x = fresh(), sig0 = x.C("poll").sig;
  var r = x.C("marker", { id: "1000", t: 5.013 }); assert.strictEqual(r.markers.length, 1); assert(Math.abs(r.markers[0].s - 5) < 1e-9);
  assert.notStrictEqual(x.C("poll").sig, sig0);
  r = x.C("marker", { id: "1000", t: 5, remove: true }); assert.strictEqual(r.removed, 1); assert.strictEqual(r.markers.length, 0);
});
check("in / out: set, read back, clear", function () {
  var x = fresh(), r = x.C("inout", { id: "1000", "in": 2.01, out: 9 });
  assert(Math.abs(r.io.a - 2.0) < 1e-9 || Math.abs(r.io.a - 2.04) < 1e-9, r.io.a); assert.strictEqual(r.io.b, 9); assert.strictEqual(r.io.set, true);
  r = x.C("inout", { id: "1000", clearIn: true, clearOut: true }); assert.deepStrictEqual(r.io, { a: 0, b: 20, set: false });
});
check("linked selection selects the linked audio too", function () {
  var x = fresh(), q = x.g.seqs[0];
  x.C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }], linked: true });
  assert.deepStrictEqual(q.getSelection().map(function (c) { return c.name; }).sort(), ["A001_C003.R3D", "A001_C003.R3D"]);
  x.C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 4 }] });
  assert.strictEqual(q.getSelection().length, 1);
});
check("track output (eye / mute)", function () {
  var x = fresh(); assert.strictEqual(x.C("output", { id: "1000", kind: "V", track: 2, off: false }).muted, false);
  assert.strictEqual(x.C("output", { id: "1000", kind: "A", track: 1, off: true }).muted, true);
});
check("double-click: nest opens at the matching frame, a clip goes to the Source Monitor", function () {
  var x = fresh(), r = x.C("openClip", { id: "1000", kind: "V", track: 0, s: 12, t: 13.52 });
  assert.strictEqual(r.ok, true); assert.strictEqual(x.g.app.project.activeSequence.name, "Selects"); assert(Math.abs(x.g.seqs[1]._pos - 2.52) < 1e-9, x.g.seqs[1]._pos);
  var y = fresh(); assert.strictEqual(y.C("openClip", { id: "1000", kind: "V", track: 0, s: 4 }).source, true); assert(y.g.log.indexOf("source IMG_0101.MP4") >= 0);
});
check("play / stop through the QE player", function () {
  var x = fresh(); x.C("play", { speed: 1 }); x.C("play", { speed: -2 }); x.C("play", { speed: 0 }); assert.deepStrictEqual(x.g.played, [1, -2, 0]);
});
check("grade probe: reads every effect and property of the selected video clips, changes nothing", function () {
  var x = fresh(), q = x.g.seqs[0];
  x.C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }], linked: true });
  var before = x.g.log.length, r = x.C("gradeProbe", {});
  assert.strictEqual(r.ok, true); assert.strictEqual(r.clips.length, 1, "video only");
  var lum = r.clips[0].fx.filter(function (f) { return f.name === "Lumetri Color"; })[0];
  assert.strictEqual(lum.match, "AE.ADBE Lumetri"); assert.deepStrictEqual(lum.props[0], [0, "Exposure", "0.5", 0]);
  assert.strictEqual(r.clips[0].src.getInputLUTID, "n/a");
  assert.strictEqual(x.g.log.length, before, "no writes");
  assert.strictEqual(x.C("gradeProbe", { all: true }).clips.length, 7);
});
check("off video tracks are never selected, not even as a linked clip (Color mode comparison)", function () {
  var x = fresh(), q = x.g.seqs[0];
  // link the V3 B-roll to the V1 R3D, like a synced/linked angle
  q.videoTracks[2].clips[0]._link = "L1";
  x.C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }], linked: true, skip: ["V3"] });
  assert.deepStrictEqual(q.getSelection().map(function (c) { return c.name; }).sort(), ["A001_C003.R3D", "A001_C003.R3D"]);
  x.C("select", { id: "1000", all: true, skip: ["V2", "V3"] });
  var names = q.getSelection().map(function (c) { return c.name; });
  assert(names.indexOf("Adjustment Layer") < 0 && names.indexOf("B-roll off") < 0 && names.indexOf("Music.wav") >= 0, names.join());
});
check("linked selection brings linked sound only, never a linked video angle on another track (Lee's V1 MXF + V2 R3D)", function () {
  var x = fresh(), q = x.g.seqs[0];
  q.videoTracks[1].clips[0]._link = "L1"; // V2 adjustment stands in for a second angle linked to the V1 R3D
  x.C("select", { id: "1000", items: [{ kind: "V", track: 0, s: 0 }], linked: true });
  var sel = q.getSelection();
  assert.deepStrictEqual(sel.map(function (c) { return c.name + ":" + c.mediaType; }).sort(), ["A001_C003.R3D:Audio", "A001_C003.R3D:Video"]);
});
check("camera labels: label a camera's project items, remember the old labels, put them back", function () {
  var x = fresh(), q = x.g.seqs[0], pi = q.videoTracks[0].clips[1].projectItem;
  var r = x.C("camLabel", { paths: ["/media/canon/IMG_0101.MP4"], label: 11 });
  assert.strictEqual(r.labelled, 1); assert.deepStrictEqual(r.changed, { "pi-IMG_0101.MP4": 1 }); assert.strictEqual(pi.getColorLabel(), 11);
  r = x.C("camLabel", { restore: r.changed }); assert.strictEqual(r.restored, 1); assert.strictEqual(pi.getColorLabel(), 1);
});

// ---- Clear colour ----
// Live component list on a fake clip; domRemove gives each component a remove() like a DOM that has one.
function setFx(it, names, domRemove) {
  var arr = names.map(function (n) {
    var mn = n === "Color Mode Effect" ? "AE.ADBE CompoundComponent" : n === "Lumetri Color" ? "AE.ADBE Lumetri" : "AE.ADBE " + n;
    var c = { displayName: n, matchName: mn, properties: { numItems: 0 } };
    if (domRemove) c.remove = function () { arr.splice(arr.indexOf(c), 1); };
    return c;
  });
  var o = {}; Object.defineProperty(o, "numItems", { get: function () { return arr.length; } });
  for (var i = 0; i < 20; i++) (function (i) { Object.defineProperty(o, i, { get: function () { return arr[i]; } }); }(i));
  it.components = o; it._arr = arr; return arr;
}
// QE mirror of the DOM video tracks; each QE effect's remove() takes the same-named DOM component off.
function fakeQE(x, qeRemove) {
  var q = x.g.seqs[0];
  x.g.qe.project.getActiveSequence = function () {
    return { numVideoTracks: q.videoTracks.numTracks, getVideoTrackAt: function (t) {
      var cs = q.videoTracks[t].clips;
      return { numItems: cs.numItems, getItemAt: function (i) {
        var it = cs[i];
        var qi = { type: "Clip", name: it.name, start: { ticks: it.start.ticks }, getComponentAt: function (k) {
          var c = it._arr[k], o = { name: c.displayName };
          if (qeRemove) o.remove = function () { it._arr.splice(it._arr.indexOf(c), 1); };
          else o.reflect = { methods: [{ name: "getParamValue" }, { name: "setParamValue" }] };
          return o;
        } };
        Object.defineProperty(qi, "numComponents", { get: function () { return it._arr.length; } });
        return qi;
      } };
    } };
  };
}
function colourSetup(domRemove) {
  var x = fresh(), q = x.g.seqs[0], v = q.videoTracks;
  setFx(v[0].clips[0], ["Opacity", "Motion", "Color Mode Effect", "Lumetri Color", "Lumetri Color", "Gaussian Blur"], domRemove);
  setFx(v[0].clips[1], ["Opacity", "Motion", "Color Mode Effect"], domRemove);
  setFx(v[0].clips[2], ["Opacity", "Motion"], domRemove);
  [v[0].clips[0], v[0].clips[1], v[0].clips[2], q.audioTracks[0].clips[0]].forEach(function (c) { c._sel = true; });
  return x;
}
function left(it) { return it._arr.map(function (c) { return c.displayName; }).join(","); }
check("clear colour dry run: counts selected video clips with colour, changes nothing", function () {
  var x = colourSetup(true), v = x.g.seqs[0].videoTracks[0].clips;
  var r = x.C("clearColour", { id: "1000", dry: true });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.clips, 3, "audio not counted"); assert.strictEqual(r.graded, 2); assert.strictEqual(r.effects, 4);
  assert.strictEqual(left(v[0]), "Opacity,Motion,Color Mode Effect,Lumetri Color,Lumetri Color,Gaussian Blur");
});
check("clear colour by DOM remove(): Color mode grade + Lumetris gone, Motion/Opacity/other effects stay", function () {
  var x = colourSetup(true), v = x.g.seqs[0].videoTracks[0].clips;
  var sig = x.C("clearColour", { id: "1000", dry: true }).sig;
  var r = x.C("clearColour", { id: "1000", expect: sig });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.cleared, 2); assert.strictEqual(r.removed, 4); assert.deepStrictEqual(r.failed, []); assert.deepStrictEqual(r.how, { dom: 1 });
  assert.strictEqual(left(v[0]), "Opacity,Motion,Gaussian Blur"); assert.strictEqual(left(v[1]), "Opacity,Motion");
});
check("clear colour falls back to QE remove() when the DOM has none", function () {
  var x = colourSetup(false), v = x.g.seqs[0].videoTracks[0].clips; fakeQE(x, true);
  var r = x.C("clearColour", { id: "1000" });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.cleared, 2); assert.deepStrictEqual(r.how, { qe: 1 });
  assert.strictEqual(left(v[0]), "Opacity,Motion,Gaussian Blur");
});
check("clear colour with no way to remove: ok false, nothing changed, says why", function () {
  var x = colourSetup(false), v = x.g.seqs[0].videoTracks[0].clips; fakeQE(x, false);
  var r = x.C("clearColour", { id: "1000" });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.cleared, 0); assert.strictEqual(r.failed.length, 2);
  assert(/no remove\(\) on QE effect \(has: getParamValue,setParamValue\)/.test(r.error), r.error);
  assert.strictEqual(left(v[1]), "Opacity,Motion,Color Mode Effect");
});
check("clear colour refuses when the selection changed since the count", function () {
  var x = colourSetup(true), v = x.g.seqs[0].videoTracks[0].clips;
  var sig = x.C("clearColour", { id: "1000", dry: true }).sig;
  v[0]._sel = false;
  var r = x.C("clearColour", { id: "1000", expect: sig });
  assert.strictEqual(r.ok, false); assert(/selection changed/.test(r.error)); assert.strictEqual(left(v[1]), "Opacity,Motion,Color Mode Effect");
});
console.log(pass + " passed (all)");
