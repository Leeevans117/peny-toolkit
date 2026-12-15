// A fake Premiere for testing Duck music offline: sequences with audio tracks and clips
// whose Volume > Level holds a value or keyframes, QE with staticClipGain (writes ignored
// unless gainWrites is set, as Sound Pass found in the real one), Sequence.clone, and the
// $ / File globals core.jsx and premiere.jsx use. Loads core/core.jsx and the skill's
// premiere.jsx in a vm context. Records every change (mutations) and refuses saves.
var fs = require("fs"), path = require("path"), vm = require("vm");
var ROOT = path.join(__dirname, "..", "..");
var TPS = 254016000000;

function list(arr, key) { var o = arr.slice(); o[key] = arr.length; return o; }
function time(sec) { return { seconds: sec, ticks: String(Math.round(sec * TPS)) }; }

function make(opts) {
  var mutations = [], nextId = 100;
  function mut(m) { mutations.push(m); }
  function levelParam(owner, rawValue) {
    var p = { displayName: "Level", _value: rawValue, _tv: false, _keys: [] };
    p.isTimeVarying = function () { return p._tv; };
    p.setTimeVarying = function (v) { mut("timeVarying " + owner.name + " " + v); if (!v) p._keys = []; p._tv = !!v; };
    p.getValue = function () { return p._value; };
    p.setValue = function (v) { mut("setValue " + owner.name); p._value = Number(v); };
    p.addKey = function (t) { mut("addKey " + owner.name); if (!p._tv) throw new Error("addKey on a param that is not time-varying"); if (!p._find(t)) { p._keys.push({ t: t.seconds, v: p._value }); p._keys.sort(function (a, b) { return a.t - b.t; }); } };
    p._find = function (t) { for (var i = 0; i < p._keys.length; i++) if (Math.abs(p._keys[i].t - t.seconds) < 1e-6) return p._keys[i]; return null; };
    p.setValueAtKey = function (t, v) { var k = p._find(t); if (!k) throw new Error("no key at " + t.seconds); k.v = Number(v); };
    p.getValueAtKey = function (t) { var k = p._find(t); return k ? k.v : 0; };
    p.getKeys = function () { return p._tv ? p._keys.map(function (k) { return { seconds: k.t }; }) : null; };
    p.removeKey = function (t) { mut("removeKey " + owner.name); var k = p._find(t); if (!k) throw new Error("no key at " + t.seconds); p._keys.splice(p._keys.indexOf(k), 1); };
    // Linear between keys in raw value, held before the first and after the last.
    p.getValueAtTime = function (t) {
      var ks = p._keys, x = t.seconds;
      if (!p._tv || !ks.length) return p._value;
      if (x <= ks[0].t) return ks[0].v;
      for (var i = 1; i < ks.length; i++) if (x <= ks[i].t) return ks[i - 1].v + (ks[i].v - ks[i - 1].v) * (x - ks[i - 1].t) / (ks[i].t - ks[i - 1].t);
      return ks[ks.length - 1].v;
    };
    p.setKeys = function (keys) { p._tv = true; p._keys = keys.map(function (k) { return { t: k[0], v: k[1] }; }); };
    return p;
  }
  function clip(c) {
    var id = nextId++, it = { name: c.name, nodeId: "n" + id, start: time(c.start), end: time(c.end), inPoint: time(c["in"] || 0), disabled: !!c.disabled,
      _gain: c.gain === undefined ? 0 : c.gain, _speed: c.speed || 1, _media: c.media || "/media/" + c.name, _nest: c.nest || null };
    var lv = levelParam(it, Math.pow(10, ((c.volume === undefined ? 0 : c.volume) - 15) / 20));
    it.components = list([{ displayName: "Volume", properties: list([{ displayName: "Bypass" }, lv], "numItems") }], "numItems");
    it.projectItem = { name: c.name, nodeId: c.nest ? c.nest.projectItem.nodeId : "p" + id, isSequence: function () { return !!it._nest; }, getMediaPath: function () { return it._nest ? "" : it._media; } };
    it.getSpeed = function () { return it._speed; };
    it.isSpeedReversed = function () { return false; };
    it._level = lv;
    return it;
  }
  function seq(name, layout) {
    var id = String(nextId++), s = { name: name, sequenceID: id, timebase: String(TPS / 25), end: "0" };
    var endSec = 0;
    layout.forEach(function (t) { (t.clips || []).forEach(function (c) { if (c.end > endSec) endSec = c.end; }); });
    s.end = String(Math.round(endSec * TPS));
    // In/Out: unmarked reads as 0 / 0 (opts.inOut [a, b] marks them on the original).
    s._in = 0; s._out = 0;
    s.getInPointAsTime = function () { return time(s._in); };
    s.getOutPointAsTime = function () { return time(s._out); };
    s.getInPoint = function () { return String(s._in); };
    s.getOutPoint = function () { return String(s._out); };
    s.setInPoint = function (v) { mut("setInPoint " + v); s._in = Number(v) > 1e6 ? Number(v) / TPS : Number(v); };
    s.setOutPoint = function (v) { mut("setOutPoint " + v); s._out = Number(v) > 1e6 ? Number(v) / TPS : Number(v); };
    s.projectItem = { nodeId: "s" + id, name: name };
    s.videoTracks = list([], "numTracks");
    s.audioTracks = list(layout.map(function (t) {
      var clips = list((t.clips || []).map(clip), "numItems");
      return { name: t.name, _muted: !!t.muted, clips: clips, isMuted: function () { return this._muted; }, setMute: function (v) { mut("mute"); this._muted = !!Number(v); } };
    }), "numTracks");
    // Renders (opts.render(seq, path): the test writes the wav it "plays" for In to Out).
    s.exportAsMediaDirect = function (p) { mut("export " + s.name); if (!opts.render) throw new Error("no render in this fake"); opts.render(s, p); return "ok"; };
    s.clone = function () {
      var c = seq(s.name + " Copy", layout);
      c._in = s._in; c._out = s._out;
      // The copy plays the same clips: same gains and Volume.
      for (var t = 0; t < s.audioTracks.numTracks; t++) for (var i = 0; i < s.audioTracks[t].clips.numItems; i++) {
        var a = s.audioTracks[t].clips[i], b = c.audioTracks[t].clips[i];
        b._gain = a._gain; b._level._value = a._level._value; b._level._tv = a._level._tv; b._level._keys = a._level._keys.map(function (k) { return { t: k.t, v: k.v }; });
      }
      seqs.push(c); seqs.numSequences = seqs.length;
      mut("clone " + s.name);
      return true;
    };
    return s;
  }
  var seqs = list([], "numSequences");
  (opts.nested || []).forEach(function (n) { var s = seq(n.name, n.layout); seqs.push(s); seqs.numSequences = seqs.length; n.seq = s; });
  var main = seq(opts.name || "Ep", opts.layout);
  if (opts.inOut) { main._in = opts.inOut[0]; main._out = opts.inOut[1]; }
  seqs.push(main); seqs.numSequences = seqs.length;
  var project = { name: "Fake.prproj", sequences: seqs, activeSequence: main,
    openSequence: function (id) { for (var i = 0; i < seqs.length; i++) if (seqs[i].sequenceID === id) { project.activeSequence = seqs[i]; return true; } return false; },
    save: function () { mut("SAVE"); throw new Error("tests never save"); }, saveAs: function () { mut("SAVE"); throw new Error("tests never save"); } };
  var app = { project: project, enableQE: function () {} };
  // Media Encoder (opts.ame): renders at once and leaves the job note core/ame.js waits for.
  if (opts.ame) app.encoder = { bind: function () {}, launchEncoder: function () {}, startBatch: function () {},
    encodeSequence: function (s, out) {
      var id = "job" + (nextId++);
      mut("ame " + s.name);
      setTimeout(function () {
        var ok = true, err = "";
        try { if (opts.ame === "fail") throw new Error("encoder error"); opts.render(s, out); } catch (e) { ok = false; err = String(e); }
        fs.mkdirSync("/tmp/peny-toolkit/ame", { recursive: true });
        fs.writeFileSync("/tmp/peny-toolkit/ame/" + id + ".json", JSON.stringify({ ok: ok, path: ok ? out : "", error: err }));
      }, 20);
      return id;
    } };
  var qe = { project: {
    getActiveSequence: function () {
      var s = project.activeSequence;
      return { name: s.name, getAudioTrackAt: function (t) {
        var cl = s.audioTracks[t].clips;
        return { numItems: cl.numItems, getItemAt: function (i) {
          var it = cl[i], q = { type: "Clip", start: it.start };
          Object.defineProperty(q, "staticClipGain", { get: function () { return it._gain; },
            set: function (v) { mut("staticClipGain " + it.name + " " + v); if (opts.gainWrites) it._gain = Number(v); } });
          return q;
        } };
      } };
    } } };
  return { app: app, qe: qe, project: project, main: main, mutations: mutations, seqs: seqs };
}

function load(opts) {
  var P = make(opts);
  var skillFile = path.join(ROOT, "skills", "music-duck", "premiere.jsx");
  var ctx = { app: P.app, qe: P.qe, Time: function () { this.seconds = 0; } };
  function FakeFile(p) { this.fsName = String(p); this.exists = fs.existsSync(this.fsName); }
  FakeFile.prototype.open = function () { return false; };
  FakeFile.prototype.close = function () {}; FakeFile.prototype.writeln = function () {};
  Object.defineProperty(FakeFile.prototype, "parent", { get: function () { return new FakeFile(path.dirname(this.fsName)); } });
  ctx.File = function (p) { return new FakeFile(p); };
  ctx.$ = { sleep: function () {}, fileName: skillFile, evalFile: function (f) { run(f.fsName || String(f)); }, writeln: function () {} };
  ctx.$.global = ctx;
  vm.createContext(ctx);
  function run(file) { vm.runInContext(fs.readFileSync(file, "utf-8"), ctx, { filename: file }); }
  run(path.join(ROOT, "core", "core.jsx"));
  run(skillFile);
  // The panel's api.evalSkill: the same JSON round trip main.js makes.
  function evalSkill(params) {
    var raw = ctx.PenyToolkit.run("music-duck", JSON.parse(JSON.stringify(params)));
    return Promise.resolve(JSON.parse(raw));
  }
  return { P: P, ctx: ctx, evalSkill: evalSkill };
}

module.exports = { load: load, TPS: TPS, ROOT: ROOT };
