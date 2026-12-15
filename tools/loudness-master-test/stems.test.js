// Mastering "stems" (Lee, 15 Dec 2026: Music, SFX and Dialogue submixes): runs the real
// core.jsx + loudness-master/premiere.jsx against a small fake Premiere (sequences, clips,
// clone, remove, createNewSequenceFromClips, overwriteClip, QE addTracks).
//   node --test tools/loudness-master-test/stems.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), path = require("path"), vm = require("vm");
var ROOT = path.join(__dirname, "..", ".."), TPS = 254016000000;
function list(a, k) { var o = a.slice(); o[k] = a.length; return o; }
function time(s) { return { seconds: s, ticks: String(Math.round(s * TPS)) }; }

function fake(opts) {
  var nid = 1, seqs = list([], "numSequences"), log = [];
  function track(kind, name, clips, owner) {
    var tr = { _name: name, _clips: [] };
    Object.defineProperty(tr, "name", { get: function () { return tr._name; }, set: function (v) { if (opts.renameTracks !== false) tr._name = String(v); } });
    Object.defineProperty(tr, "clips", { get: function () { return list(tr._clips, "numItems"); } });
    tr.overwriteClip = function (pi, at) {
      log.push("overwrite " + name);
      var src = null; for (var i = 0; i < seqs.length; i++) if (seqs[i].projectItem === pi) src = seqs[i];
      tr._clips.push(clip({ name: pi.name, start: Number(at), end: Number(at) + (src ? src._end : 10), item: pi }, tr));
    };
    (clips || []).forEach(function (c) { tr._clips.push(clip(c, tr)); });
    return tr;
  }
  function clip(c, tr) {
    var it = { name: c.name, nodeId: "c" + (nid++), start: time(c.start), end: time(c.end), components: list([], "numItems"),
      projectItem: c.item || { name: c.name, nodeId: "m" + (nid++), isSequence: function () { return false; } } };
    it.remove = function () { var i = tr._clips.indexOf(it); if (i >= 0) tr._clips.splice(i, 1); };
    return it;
  }
  function seq(name, v, a) {
    var s = { _name: name, sequenceID: "s" + (nid++), _v: v, _a: a };
    Object.defineProperty(s, "name", { get: function () { return s._name; }, set: function (x) { s._name = String(x); s.projectItem.name = String(x); } });
    s.projectItem = { name: name, nodeId: "p" + (nid++), type: 1, isSequence: function () { return true; } };
    s.videoTracks = list(v.map(function (t, i) { return track("v", "Video " + (i + 1), t, s); }), "numTracks");
    s.audioTracks = list(a.map(function (t) { return track("a", t.name, t.clips, s); }), "numTracks");
    s._end = 0; [].concat.apply([], v.concat(a.map(function (t) { return t.clips; }))).forEach(function (c) { if (c.end > s._end) s._end = c.end; });
    s.end = String(Math.round(s._end * TPS));
    s.clone = function () {
      var c = seq(s.name + " Copy", s._v.map(function (t, i) { return s.videoTracks[i]._clips.map(function (k) { return { name: k.name, start: k.start.seconds, end: k.end.seconds }; }); }),
        s._a.map(function (t, i) { return { name: s.audioTracks[i].name, clips: s.audioTracks[i]._clips.map(function (k) { return { name: k.name, start: k.start.seconds, end: k.end.seconds }; }) }; }));
      add(c); return true;
    };
    return s;
  }
  function add(s) { seqs.push(s); seqs.numSequences = seqs.length; root.children.push(s.projectItem); root.children.numItems = root.children.length; }
  var root = { nodeId: "root", children: list([], "numItems") };
  var main = seq(opts.name || "Ep3", opts.video, opts.audio);
  add(main);
  var project = { name: "Fake.prproj", rootItem: root, sequences: seqs, activeSequence: main,
    openSequence: function (id) { for (var i = 0; i < seqs.length; i++) if (seqs[i].sequenceID === id) project.activeSequence = seqs[i]; return true; },
    createNewSequenceFromClips: function (name, items) {
      var src = null; for (var i = 0; i < seqs.length; i++) if (seqs[i].projectItem === items[0]) src = seqs[i];
      var hasV = src && src.videoTracks[0] && src._v.some(function (t, k) { return src.videoTracks[k]._clips.length; });
      var aT = []; for (var n = 0; n < (opts.mixAudioTracks || 1); n++) aT.push({ name: "Audio " + (n + 1), clips: [] });
      var s = seq(name, [hasV ? [] : []], aT);
      s.videoTracks[0]._clips.push(clip({ name: src.name, start: 0, end: src._end, item: items[0] }, s.videoTracks[0]));
      s.audioTracks[0]._clips.push(clip({ name: src.name, start: 0, end: src._end, item: items[0] }, s.audioTracks[0]));
      add(s); project.activeSequence = s; return s;
    },
    save: function () { throw new Error("never save"); } };
  var app = { project: project, enableQE: function () {} };
  var qe = { project: { getActiveSequence: function () { var s = project.activeSequence; return { name: s.name,
    addTracks: function (v, vi, na, type, ai) { log.push("addTracks " + na + " type " + type); for (var i = 0; i < na; i++) { s._a.push({}); var arr = [].slice.call(s.audioTracks, 0, s.audioTracks.numTracks); arr.push(track("a", "Audio " + (arr.length + 1), [], s)); s.audioTracks = list(arr, "numTracks"); } } }; } } };
  var file = path.join(ROOT, "skills", "loudness-master", "premiere.jsx");
  var ctx = { app: app, qe: qe, ProjectItemType: { BIN: 2 }, Time: function () {} };
  ctx.File = function (p) { return { fsName: p, exists: false, open: function () { return false; }, close: function () {}, writeln: function () {} }; };
  ctx.$ = { sleep: function () {}, fileName: file, writeln: function () {} }; ctx.$.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "core", "core.jsx"), "utf-8"), ctx);
  vm.runInContext(fs.readFileSync(file, "utf-8"), ctx);
  return { run: function (p) { return JSON.parse(ctx.PenyToolkit.run("loudness-master", JSON.parse(JSON.stringify(p)))); }, main: main, seqs: seqs, project: project, log: log };
}
function c(n, a, b) { return { name: n, start: a, end: b }; }
// Ep: A1 music, A2 SFX, A3 dialogue, A4 NAT dialogue, A5 SFX; picture on V1.
function layout() {
  return { video: [[c("shot1", 0, 50), c("shot2", 50, 100)]],
    audio: [{ name: "Audio 1", clips: [c("song", 0, 90)] }, { name: "Audio 2", clips: [c("whoosh", 3, 4)] },
      { name: "Tony", clips: [c("tony1", 5, 20), c("tony2", 30, 40)] }, { name: "NAT", clips: [c("nat", 41, 60)] }, { name: "Audio 5", clips: [c("bang", 70, 71)] }] };
}

test("stems: three copies keep only their tracks, MIX holds them on A1 Dialogue, A2 Music, A3 SFX; original unchanged", function () {
  var o = layout(); o.mixAudioTracks = 1;
  var f = fake(o), before = JSON.stringify(f.main.audioTracks[2]._clips.map(function (k) { return k.name; }));
  var r = f.run({ action: "stems", dialogue: [2, 3], music: [0] });
  assert.equal(r.ok, true, r.error);
  var d = r.details;
  assert.equal(d.stems.Dialogue.audioClips, 3); assert.deepEqual(d.stems.Dialogue.tracks, ["A3", "A4"]);
  assert.equal(d.stems.Music.audioClips, 1); assert.deepEqual(d.stems.Music.tracks, ["A1"]);
  assert.equal(d.stems.SFX.audioClips, 2); assert.deepEqual(d.stems.SFX.tracks, ["A2", "A5"]);
  assert.match(d.stems.Dialogue.name, /^Ep3 STEM Dialogue TOOLKIT COPY$/);
  assert.equal(d.mix, "Ep3 MIX TOOLKIT COPY");
  assert.deepEqual(d.layout, ["A1 Dialogue", "A2 Music", "A3 SFX"]);
  var mix = f.project.activeSequence;
  assert.equal(mix.name, "Ep3 MIX TOOLKIT COPY");
  assert.equal(mix.videoTracks[0]._clips.length, 1, "picture from the Dialogue stem");
  // Music and SFX stems have no picture; Dialogue keeps it.
  var byName = {}; for (var i = 0; i < f.seqs.length; i++) byName[f.seqs[i].name] = f.seqs[i];
  assert.equal(byName["Ep3 STEM Music TOOLKIT COPY"].videoTracks[0]._clips.length, 0);
  assert.equal(byName["Ep3 STEM Dialogue TOOLKIT COPY"].videoTracks[0]._clips.length, 2);
  assert.equal(JSON.stringify(f.main.audioTracks[2]._clips.map(function (k) { return k.name; })), before);
  assert.equal(f.main.audioTracks[0]._clips.length, 1); assert.equal(f.main.name, "Ep3");
  assert.ok(f.log.some(function (l) { return /^addTracks/.test(l); }), "tracks added when the MIX had only one");
  // Second run: new names, nothing overwritten.
  f.project.activeSequence = f.main;
  var r2 = f.run({ action: "stems", dialogue: [2, 3], music: [0] });
  assert.equal(r2.ok, true, r2.error); assert.equal(r2.details.mix, "Ep3 MIX (2) TOOLKIT COPY");
  // Run on the MIX itself: used as it is.
  f.project.activeSequence = mix;
  var r3 = f.run({ action: "stems", dialogue: [2], music: [0] });
  assert.equal(r3.ok, true, r3.error); assert.equal(r3.details.made, false);
});

test("stems: MIX already has 3 audio tracks (no tracks added); track names that will not take are said", function () {
  var o = layout(); o.mixAudioTracks = 3; o.renameTracks = false;
  var f = fake(o);
  var r = f.run({ action: "stems", dialogue: [2, 3], music: [0] });
  assert.equal(r.ok, true, r.error);
  assert.ok(!f.log.some(function (l) { return /^addTracks/.test(l); }));
  assert.deepEqual(r.details.layout, ["A1 Dialogue (track name not set)", "A2 Music (track name not set)", "A3 SFX (track name not set)"]);
});

test("stems: a track in both boxes stops before anything is made", function () {
  var f = fake(layout()), n = f.seqs.length;
  var r = f.run({ action: "stems", dialogue: [0, 2], music: [0] });
  assert.equal(r.ok, false); assert.match(r.error, /A1 is in both/); assert.equal(f.seqs.length, n);
});

test("panel: Mastering makes the submixes first, then masters the MIX; unticked masters the sequence as before", async function () {
  var calls = [];
  var mod = require(path.join(ROOT, "skills", "loudness-master", "panel.js"))({ skillDir: path.join(ROOT, "skills", "loudness-master"),
    status: function () {}, log: function () {}, progress: function () {},
    evalSkill: function (p) { calls.push(p); if (p.action === "stems") return Promise.resolve({ ok: true, summary: "Made MIX.", details: {} }); return Promise.resolve({ ok: false, error: "stop here" }); } });
  var r = await mod.actions.youtube({ dialogueTracks: "A5-A18", musicTracks: "A1-A4" });
  assert.deepEqual(calls.map(function (c) { return c.action; }), ["stems", "prepare"]);
  assert.deepEqual(calls[0].dialogue, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]); assert.deepEqual(calls[0].music, [0, 1, 2, 3]);
  calls.length = 0;
  await mod.actions.youtube({ stems: false });
  assert.deepEqual(calls.map(function (c) { return c.action; }), ["prepare"]);
  calls.length = 0;
  var s = await mod.actions.submixes({ dialogueTracks: "A5-A18", musicTracks: "A1-A3" });
  assert.equal(s.ok, true); assert.deepEqual(calls.map(function (c) { return c.action; }), ["stems"]);
  var bad = await mod.actions.submixes({ dialogueTracks: "x" });
  assert.equal(bad.ok, false);
});
