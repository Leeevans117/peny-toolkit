// A fake Premiere for testing Level Dialogue offline. Audio clips play a mono source
// (Float32Array at 48 kHz) through clip gain (QE staticClipGain), every Amplify on the clip
// and Volume > Level (value or keyframes, linear between keys); the sequence render
// (exportAsMediaDirect) mixes the unmuted tracks into a 32-bit float stereo wav, so
// analyse.py measures what the fake "plays". QE addAudioEffect appends the effect at the end
// of the clip's effects, as Sound Pass found in Premiere. Records changes; refuses saves.
var fs = require("fs"), path = require("path"), vm = require("vm");
var ROOT = path.join(__dirname, "..", "..");
var TPS = 254016000000, SR = 48000;

function list(arr, key) { var o = arr.slice(); o[key] = arr.length; return o; }
function time(sec) { return { seconds: sec, ticks: String(Math.round(sec * TPS)) }; }
function raw(db) { return Math.pow(10, (db - 15) / 20); }

function make(opts) {
  var mutations = [], nextId = 100;
  function mut(m) { mutations.push(m); }
  function param(owner, name, value) {
    var p = { displayName: name, _value: value, _tv: false, _keys: [] };
    p.isTimeVarying = function () { return p._tv; };
    p.setTimeVarying = function (v) { mut(owner + " " + name + " timeVarying " + v); if (!v) p._keys = []; p._tv = !!v; };
    p.getValue = function () { return p._value; };
    p.setValue = function (v) { mut(owner + " " + name + " setValue"); p._value = Number(v); };
    p._find = function (t) { for (var i = 0; i < p._keys.length; i++) if (Math.abs(p._keys[i].t - t.seconds) < 1e-6) return p._keys[i]; return null; };
    p.addKey = function (t) { if (!p._tv) throw new Error("addKey when not time-varying"); if (!p._find(t)) { p._keys.push({ t: t.seconds, v: p._value }); p._keys.sort(function (a, b) { return a.t - b.t; }); } };
    p.setValueAtKey = function (t, v) { var k = p._find(t); if (!k) throw new Error("no key at " + t.seconds); k.v = Number(v); mut(owner + " " + name + " setValueAtKey"); };
    p.getValueAtKey = function (t) { var k = p._find(t); return k ? k.v : 0; };
    p.removeKey = function (t) { var k = p._find(t); if (!k) throw new Error("no key at " + t.seconds); p._keys.splice(p._keys.indexOf(k), 1); mut(owner + " " + name + " removeKey"); };
    p.getValueAtTime = function (t) { return p.at(t.seconds); };
    p.getKeys = function () { return p._tv ? p._keys.map(function (k) { return { seconds: k.t }; }) : null; };
    p.at = function (tSrc) { // value at a source time
      if (!p._tv || !p._keys.length) return p._value;
      var k = p._keys;
      if (tSrc <= k[0].t) return k[0].v;
      for (var i = 1; i < k.length; i++) if (tSrc <= k[i].t) return k[i - 1].v + (k[i].v - k[i - 1].v) * (tSrc - k[i - 1].t) / (k[i].t - k[i - 1].t);
      return k[k.length - 1].v;
    };
    return p;
  }
  function component(owner, name, props) { return { displayName: name, properties: list(props, "numItems") }; }
  function amplify(owner, db) {
    return component(owner, "Amplify", [param(owner, "Bypass", false), param(owner, "Left", 2 / 3 + db / 144), param(owner, "Right", 2 / 3 + db / 144), param(owner, "Link Sliders", true)]);
  }
  // Hard Limiter as Premiere lists it (Bypass first; Input Boost 2/3 = 0 dB, 150 dB per unit;
  // Maximum Amplitude 1 = 0 dB, 100 dB per unit).
  function limiter(owner) {
    return component(owner, "Hard Limiter", [param(owner, "Bypass", false), param(owner, "Maximum Amplitude", 1), param(owner, "Input Boost", 2 / 3),
      param(owner, "Look-Ahead Time", 0.5), param(owner, "Release Time", 0.5)]);
  }
  function clip(c) {
    var id = nextId++, it = { name: c.name, nodeId: "n" + id, start: time(c.start), end: time(c.start + c.source.length / SR), inPoint: time(c["in"] || 0),
      disabled: !!c.disabled, _gain: c.gain || 0, _source: c.source, projectItem: { nodeId: c.src || ("item" + id) } };
    var lv = param(c.name, "Level", raw(c.volume || 0));
    var comps = [component(c.name, "Volume", [param(c.name, "Bypass", false), lv])];
    (c.amplify || []).forEach(function (db) { comps.push(amplify(c.name, db)); });
    it.components = list(comps, "numItems");
    it._level = lv;
    it._addEffect = function (name) {
      if (name !== "Amplify" && name !== "Hard Limiter") throw new Error("fake has no " + name);
      var all = []; for (var i = 0; i < it.components.numItems; i++) all.push(it.components[i]);
      all.push(name === "Amplify" ? amplify(c.name, 0) : limiter(c.name));
      it.components = list(all, "numItems");
      mut(c.name + " addAudioEffect " + name);
    };
    it._hl = function () { // every Hard Limiter, in order: {max dB, boost dB, bypass}
      var out = [];
      for (var i = 0; i < it.components.numItems; i++) if (it.components[i].displayName === "Hard Limiter") {
        var ps = it.components[i].properties;
        out.push({ max: Math.round((ps[1]._value - 1) * 100 * 100) / 100, boost: Math.round((ps[2]._value - 2 / 3) * 150 * 100) / 100, bypass: !!ps[0]._value, at: i });
      }
      return out;
    };
    it._ampDb = function () { // every Amplify, in order
      var out = [];
      for (var i = 0; i < it.components.numItems; i++) if (it.components[i].displayName === "Amplify") out.push(Math.round((it.components[i].properties[1]._value - 2 / 3) * 144 * 100) / 100);
      return out;
    };
    return it;
  }
  var seqs = list([], "numSequences");
  function seq(name, layout) {
    var s = { name: name, sequenceID: String(nextId++), _in: 0, _out: 0, videoTracks: list([], "numTracks") };
    s.audioTracks = list(layout.map(function (t) {
      return { name: t.name, _muted: !!t.muted, clips: list((t.clips || []).map(clip), "numItems"),
        isMuted: function () { return this._muted; }, setMute: function (v) { this._muted = !!v; } };
    }), "numTracks");
    var endSec = 0;
    for (var t = 0; t < s.audioTracks.numTracks; t++) for (var i = 0; i < s.audioTracks[t].clips.numItems; i++) endSec = Math.max(endSec, s.audioTracks[t].clips[i].end.seconds);
    s.end = time(endSec + 1).ticks;
    // In/Out kept in ticks: setInPoint / setOutPoint take a ticks string (as magic-nest found in
    // Premiere), getInPoint / getOutPoint give seconds. Unmarked reads as 0.
    s._in = String(opts.inOut && layout === opts.layout ? Math.round(opts.inOut[0] * TPS) : 0);
    s._out = String(opts.inOut && layout === opts.layout ? Math.round(opts.inOut[1] * TPS) : 0);
    s.getInPoint = function () { return String(Number(s._in) / TPS); }; s.getOutPoint = function () { return String(Number(s._out) / TPS); };
    s.getInPointAsTime = function () { return time(Number(s._in) / TPS); }; s.getOutPointAsTime = function () { return time(Number(s._out) / TPS); };
    s.setInPoint = function (v) { s._in = String(v); mut("setInPoint " + v); }; s.setOutPoint = function (v) { s._out = String(v); mut("setOutPoint " + v); };
    var markers = [];
    s.markers = {
      getFirstMarker: function () { return markers[0]; },
      getNextMarker: function (m) { var i = markers.indexOf(m); return markers[i + 1]; },
      createMarker: function (t) { var m = { start: time(t), name: "", comments: "", setColorByIndex: function (c) { m.color = c; } }; markers.push(m); mut("marker " + t); return m; },
      deleteMarker: function (m) { markers.splice(markers.indexOf(m), 1); mut("deleteMarker"); }
    };
    s._markers = markers;
    s.exportAsMediaDirect = function (file) { render(s, file); mut("render " + path.basename(file)); return true; };
    s.clone = function () {
      var c = seq(s.name + " Copy", layout);
      for (var t = 0; t < s.audioTracks.numTracks; t++) for (var i = 0; i < s.audioTracks[t].clips.numItems; i++) {
        var a = s.audioTracks[t].clips[i], b = c.audioTracks[t].clips[i];
        b._gain = a._gain; b._source = a._source; b._level._value = a._level._value; b._level._tv = a._level._tv; b._level._keys = a._level._keys.map(function (k) { return { t: k.t, v: k.v }; });
      }
      seqs.push(c); seqs.numSequences = seqs.length; mut("clone " + s.name);
      return true;
    };
    s.projectItem = { name: name };
    return s;
  }
  function render(s, file) {
    // Renders In to Out (the panel always marks them first), the wav starting at In.
    var a = Number(s._in) / TPS, b = Number(s._out) / TPS;
    if (!(b > a)) { a = 0; b = Number(s.end) / TPS; }
    var off = Math.round(a * SR), n = Math.round((b - a) * SR), mix = new Float32Array(n);
    for (var t = 0; t < s.audioTracks.numTracks; t++) {
      var tr = s.audioTracks[t];
      if (tr.isMuted()) continue;
      for (var i = 0; i < tr.clips.numItems; i++) {
        var it = tr.clips[i]; if (it.disabled) continue;
        // opts.deadAmplify: Amplify does nothing to the sound, as in Lee's Ep 3 renders (14 Dec 2026).
        var g = Math.pow(10, (it._gain + (opts.deadAmplify ? 0 : it._ampDb().reduce(function (a, b) { return a + b; }, 0))) / 20);
        var s0 = Math.round(it.start.seconds * SR) - off, src = it._source;
        // Hard Limiters (not bypassed): Input Boost then a brick wall at Maximum Amplitude with a
        // 50 ms release, so no sample passes it. Volume comes before (as Sound Pass measured).
        var hl = it._hl().filter(function (h) { return !h.bypass; }), rel = Math.exp(-1 / (0.05 * SR));
        var env = hl.map(function () { return 1; });
        for (var k = Math.max(0, -s0); k < src.length && s0 + k < n; k++) {
          var lvl = it._level.at(it.inPoint.seconds + k / SR); // raw, 1 = +15 dB
          var y = src[k] * g * lvl / raw(0);
          for (var h = 0; h < hl.length; h++) {
            y *= Math.pow(10, hl[h].boost / 20);
            var ceil = Math.pow(10, hl[h].max / 20), need = Math.abs(y) > ceil ? ceil / Math.abs(y) : 1;
            env[h] = Math.min(need, 1 - (1 - env[h]) * rel);
            y *= env[h];
          }
          // opts.fixed: clip names that play as they are whatever Volume or limiter says (a
          // clip that does not move when corrected; 16 Dec 2026 stuck-clip test).
          if (opts.fixed && opts.fixed.indexOf(it.name) >= 0) y = src[k] * g;
          mix[s0 + k] += y;
        }
      }
    }
    var b = Buffer.alloc(44 + n * 8);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22);
    b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 8, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write("data", 36); b.writeUInt32LE(n * 8, 40);
    for (var j = 0; j < n; j++) { b.writeFloatLE(mix[j], 44 + j * 8); b.writeFloatLE(mix[j], 48 + j * 8); }
    fs.writeFileSync(file, b);
  }
  var main = seq(opts.name || "Ep", opts.layout);
  seqs.push(main); seqs.numSequences = seqs.length;
  var project = { name: "Fake.prproj", sequences: seqs, activeSequence: main,
    openSequence: function (id) { for (var i = 0; i < seqs.length; i++) if (seqs[i].sequenceID === id) { project.activeSequence = seqs[i]; return true; } return false; },
    save: function () { mut("SAVE"); throw new Error("tests never save"); } };
  // Media Encoder (opts.encoder): encodeSequence queues; startBatch "renders" a moment later
  // with the sequence as it is then and writes the note core.jsx's callbacks would write.
  // mode "short": the file is cut 2 s short; "error": the job fails; "refuse": not queued.
  // onQueue(seq, project): runs at queue time (a test switches sequence there, as Lee would).
  var encoder = null, jobs = [], nextJob = 1;
  if (opts.encoder) encoder = {
    bind: function () {}, launchEncoder: function () {},
    encodeSequence: function (s, out, preset, workArea) {
      if (opts.encoder.mode === "refuse") return 0;
      var id = "fake-" + process.pid + "-" + Date.now() + "-" + (nextJob++);
      jobs.push({ id: id, s: s, out: out, workArea: workArea }); mut("ame queue " + path.basename(out));
      if (opts.encoder.onQueue) opts.encoder.onQueue(s, project);
      return id;
    },
    startBatch: function () {
      var todo = jobs.splice(0);
      setTimeout(function () {
        todo.forEach(function (j) {
          var note = { ok: true, path: j.out, error: "" };
          if (opts.encoder.mode === "error") note = { ok: false, path: "", error: "fake encoder error" };
          else {
            var oout = j.s._out;
            if (opts.encoder.mode === "short") j.s._out = String(Number(j.s._out) - 2 * TPS);
            render(j.s, j.out); j.s._out = oout;
            mut("ame render " + path.basename(j.out));
          }
          fs.mkdirSync("/tmp/peny-toolkit/ame", { recursive: true });
          fs.writeFileSync("/tmp/peny-toolkit/ame/" + j.id + ".json", JSON.stringify(note));
        });
      }, 20);
    }
  };
  var qe = { project: {
    getAudioEffectByName: function (n) { return n === "Amplify" || n === "Hard Limiter" ? { name: n } : null; },
    getActiveSequence: function () {
      var s = project.activeSequence;
      return { name: s.name, getAudioTrackAt: function (t) {
        var cl = s.audioTracks[t].clips;
        return { numItems: cl.numItems, getItemAt: function (i) {
          var it = cl[i];
          return { type: "Clip", start: it.start, get staticClipGain() { return it._gain; }, set staticClipGain(v) { mut("staticClipGain write ignored"); },
            addAudioEffect: function (fx) { it._addEffect(fx.name); } };
        } };
      } };
    } } };
  return { app: { project: project, enableQE: function () {}, encoder: encoder || undefined }, qe: qe, project: project, main: main, mutations: mutations };
}

function load(opts) {
  var P = make(opts);
  var skillFile = path.join(ROOT, "skills", "level-dialogue", "premiere.jsx");
  var ctx = { app: P.app, qe: P.qe, Time: function () { this.seconds = 0; } };
  function FakeFile(p) { this.fsName = String(p); Object.defineProperty(this, "exists", { get: function () { return fs.existsSync(this.fsName); } }); }
  FakeFile.prototype.open = function () { return false; }; FakeFile.prototype.close = function () {}; FakeFile.prototype.writeln = function () {};
  Object.defineProperty(FakeFile.prototype, "parent", { get: function () { return new FakeFile(path.dirname(this.fsName)); } });
  ctx.File = function (p) { return new FakeFile(p && p.fsName ? p.fsName : p); };
  ctx.$ = { sleep: function () {}, fileName: skillFile, evalFile: function (f) { run(f.fsName || String(f)); }, writeln: function () {} };
  ctx.$.global = ctx;
  vm.createContext(ctx);
  function run(file) { vm.runInContext(fs.readFileSync(file, "utf-8"), ctx, { filename: file }); }
  run(path.join(ROOT, "core", "core.jsx"));
  run(skillFile);
  function evalSkill(params) { return Promise.resolve(JSON.parse(ctx.PenyToolkit.run("level-dialogue", JSON.parse(JSON.stringify(params))))); }
  return { P: P, ctx: ctx, evalSkill: evalSkill };
}
module.exports = { load: load, TPS: TPS, SR: SR, ROOT: ROOT };
