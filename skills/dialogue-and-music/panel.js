// Level dialogue + duck music (Lee, 12 Dec 2026): Level Dialogue, then Duck Music on the same
// TOOLKIT COPY, with one progress bar and one summary. Each pass is the skill's own code, run
// through api.skillAction, so the two buttons and this one never drift apart.
//   1. With "Only between In and Out": read In/Out from the sequence in front (read only).
//      None marked: stop before anything changes.
//   2. Level Dialogue makes the safe copy (or uses the TOOLKIT COPY in front) and levels.
//      If it stops, the music is not touched.
//   3. Duck Music runs on the copy Level Dialogue left in front (it sees a TOOLKIT COPY, so
//      no second copy), with the same In to Out range.
//   4. Master for YouTube (Lee, 14 Dec 2026: "all run from that one button in order"): the
//      levelled, ducked copy goes back in front and loudness-master nests it in a
//      "<copy> MASTER YouTube TOOLKIT COPY" with one Hard Limiter, measured to -14 LUFS / -1 dBTP.
//      Loudness throughout, never peak normalising: dialogue to its speech target, music under it,
//      then the whole mix. Every step stays as keys and effects Lee can change by hand; the master
//      is a nest, so changes in the copy play through it. Skipped with "Only between In and Out"
//      (a master is the whole programme) or when the music step stopped.
//      With the master on, the dialogue may peak up to +2 dBFS (box "Dialogue peaks up to"):
//      the master's limiter catches those words. Real lines peak 15-18 dB over their speech
//      loudness, so the old -1 dBFS guard held most of them 1-3 dB under a -16 LUFS target.
//   5. One summary; report.json in ~/PenyToolkit-scratch/dialogue-and-music/<time>/ points at
//      each pass's own report.
var fs = require("fs"), path = require("path"), os = require("os");
var StepTask = require(path.join(__dirname, "..", "..", "core", "steps.js")).StepTask;
var P = require(path.join(__dirname, "..", "music-duck", "plan.js"));

var DUCK = [
  { id: "copy", label: "Duck music: checking the copy" },
  { id: "scan", label: "Duck music: reading the tracks and clips" },
  { id: "nat", label: "Duck music: finding speech on the NAT track" },
  { id: "gain", label: "Duck music: setting music clip gain" },
  { id: "keys", label: "Duck music: writing music Volume keyframes" },
  { id: "report", label: "Duck music: writing the report" }];
// Progress (12 Dec): the bar's size is render minutes (the length levelled x the renders Level
// Dialogue makes), so a long In to Out or many mixed tracks gets a long estimate; with size 1
// it read "about 45 s left" for 20 minutes. Lee's 21:08 run: 11.5 min x 16 renders, 26 min
// in all, about 8.5 s per render minute. New step ids and history file: the old ones learned
// size 1 times.
var MASTER = [{ id: "prepare", label: "Master: making the master sequence" }, { id: "before", label: "Master: rendering the mix as it is" },
  { id: "pass 1", label: "Master: limiter pass 1" }, { id: "pass 2", label: "Master: limiter pass 2" }, { id: "pass 3", label: "Master: limiter pass 3" },
  { id: "pass 4", label: "Master: limiter pass 4" }, { id: "marker", label: "Master: marking the master" }];
var STEPS = [{ id: "level2", label: "Levelling dialogue" }].concat(DUCK.map(function (s) { return { id: "duck2-" + s.id, label: s.label }; }))
  .concat(MASTER.map(function (s) { return { id: "master2-" + s.id, label: s.label }; }));
// The master's renders are the whole mix: Lee's 24 Oct run, about 9 min per render of 43 min, i.e.
// about 12.5 s per minute; per unit of the bar's size (minutes x dialogue renders, 3 usually) ~4 s.
var DEFAULTS = { level2: { a: 30, b: 8.5 }, "duck2-copy": { a: 2, b: 0 }, "duck2-scan": { a: 4, b: 0 }, "duck2-nat": { a: 30, b: 0 },
  "duck2-gain": { a: 5, b: 0 }, "duck2-keys": { a: 20, b: 0 }, "duck2-report": { a: 1, b: 0 },
  "master2-prepare": { a: 3, b: 0 }, "master2-before": { a: 5, b: 4 }, "master2-pass 1": { a: 5, b: 4 }, "master2-pass 2": { a: 5, b: 4 },
  "master2-pass 3": { a: 5, b: 4 }, "master2-pass 4": { a: 5, b: 4 }, "master2-marker": { a: 1, b: 0 } };
// Dialogue peak ceiling when the master runs last (the box "Dialogue peaks up to", dBFS).
var MASTER_PEAK = 2;
// Renders Level Dialogue makes: before, after and final for the dialogue, one per mixed track
// checked and before / after / final for the mixed lines found (assumed when any is checked).
function renderCount(params) {
  if (params.onlyListed !== false) return 3;
  var n = 0;
  String(params.check || "A18, A19").toUpperCase().replace(/\s*-\s*/g, "-").split(/[\s,;]+/).forEach(function (p) {
    var m = /^A?(\d+)(?:-A?(\d+))?$/.exec(p);
    if (m) n += Math.max(1, +(m[2] || m[1]) - +m[1] + 1);
  });
  return 3 + (n ? n + 3 : 0);
}

function fmt(s) { var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = (s % 60).toFixed(1); return h + ":" + (m < 10 ? "0" : "") + m + ":" + (x < 10 ? "0" : "") + x; }

module.exports = function (api) {
  var busy = null;
  function run(params) {
    params = params || {};
    // Duck Music's inputs are checked before the dialogue pass (Lee's 20:00 run had "A1-A" for the
    // music tracks, which Duck Music would only have refused after 14 minutes of levelling).
    var bad = null;
    if (params.musicTracks && !P.trackSet(params.musicTracks)) bad = "Music tracks \"" + params.musicTracks + "\" not understood (e.g. A1-A4).";
    else if (params.dialogueTracks && !P.trackSet(params.dialogueTracks)) bad = "Dialogue tracks \"" + params.dialogueTracks + "\" not understood (e.g. A5-A17).";
    [["target", "Dialogue target loudness", -30, -6], ["peakMax", "Dialogue peaks up to", -6, 6], ["dipDb", "Music under dialogue", -60, 0], ["downRamp", "Fade down", 0, 5], ["fadeInto", "Fade down ends into the line", 0, 5], ["upRamp", "Fade up", 0, 5], ["upDelay", "Fade up starts after the line", 0, 5], ["gapBump", "Short gap rise", 0, 60], ["gapFull", "Full rise if gap at least", 0, 30]].forEach(function (x) {
      var v = params[x[0]];
      if (bad || v === undefined || v === null || String(v).trim() === "") return;
      var n = parseFloat(String(v).replace(/dB|s$/ig, ""));
      if (isNaN(n) || n < x[2] || n > x[3]) bad = x[1] + " \"" + v + "\" not understood (" + x[2] + " to " + x[3] + ").";
    });
    if (bad) { api.status(bad + " Nothing was changed."); return Promise.resolve({ ok: false, error: bad + " Nothing was changed." }); }
    var task = null, t0 = Date.now(), range = null, dlg = null, duck = null, front = null, mst = null, masterWhy = null;
    var wantMaster = params.master !== false;
    function say(text) { api.status(text); }
    busy = "Level dialogue + duck music";
    say("Reading In and Out…");
    // The range (and the sequence's length, for the progress bar) is read with Duck Music's
    // read-only "range" action (premiere.jsx test hook).
    return api.skillAction("music-duck", "run", { jsxAction: "range" }).then(function (rr) {
      if (params.inOut) {
        if (!rr || !rr.ok) throw new Error(rr && rr.error ? rr.error : "Could not read In/Out.");
        if (!rr.details || !rr.details.set) throw new Error("In to Out only is ticked but no In or Out point is marked on this sequence. Mark them (I and O) or untick the box; nothing was changed.");
        range = { a: rr.details.a, b: rr.details.b, set: true };
      }
      if (wantMaster && range) masterWhy = "not run: only In to Out was levelled, and a master measures the whole sequence. When all of it is done, run Master for YouTube (or this button without the In and Out tick).";
      // The dialogue may peak higher only when the master's limiter will catch it.
      var peak = params.peakMax !== undefined && params.peakMax !== null && String(params.peakMax).trim() !== "" ? params.peakMax : (wantMaster && !masterWhy ? MASTER_PEAK : undefined);
      var secs = range ? range.b - range.a : (rr && rr.ok && rr.details && rr.details.end > 0 ? rr.details.end : 600);
      // The master's steps are on the bar only when it will run (In to Out skips it).
      var steps = wantMaster && !masterWhy ? STEPS : STEPS.filter(function (x) { return x.id.indexOf("master2-") !== 0; });
      task = new StepTask({ title: "Level dialogue + duck music", steps: steps, size: Math.max(1, Math.round(secs / 60 * renderCount(params) * 10) / 10), defaults: DEFAULTS,
        historyFile: path.join(os.homedir(), ".peny-toolkit", "dialogue-and-music-eta2.json"), onProgress: api.progress || function () {} });
      task.step("level2");
      say("Levelling dialogue" + (range ? " between In " + fmt(range.a) + " and Out " + fmt(range.b) : "") + "…");
      return api.skillAction("level-dialogue", "run", { tracks: params.tracks, target: params.target, peakMax: peak, check: params.check, onlyListed: params.onlyListed !== false, ame: params.ame !== false, inOut: !!range, range: range,
        onStatus: function (t) { say("Levelling dialogue: " + t); } });
    }).then(function (r) {
      dlg = r;
      if (!r || !r.ok) throw new Error("Level dialogue stopped, so the music was not touched. " + (r && r.error ? r.error : ""));
      // Duck Music works on the sequence in front: the copy Level Dialogue levelled goes back in
      // front first (Lee may have been working in another sequence during the renders).
      var id = r.details && r.details.sequenceId;
      return (id ? api.skillAction("level-dialogue", "front", { sequenceId: id }) : Promise.resolve({ ok: true })).then(function (f) {
        front = f;
        if (!f || !f.ok) throw new Error("Dialogue levelled, but the music was not touched: " + (f && f.error ? f.error : "the TOOLKIT COPY could not be brought back to the front") + " Bring it to the front and run Duck Music.");
      });
    }).then(function () {
      say("Dialogue levelled. Ducking music (don't switch sequences for this short step)…");
      return api.skillAction("music-duck", "run", { musicTracks: params.musicTracks, dialogueTracks: params.dialogueTracks, dipDb: params.dipDb, downRamp: params.downRamp, fadeInto: params.fadeInto, upRamp: params.upRamp, upDelay: params.upDelay, gapBump: params.gapBump, gapFull: params.gapFull, inOut: !!range, range: range,
        embedded: true, onStep: function (id) { task.step("duck2-" + id); }, onStatus: function (t) { say(t); } });
    }).then(function (r) {
      duck = r;
      if (!(r && r.ok)) {
        if (wantMaster && !masterWhy) masterWhy = "not run, because the music step stopped.";
        return null;
      }
      if (!wantMaster || masterWhy) return null;
      // The copy back in front (the master nests the sequence in front), then the master.
      var id = dlg.details && dlg.details.sequenceId;
      return (id ? api.skillAction("level-dialogue", "front", { sequenceId: id }) : Promise.resolve({ ok: true })).then(function (f) {
        if (!f || !f.ok) { masterWhy = "not run: the TOOLKIT COPY could not be brought back to the front (" + (f && f.error ? f.error : "no answer") + "). Bring it to the front and press Master for YouTube."; return null; }
        say("Dialogue levelled, music ducked. Mastering for YouTube (renders in Media Encoder)…");
        return api.skillAction("loudness-master", "youtube", { embedded: true, onStep: function (id) { task.step("master2-" + id); }, onStatus: function (t) { say(t); } });
      });
    }).then(function (m) {
      mst = m;
      var musicOk = !!(duck && duck.ok), masterOk = !wantMaster || !!masterWhy || !!(m && m.ok);
      var summary = "Dialogue: " + dlg.summary + "\nMusic: " + (musicOk ? duck.summary : "stopped: " + (duck && duck.error ? duck.error : "no result") + " (the dialogue is levelled on the copy; nothing saved)");
      if (wantMaster) summary += "\nMaster: " + (masterWhy ? masterWhy : m && m.ok ? m.summary : "stopped: " + (m && m.error ? m.error : "no result") + " (dialogue and music are done on the copy; nothing saved)");
      return finish(musicOk && masterOk, summary);
    }).catch(function (e) {
      var msg = e && e.message ? e.message : String(e);
      return finish(false, msg);
    });

    function finish(ok, summary) {
      var dir = path.join(os.homedir(), "PenyToolkit-scratch", "dialogue-and-music", new Date().toISOString().replace(/[:.]/g, "-"));
      var report = { ok: ok, range: range, seconds: Math.round((Date.now() - t0) / 1000), summary: summary,
        dialogue: dlg ? { ok: dlg.ok, summary: dlg.summary, error: dlg.error, workFolder: dlg.details && dlg.details.workFolder } : null,
        music: duck ? { ok: duck.ok, summary: duck.summary, error: duck.ok ? undefined : duck.error, workFolder: duck.details && duck.details.workFolder } : null,
        master: mst ? { ok: mst.ok, summary: mst.summary, error: mst.ok ? undefined : mst.error, sequence: mst.details && mst.details.master, workFolder: mst.details && mst.details.workFolder } : (wantMaster ? { ok: false, skipped: masterWhy } : null) };
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1)); summary += "\nReport: " + path.join(dir, "report.json"); } catch (e) {}
      say(summary);
      if (task) task.done(ok);
      busy = null;
      return ok ? { ok: true, summary: summary, details: { range: range, workFolder: dir, dialogue: dlg && dlg.details, music: duck && duck.details, master: mst && mst.details } }
        : { ok: false, error: summary, details: { range: range, workFolder: dir } };
    }
  }
  return { actions: { run: run }, busy: function () { return busy; } };
};
