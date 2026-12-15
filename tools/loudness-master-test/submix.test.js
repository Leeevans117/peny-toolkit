// Mastering submix tracks (Lee, 15 Dec 2026, chose "Real submix tracks, I route"): runs the real
// core.jsx + loudness-master/premiere.jsx against a small fake Premiere (clone, QE addTracks with
// submixes) and the panel flow (make MIX and stop; on a MIX, master it).
//   node --test tools/loudness-master-test/submix.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), path = require("path"), vm = require("vm");
var ROOT = path.join(__dirname, "..", ".."), TPS = 254016000000;
function list(a, k) { var o = a.slice(); o[k] = a.length; return o; }
function time(s) { return { seconds: s, ticks: String(Math.round(s * TPS)) }; }

// opts.domShowsSubmix: the DOM's audioTracks list the new submixes; opts.qeCounts: QE has
// numSubmixTracks; opts.rename: track names can be set; opts.short: QE adds only one.
function fake(opts) {
  var nid = 1, seqs = list([], "numSequences"), calls = [];
  function track(name, clips) {
    var tr = { _name: name, _clips: (clips || []).map(function (c) { return { name: c.name, nodeId: "c" + (nid++), start: time(c.start), end: time(c.end) }; }) };
    Object.defineProperty(tr, "name", { get: function () { return tr._name; }, set: function (v) { if (opts.rename !== false) tr._name = String(v); } });
    Object.defineProperty(tr, "clips", { get: function () { return list(tr._clips, "numItems"); } });
    return tr;
  }
  function seq(name, v, a) {
    var s = { _name: name, sequenceID: "s" + (nid++), _sub: 0 };
    Object.defineProperty(s, "name", { get: function () { return s._name; }, set: function (x) { s._name = String(x); } });
    s.projectItem = { name: name, nodeId: "p" + (nid++) };
    s._v = v.map(function (t) { return track("V", t); }); s._a = a.map(function (t) { return track(t.name, t.clips); });
    Object.defineProperty(s, "videoTracks", { get: function () { return list(s._v, "numTracks"); } });
    Object.defineProperty(s, "audioTracks", { get: function () { return list(s._a, "numTracks"); } });
    s.end = "0";
    s.clone = function () { var c = seq(s.name + " Copy", v, a); seqs.push(c); seqs.numSequences = seqs.length; return true; };
    return s;
  }
  var main = seq("Ep3", [[{ name: "shot", start: 0, end: 10 }]], [{ name: "Audio 1", clips: [{ name: "song", start: 0, end: 10 }] }, { name: "Tony", clips: [{ name: "t", start: 1, end: 5 }] }]);
  seqs.push(main); seqs.numSequences = 1;
  var project = { name: "Fake.prproj", sequences: seqs, activeSequence: main,
    openSequence: function (id) { for (var i = 0; i < seqs.length; i++) if (seqs[i].sequenceID === id) project.activeSequence = seqs[i]; return true; },
    save: function () { throw new Error("never save"); } };
  var app = { project: project, enableQE: function () {} };
  var qe = { project: { getActiveSequence: function () {
    var s = project.activeSequence, q = { name: s.name,
      addTracks: function () {
        var args = [].slice.call(arguments); calls.push(args);
        var n = opts.short ? 1 : args[5]; s._sub += n;
        if (opts.domShowsSubmix) for (var i = 0; i < n; i++) s._a.push(track("Submix " + (i + 1), []));
      } };
    if (opts.qeCounts) q.numSubmixTracks = s._sub;
    return q;
  } } };
  var file = path.join(ROOT, "skills", "loudness-master", "premiere.jsx");
  var ctx = { app: app, qe: qe, Time: function () {} };
  ctx.File = function (p) { return { fsName: p, exists: false, open: function () { return false; }, close: function () {}, writeln: function () {} }; };
  ctx.$ = { sleep: function () {}, fileName: file, writeln: function () {} }; ctx.$.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "core", "core.jsx"), "utf-8"), ctx);
  vm.runInContext(fs.readFileSync(file, "utf-8"), ctx);
  return { run: function (p) { return JSON.parse(ctx.PenyToolkit.run("loudness-master", JSON.parse(JSON.stringify(p)))); }, main: main, seqs: seqs, project: project, calls: calls };
}

test("submix: MIX copy gets 3 stereo submixes at the bottom, named where the DOM lists them; original unchanged", function () {
  var f = fake({ domShowsSubmix: true, qeCounts: true });
  var r = f.run({ action: "submix" });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.details.mix, "Ep3 MIX TOOLKIT COPY"); assert.equal(r.details.added, 3);
  assert.deepEqual(f.calls, [[0, 1, 0, 1, 2, 3, 1, 0]]);
  var mix = f.project.activeSequence;
  assert.equal(mix.name, "Ep3 MIX TOOLKIT COPY");
  assert.deepEqual(mix._a.slice(2).map(function (t) { return t.name; }), ["Dialogue", "Music", "SFX"]);
  assert.match(r.summary, /named Dialogue, Music and SFX/);
  assert.equal(f.main.name, "Ep3"); assert.equal(f.main._a.length, 2); assert.equal(f.main._sub, 0);
  // On the MIX: nothing added.
  var r2 = f.run({ action: "submix" });
  assert.equal(r2.ok, true); assert.equal(r2.details.made, false); assert.equal(f.calls.length, 1);
});

test("submix: DOM does not list submixes and QE gives no count: made, and says to name them", function () {
  var f = fake({});
  var r = f.run({ action: "submix" });
  assert.equal(r.ok, true, r.error);
  assert.match(r.summary, /name them Dialogue, Music and SFX/); assert.match(r.summary, /no submix count/);
});

test("submix: QE says fewer than 3 were added: stops and says so", function () {
  var f = fake({ qeCounts: true, short: true });
  var r = f.run({ action: "submix" });
  assert.equal(r.ok, false); assert.match(r.error, /added 1 submix/);
});

test("panel: Master for YouTube on a plain sequence makes the MIX and stops; on a MIX it masters; unticked masters as before", async function () {
  var calls = [], made = true;
  var mod = require(path.join(ROOT, "skills", "loudness-master", "panel.js"))({ skillDir: path.join(ROOT, "skills", "loudness-master"),
    status: function () {}, log: function () {}, progress: function () {},
    evalSkill: function (p) { calls.push(p.action); if (p.action === "submix") return Promise.resolve({ ok: true, summary: "Made \"Ep3 MIX TOOLKIT COPY\" with 3 submix tracks.", details: { made: made } }); return Promise.resolve({ ok: false, error: "stop here" }); } });
  var r = await mod.actions.youtube({});
  assert.equal(r.ok, true); assert.match(r.summary, /route each track's output/); assert.deepEqual(calls, ["submix"]);
  calls.length = 0; made = false;
  await mod.actions.youtube({});
  assert.deepEqual(calls, ["submix", "prepare"]);
  calls.length = 0;
  await mod.actions.youtube({ submix: false });
  assert.deepEqual(calls, ["prepare"]);
  calls.length = 0; made = true;
  var s = await mod.actions.submixes({});
  assert.equal(s.ok, true); assert.match(s.summary, /Audio Track Mixer/); assert.deepEqual(calls, ["submix"]);
});
