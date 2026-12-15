// Level dialogue + duck music (Lee, 12 Dec 2026): Level Dialogue, then Duck Music on the same
// TOOLKIT COPY, with one progress bar and one summary. Each pass is the skill's own code, run
// through api.skillAction, so the two buttons and this one never drift apart.
//   1. With "Only between In and Out": read In/Out from the sequence in front (read only).
//      None marked: stop before anything changes.
//   2. Level Dialogue makes the safe copy (or uses the TOOLKIT COPY in front) and levels.
//      If it stops, the music is not touched.
//   3. Duck Music runs on the copy Level Dialogue left in front (it sees a TOOLKIT COPY, so
//      no second copy), with the same In to Out range.
//   4. One summary; report.json in ~/PenyToolkit-scratch/dialogue-and-music/<time>/ points at
//      both passes' own reports.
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
var STEPS = [{ id: "level2", label: "Levelling dialogue" }].concat(DUCK.map(function (s) { return { id: "duck2-" + s.id, label: s.label }; }));
var DEFAULTS = { level2: { a: 30, b: 8.5 }, "duck2-copy": { a: 2, b: 0 }, "duck2-scan": { a: 4, b: 0 }, "duck2-nat": { a: 30, b: 0 },
  "duck2-gain": { a: 5, b: 0 }, "duck2-keys": { a: 20, b: 0 }, "duck2-report": { a: 1, b: 0 } };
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
    else if (params.tracks && !P.trackSet(params.tracks)) bad = "Dialogue tracks \"" + params.tracks + "\" not understood (e.g. A5-A17).";
    // One dialogue box (Lee, 14 Dec 2026: "if I'm stating the dialogue tracks the music has to dip
    // wherever dialogue in those tracks is present"): the tracks levelled are the tracks the music
    // ducks under. Every track in the box is levelled, NAT tracks included (Lee, 14 Dec 2026 19:09:
    // "It should just level all the tracks I say are in dialogue"); Level Dialogue only measures and
    // raises the speech in a clip, and leaves clips with no speech alone. Duck Music still dips
    // under a NAT track only where someone speaks.
    var dlgTracks = params.tracks && String(params.tracks).trim() ? params.tracks : "A5-A17";
    // "Duck music" tickbox (Lee, 14 Dec 2026 19:16: "can we add an option to just level dialogue"):
    // unticked, the button levels the dialogue and leaves the music alone.
    var duckOn = params.duck !== false;
    // "Level dialogue" tickbox (Lee, 14 Dec 2026 23:54: "Create duck music only too"): unticked,
    // the dialogue is left alone and only the music is ducked (Duck Music's own copy of the front
    // sequence), under the same dialogue tracks.
    var levelOn = params.level !== false;
    if (!levelOn && !duckOn) bad = "Level dialogue and Duck music are both unticked, so there is nothing to do.";
    if (!bad && duckOn) {
      var mus = P.trackSet(params.musicTracks && String(params.musicTracks).trim() ? params.musicTracks : "A1-A4"), dl = P.trackSet(dlgTracks), both = [];
      for (var k in dl) if (dl.hasOwnProperty(k) && mus && mus[k]) both.push("A" + (+k + 1));
      if (both.length) bad = both.join(", ") + " is in both the music and the dialogue tracks; a track is one or the other.";
    }
    [["target", "Dialogue target loudness", -30, -6], ["peakMax", "Dialogue peaks up to", -12, 0], ["dipDb", "Music under dialogue", -60, 0], ["downRamp", "Fade down", 0, 5], ["fadeInto", "Fade down ends into the line", 0, 5], ["upRamp", "Fade up", 0, 5], ["upDelay", "Fade up starts after the line", 0, 5], ["gapBump", "Short gap rise", 0, 60], ["gapFull", "Full rise if gap at least", 0, 30]].forEach(function (x) {
      var v = params[x[0]];
      if (bad || v === undefined || (!duckOn && x[0] !== "target" && x[0] !== "peakMax") || (!levelOn && (x[0] === "target" || x[0] === "peakMax")) || v === null || String(v).trim() === "") return;
      var n = parseFloat(String(v).replace(/dB|s$/ig, ""));
      if (isNaN(n) || n < x[2] || n > x[3]) bad = x[1] + " \"" + v + "\" not understood (" + x[2] + " to " + x[3] + ").";
    });
    if (bad) { api.status(bad + " Nothing was changed."); return Promise.resolve({ ok: false, error: bad + " Nothing was changed." }); }
    var task = null, t0 = Date.now(), range = null, dlg = null, duck = null, front = null;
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
      var secs = range ? range.b - range.a : (rr && rr.ok && rr.details && rr.details.end > 0 ? rr.details.end : 600);
      task = new StepTask({ title: "Level dialogue + duck music", steps: !levelOn ? STEPS.slice(1) : duckOn ? STEPS : STEPS.slice(0, 1), size: levelOn ? Math.max(1, Math.round(secs / 60 * renderCount(params) * 10) / 10) : 1, defaults: DEFAULTS,
        historyFile: path.join(os.homedir(), ".peny-toolkit", "dialogue-and-music-eta2.json"), onProgress: api.progress || function () {} });
      if (!levelOn) return null;
      task.step("level2");
      say("Levelling dialogue" + (range ? " between In " + fmt(range.a) + " and Out " + fmt(range.b) : "") + "…");
      return api.skillAction("level-dialogue", "run", { tracks: dlgTracks, target: params.target, peakMax: params.peakMax, limit: params.gentleLimit !== undefined ? params.gentleLimit !== false : params.limit !== false, zeroBase: params.zeroBase !== false, sharedBoost: params.sharedBoost !== false, check: params.check, onlyListed: params.onlyListed !== false, ame: params.ame !== false, inOut: !!range, range: range,
        onStatus: function (t) { say("Levelling dialogue: " + t); } });
    }).then(function (r) {
      dlg = r;
      if (!levelOn) return;
      if (!r || !r.ok) throw new Error("Level dialogue stopped, so the music was not touched. " + (r && r.error ? r.error : ""));
      if (!duckOn) return;
      // Duck Music works on the sequence in front: the copy Level Dialogue levelled goes back in
      // front first (Lee may have been working in another sequence during the renders).
      var id = r.details && r.details.sequenceId;
      return (id ? api.skillAction("level-dialogue", "front", { sequenceId: id }) : Promise.resolve({ ok: true })).then(function (f) {
        front = f;
        if (!f || !f.ok) throw new Error("Dialogue levelled, but the music was not touched: " + (f && f.error ? f.error : "the TOOLKIT COPY could not be brought back to the front") + " Bring it to the front and run Duck Music.");
      });
    }).then(function () {
      if (!duckOn) return null;
      say((levelOn ? "Dialogue levelled. " : "") + "Ducking music (leave the TOOLKIT COPY in front until it finishes)…");
      return api.skillAction("music-duck", "run", { musicTracks: params.musicTracks, dialogueTracks: dlgTracks, dipDb: params.dipDb, downRamp: params.downRamp, fadeInto: params.fadeInto, upRamp: params.upRamp, upDelay: params.upDelay, gapBump: params.gapBump, gapFull: params.gapFull, inOut: !!range, range: range, ame: params.ame !== false,
        embedded: true, onStep: function (id) { task.step("duck2-" + id); }, onStatus: function (t) { say(t); } });
    }).then(function (r) {
      if (!duckOn) return finish(true, "Dialogue: " + dlg.summary + "\nMusic: not touched (Duck music unticked).");
      duck = r;
      var ok = !!(r && r.ok);
      var summary = (levelOn ? "Dialogue: " + dlg.summary : "Dialogue: not touched (Level dialogue unticked).") + "\nMusic: " + (ok ? r.summary : "stopped: " + (r && r.error ? r.error : "no result") + " (" + (levelOn ? "the dialogue is levelled on the copy; " : "") + "nothing saved)");
      return finish(ok, summary);
    }).catch(function (e) {
      var msg = e && e.message ? e.message : String(e);
      return finish(false, msg);
    });

    function finish(ok, summary) {
      var dir = path.join(os.homedir(), "PenyToolkit-scratch", "dialogue-and-music", new Date().toISOString().replace(/[:.]/g, "-"));
      var report = { ok: ok, range: range, seconds: Math.round((Date.now() - t0) / 1000), summary: summary,
        dialogue: dlg ? { ok: dlg.ok, summary: dlg.summary, error: dlg.error, workFolder: dlg.details && dlg.details.workFolder } : null,
        music: duck ? { ok: duck.ok, summary: duck.summary, error: duck.ok ? undefined : duck.error, workFolder: duck.details && duck.details.workFolder } : null };
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1)); summary += "\nReport: " + path.join(dir, "report.json"); } catch (e) {}
      say(summary);
      if (task) task.done(ok);
      busy = null;
      return ok ? { ok: true, summary: summary, details: { range: range, workFolder: dir, dialogue: dlg && dlg.details, music: duck && duck.details } }
        : { ok: false, error: summary, details: { range: range, workFolder: dir } };
    }
  }
  return { actions: { run: run }, busy: function () { return busy; } };
};
