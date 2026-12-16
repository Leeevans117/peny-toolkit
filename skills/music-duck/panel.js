/* Duck music under dialogue, panel side (Node). On a safe copy of the active sequence:
 * 1. premiere.jsx "copy" (Make safe copy unless already on a TOOLKIT COPY), "tracks", "scan".
 * 2. Track roles (plan.js): music A1-A4, dialogue A5-A17 by default; the dialogue track whose
 *    name contains "NAT" is the NAT track; every other dialogue track ducks the full amount (Commentator / IV too, Lee 12 Dec).
 * 3. detect.py rebuilds the NAT track from its source files and finds where it holds real
 *    speech (loudness over the recording's floor, voice band, Silero VAD).
 * 4. premiere.jsx "gain": clip gain to -6 dB on every music clip if QE will take it, else the
 *    gain is left and the difference goes into Volume.
 * 5. plan.js: ducked stretches (every dialogue clip, the NAT speech), gaps under 3 s held
 *    down, music Volume -14 dB under them (-20 total), ramps down 0.6 s into speech and up
 *    0.6 s from 0.1 s after it (settings dipDb, downRamp, upRamp), deepest duck wins;
 *    premiere.jsx "keys" clears each music clip's Volume keyframes and writes the new ones.
 * Report (report.json, clips.csv) in ~/PenyToolkit-scratch/music-duck/<sequence>-<time>/.
 * Only the TOOLKIT COPY changes; nothing is saved. */
var fs = require("fs");
var path = require("path");
var os = require("os");
var childProcess = require("child_process");
var StepTask = require(path.join(__dirname, "..", "..", "core", "steps.js")).StepTask;
var ame = require(path.join(__dirname, "..", "..", "core", "ame.js"));
var P = require(path.join(__dirname, "plan.js"));

function BUNDLED(name) { return path.join(process.env.HOME || os.homedir(), "Library", "Application Support", "PenyToolkit", "bin", name); }
var FFMPEG = [BUNDLED("ffmpeg"), "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
var PYTHON = [BUNDLED("python3"), "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"];
var GAIN_TARGET = -6;  // dB clip gain on every music clip (Lee, 11 Dec 2026: set, not adjust)
var CHUNK = 25;        // music clips per "keys" call
var RENDER_CONTEXT = 10; // s rendered either side of an unreadable NAT clip (its noise floor)
var RENDER_JOIN = 60;    // s: unreadable clips closer than this share one render

// Seconds of audio in a wav (RIFF data chunk / rate), or null.
function wavSeconds(file) {
  try {
    var fd = fs.openSync(file, "r"), size = fs.fstatSync(fd).size, head = Buffer.alloc(12), ch = Buffer.alloc(8), pos = 12, rate = 0, secs = null;
    fs.readSync(fd, head, 0, 12, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") { fs.closeSync(fd); return null; }
    while (pos + 8 <= size) {
      fs.readSync(fd, ch, 0, 8, pos);
      var id = ch.toString("ascii", 0, 4), len = ch.readUInt32LE(4);
      if (id === "fmt ") { var f = Buffer.alloc(16); fs.readSync(fd, f, 0, 16, pos + 8); rate = f.readUInt32LE(8); } // bytes per second
      if (id === "data") { var n = len === 0 || len === 0xFFFFFFFF || pos + 8 + len > size ? size - pos - 8 : len; secs = rate > 0 ? n / rate : null; break; }
      pos += 8 + len + (len % 2);
    }
    fs.closeSync(fd);
    return secs;
  } catch (e) { return null; }
}
// Spans to render for the unreadable NAT clips: each clip +- RENDER_CONTEXT, joined when close.
function renderSpans(clips, end) {
  var s = clips.map(function (c) { return { a: Math.max(0, c.start - RENDER_CONTEXT), b: Math.min(end, c.end + RENDER_CONTEXT), clips: [c] }; })
    .sort(function (x, y) { return x.a - y.a; }), out = [];
  s.forEach(function (x) {
    var l = out[out.length - 1];
    if (l && x.a - l.b < RENDER_JOIN) { l.b = Math.max(l.b, x.b); l.clips = l.clips.concat(x.clips); } else out.push(x);
  });
  return out;
}

var STEPS = [
  { id: "copy", label: "Making the safe copy" },
  { id: "scan", label: "Reading the tracks and clips" },
  { id: "nat", label: "Finding speech on the NAT track" },
  { id: "gain", label: "Setting music clip gain" },
  { id: "keys", label: "Writing music Volume keyframes" },
  { id: "report", label: "Writing the report" }];
var STEP_DEFAULTS = { copy: { a: 3, b: 0.005 }, scan: { a: 2, b: 0.005 }, nat: { a: 3, b: 0.25 }, gain: { a: 1, b: 0.01 }, keys: { a: 2, b: 0.08 }, report: { a: 0.5, b: 0 } };

function firstExisting(list) { for (var i = 0; i < list.length; i++) if (fs.existsSync(list[i])) return list[i]; return null; }
function fmt(s) { var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = (s % 60).toFixed(1); return h + ":" + (m < 10 ? "0" : "") + m + ":" + (x < 10 ? "0" : "") + x; }
function csv(rows) {
  if (!rows.length) return "";
  var keys = Object.keys(rows[0]);
  return keys.join(",") + "\n" + rows.map(function (r) {
    return keys.map(function (k) { var v = r[k]; return typeof v === "string" ? '"' + v.replace(/"/g, '""') + '"' : (v === undefined || v === null ? "" : v); }).join(",");
  }).join("\n") + "\n";
}

module.exports = function (api) {
  var busy = null;

  function pythonWithNumpy() {
    for (var i = 0; i < PYTHON.length; i++) {
      if (!fs.existsSync(PYTHON[i])) continue;
      try { childProcess.execFileSync(PYTHON[i], ["-c", "import numpy"], { stdio: "ignore" }); return PYTHON[i]; } catch (e) {}
    }
    return null;
  }
  function detect(python, job) {
    return new Promise(function (ok, no) {
      var child = childProcess.spawn(python, [path.join(api.skillDir || __dirname, "detect.py")]);
      var out = "", err = "";
      child.stdout.on("data", function (d) { out += d; });
      child.stderr.on("data", function (d) { err += d; });
      child.on("error", no);
      child.on("close", function (code) {
        if (code !== 0) return no(new Error("detect.py exited " + code + ": " + err.slice(-400)));
        try { ok(JSON.parse(out)); } catch (e) { no(new Error("detect.py output unreadable: " + out.slice(0, 200))); }
      });
      child.stdin.end(JSON.stringify(job));
    });
  }
  // After the scan every call names the run's copy (lockId), so nothing lands on another
  // sequence Lee opened while a render was going.
  var lockId = null;
  function jsx(p) {
    if (lockId && !p.sequenceId && p.action !== "copy") p.sequenceId = lockId;
    return api.evalSkill(p).then(function (r) { if (!r.ok) throw { stop: r.error, details: r.details }; return r; });
  }

  function run(params) {
    params = params || {};
    // Test hook: params.jsxAction calls one premiere.jsx action directly.
    if (params.jsxAction) {
      var p = {}; for (var k in params) if (params.hasOwnProperty(k)) p[k] = params[k];
      p.action = params.jsxAction;
      return api.evalSkill(p);
    }
    var ffmpeg = firstExisting(FFMPEG), python = pythonWithNumpy();
    if (!ffmpeg) return Promise.resolve({ ok: false, error: "ffmpeg not found (" + FFMPEG.join(", ") + ")." });
    if (!python) return Promise.resolve({ ok: false, error: "No python3 with numpy found (" + PYTHON.join(", ") + ")." });
    var musicText = params.musicTracks || "A1-A4", dialogueText = params.dialogueTracks || "A5-A17";
    if (!P.trackSet(musicText)) return Promise.resolve({ ok: false, error: "Music tracks \"" + musicText + "\" not understood (e.g. A1-A4)." });
    if (!P.trackSet(dialogueText)) return Promise.resolve({ ok: false, error: "Dialogue tracks \"" + dialogueText + "\" not understood (e.g. A5-A17)." });
    var say = typeof params.onStatus === "function" ? params.onStatus : api.status;
    // Settings (skill.json; blank = default): Volume under dialogue on top of the -6 dB clip gain,
    // and the ramp lengths in seconds.
    function num(v, def, lo, hi, what) {
      if (v === undefined || v === null || String(v).trim() === "") return def;
      var x = parseFloat(String(v).replace(/dB|s$/ig, ""));
      if (isNaN(x) || x < lo || x > hi) throw { stop: what + " \"" + v + "\" not understood (" + lo + " to " + hi + ")." };
      return x;
    }
    var dip, down, upR, bump, gapFull, into, delay;
    try { dip = num(params.dipDb, P.DIP, -60, 0, "Music under dialogue"); down = num(params.downRamp, P.DOWN_RAMP, 0, 5, "Fade down"); upR = num(params.upRamp, P.UP_RAMP, 0, 5, "Fade up");
      bump = num(params.gapBump, P.GAP_BUMP, 0, 60, "Short gap rise"); gapFull = num(params.gapFull, P.GAP_FILL, 0, 30, "Full rise if gap at least");
      into = num(params.fadeInto, P.INTO, 0, 5, "Fade down ends into the line");
      delay = num(params.upDelay, P.UP_DELAY, 0, 5, "Fade up starts after the line"); }
    catch (e) { return Promise.resolve({ ok: false, error: e.stop }); }
    var full = GAIN_TARGET + dip;
    var t0 = Date.now(), dir = null, copyInfo, range = null, crossing = {}, tr, rl, scan, nat = [], det = { clips: [], missing: [] }, gains, music, plan, regions, written = [];
    var report = { started: new Date().toISOString(), settings: { musicTracks: musicText, dialogueTracks: dialogueText, up: P.UP, dipVolume: dip, full: full,
      gapFill: gapFull, gapBump: bump, fadeInto: into, downRamp: down, upRamp: upR, upDelay: delay, gainTarget: GAIN_TARGET } };
    var task = null;
    function step(id) { if (task) task.step(id); if (typeof params.onStep === "function") params.onStep(id); }
    busy = "Duck music";
    lockId = null;

    // In to Out only: the range Lee marked, read before the copy is made (or the one the
    // combined button passes in); none marked stops before anything changes.
    // NAT clips ffmpeg can't read (RED .R3D sound, offline media; Lee, 15 Dec 2026: no dip at
    // 23:00 under five R3D NAT clips): their speech is found in a render of the NAT tracks from
    // Premiere instead, Media Encoder first, Premiere if that fails. A clip still unreadable,
    // or silent in the render, gets a dip under the whole clip.
    function recover(d) {
      var byKey = {};
      nat.forEach(function (c) { byKey[c.key] = c; });
      // One entry per clip (a nest lists each piece it could not read).
      var seen = {}, miss = d.missing.map(function (m) { return byKey[m.id]; }).filter(function (c) { if (!c || seen[c.key]) return false; seen[c.key] = true; return true; });
      var natTracks = rl.filter(function (x) { return x.role === "nat" && !x.muted; }).map(function (x) { return x.index; });
      var end = scan.clips.reduce(function (s, c) { return Math.max(s, c.end); }, 0);
      var spans = renderSpans(miss, end), got = {}, why = {};
      d.rendered = [];
      var preset = path.join(api.skillDir, "..", "sound-pass", "wav-float.epr");
      var chain = Promise.resolve();
      spans.forEach(function (sp, i) {
        chain = chain.then(function () {
          var wav = path.join(dir, "nat-render-" + (i + 1) + ".wav"), name = "NAT " + fmt(sp.a) + "-" + fmt(sp.b);
          say("Duck music: " + miss.length + " NAT clip(s) can't be read from their files; rendering " + name + " from Premiere to find the speech…");
          return renderNat(sp, wav, natTracks, preset).then(function (rr) {
            var via = rr.via;
            return detect(python, { ffmpeg: ffmpeg, work: dir, wav: rr.wav, clips: sp.clips.map(function (c) {
              return { id: c.key, start: c.start - sp.a, end: c.end - sp.a };
            }) }).then(function (r) {
              d.rendered.push({ from: sp.a, to: sp.b, via: via, clips: sp.clips.length });
              r.clips.forEach(function (c) {
                if (!c.live) { why[c.id] = "silent in the render"; return; }
                got[c.id] = c.regions.map(function (g) { return [Math.round((g[0] + sp.a) * 100) / 100, Math.round((g[1] + sp.a) * 100) / 100]; });
              });
            });
          }).catch(function (e) {
            if (e && e.fatal) throw e;
            sp.clips.forEach(function (c) { why[c.key] = "render failed: " + (e && (e.stop || e.message) || String(e)); });
          });
        });
      });
      return chain.then(function () {
        d.clips.forEach(function (c) { if (got[c.id]) { c.regions = got[c.id]; c.fromRender = true; } });
        d.unreadable = miss.filter(function (c) { return !got[c.key]; }).map(function (c) { return { id: c.key, start: c.start, end: c.end, name: c.name, why: why[c.key] || "not rendered" }; });
        d.recovered = miss.length - d.unreadable.length;
        return d;
      });
    }
    // Where each dialogue line's last word ends (Lee, 16 Dec 2026: the music rose from the clip's
    // end, after its room-tone tail; he starts the rise where the speech stops). detect.py hears
    // the speech the same way as on NAT; a clip it can't read, or with no speech found, keeps its
    // whole length. -> {clip key: seconds}
    function lineEnds() {
      var byIndex = {};
      rl.forEach(function (x) { byIndex[x.index] = x; });
      var near = range ? { a: range.a - 5, b: range.b + 5 } : null;
      var lines = scan.clips.filter(function (c) { var x = byIndex[c.track]; return x && x.role === "dialogue" && !x.muted && !c.disabled && !c.partial && c.pieces && c.pieces.length && P.overlaps(c, near); });
      if (!lines.length) return Promise.resolve({});
      say("Duck music: finding where " + lines.length + " dialogue line(s) end…");
      return detect(python, { mode: "ends", ffmpeg: ffmpeg, work: dir, clips: lines.map(function (c) {
        return { id: c.key, start: c.start, end: c.end, gainDb: typeof c.gainDb === "number" ? c.gainDb : 0, volume: c.volume, pieces: c.pieces };
      }) }).then(function (r) {
        var ends = {}, miss = {};
        (r.missing || []).forEach(function (m) { miss[m.id] = true; });
        Object.keys(r.ends || {}).forEach(function (id) { if (!miss[id] && typeof r.ends[id] === "number") ends[id] = r.ends[id]; });
        report.lineEnds = { lines: lines.length, ended: Object.keys(ends).length, missing: Object.keys(miss).length };
        return ends;
      }).catch(function (e) { report.lineEnds = { error: String(e && (e.stop || e.message) || e) }; return {}; });
    }
    // One render of the NAT tracks over sp: Media Encoder, then Premiere. -> "media encoder" | "premiere"
    function renderNat(sp, wav, tracks, preset) {
      var seqId = scan.sequenceId, base = { tracks: tracks, path: wav, range: { a: sp.a, b: sp.b }, preset: preset, sequenceId: seqId };
      // Premiere's own render, to its own file (a Media Encoder job that timed out may still
      // write the first one). Mutes it could not put back stop the run.
      function direct() {
        var pw = wav.replace(/\.wav$/, "-premiere.wav");
        try { fs.unlinkSync(pw); } catch (e) {}
        var p = {}; for (var k in base) p[k] = base[k]; p.action = "render"; p.path = pw;
        return api.evalSkill(p).then(function (r) {
          if (!r.ok) throw { stop: r.error, fatal: !!(r.details && r.details.restored === false) };
          var s = wavSeconds(pw);
          if (s === null || Math.abs(s - (sp.b - sp.a)) > Math.max(0.5, (sp.b - sp.a) * 0.01)) throw { stop: "the NAT render is " + (s === null ? "unreadable" : s.toFixed(1) + " s, not " + (sp.b - sp.a).toFixed(1) + " s") };
          return { via: "premiere", wav: pw };
        });
      }
      if (params.ame === false) return direct();
      var q = {}; for (var k in base) q[k] = base[k]; q.action = "queue";
      return api.evalSkill(q).then(function (r) {
        if (!r.ok) {
          if (r.details && r.details.restored === false) throw { stop: "[queue] " + r.error, fatal: true };
          return direct();
        }
        var dd = r.details;
        return ame.wait(dd.jobId, wav, { timeoutMs: Math.max(10 * 60000, dd.seconds * 1000 * 4) }).then(function (w) {
          return api.evalSkill({ action: "restore", saved: dd.saved, sequenceId: seqId }).then(function (rs) {
            if (!rs.ok) throw { stop: "[restore] " + rs.error, fatal: true };
            var s = w.ok ? wavSeconds(wav) : null;
            if (!w.ok || s === null || Math.abs(s - dd.seconds) > Math.max(0.5, dd.seconds * 0.01)) return direct();
            return { via: "media encoder", wav: wav };
          });
        });
      });
    }

    var first = params.inOut && !params.range ? jsx({ action: "range" }) : Promise.resolve(null);
    return first.then(function (rr) {
      if (params.inOut) {
        var rg = params.range || (rr && rr.details);
        if (!rg || !rg.set) throw { stop: "In to Out only is ticked but no In or Out point is marked on this sequence. Mark them (I and O) or untick the box; nothing was changed." };
        range = { a: rg.a, b: rg.b };
        report.settings.range = range;
      }
      return jsx({ action: "copy" });
    }).then(function (c) {
      copyInfo = c.details;
      return jsx({ action: "tracks" });
    }).then(function (r) {
      tr = r.details;
      if (!tr.isCopy) throw { stop: "The active sequence \"" + tr.sequence + "\" is not a TOOLKIT COPY; stopped before changing anything." };
      rl = P.roles(tr.tracks, musicText, dialogueText);
      var natRoles = rl.filter(function (x) { return x.role === "nat"; });
      var clipCount = tr.tracks.reduce(function (s, x) { return s + x.clips; }, 0);
      // Run from the Level dialogue + Duck music button: that button draws the one progress bar.
      if (!params.embedded) task = new StepTask({ title: "Duck music", steps: STEPS, size: Math.max(1, clipCount), defaults: STEP_DEFAULTS,
        historyFile: path.join(os.homedir(), ".peny-toolkit", "music-duck-eta.json"), onProgress: api.progress || function () {} });
      step("copy");
      step("scan");
      say("Duck music: reading " + clipCount + " audio clips on \"" + tr.sequence + "\"…");
      dir = path.join(os.homedir(), "PenyToolkit-scratch", "music-duck", String(tr.sequence).replace(/[\/:\\]/g, "_").slice(0, 80) + "-" + new Date().toISOString().replace(/[:.]/g, "-"));
      fs.mkdirSync(dir, { recursive: true });
      report.tracks = rl;
      if (natRoles.length > 1) report.note = "More than one dialogue track has NAT in its name: " + natRoles.map(function (x) { return x.label; }).join(", ") + "; all are read for speech.";
      return jsx({ action: "scan", detail: rl.filter(function (x) { return (x.role === "nat" || x.role === "dialogue") && !x.muted; }).map(function (x) { return x.index; }),
        volumes: range ? rl.filter(function (x) { return x.role === "music"; }).map(function (x) { return x.index; }) : [] });
    }).then(function (r) {
      scan = r.details;
      lockId = scan.sequenceId || null;
      report.scanNotes = scan.notes;
      var byIndex = {};
      rl.forEach(function (x) { byIndex[x.index] = x; });
      music = scan.clips.filter(function (c) { return byIndex[c.track] && byIndex[c.track].role === "music" && P.overlaps(c, range); });
      if (!music.length) throw { stop: "No music clips on " + musicText + (range ? " between In (" + fmt(range.a) + ") and Out (" + fmt(range.b) + ")" : "") + " in \"" + scan.sequence + "\"." };
      var fr = scan.fps > 0 ? 1 / scan.fps : 0.04;
      music.forEach(function (c) { if (P.crosses(c, range, fr)) crossing[c.key] = true; });
      // NAT speech only matters in the range (and the few seconds a ramp reaches past it).
      var near = range ? { a: range.a - 5, b: range.b + 5 } : null;
      nat = scan.clips.filter(function (c) { var x = byIndex[c.track]; return x && x.role === "nat" && !x.muted && !c.disabled && P.overlaps(c, near); });
      step("nat");
      if (!nat.length) return null;
      say("Duck music: listening to " + nat.length + " NAT clip(s) for speech…");
      return detect(python, { ffmpeg: ffmpeg, work: dir, clips: nat.map(function (c) {
        return { id: c.key, start: c.start, end: c.end, gainDb: typeof c.gainDb === "number" ? c.gainDb : 0, volume: c.volume, pieces: c.pieces };
      }) });
    }).then(function (d) {
      // A nest whose parts could not all be followed (a nest in a nest) is rendered too.
      if (d) nat.forEach(function (c) { if (c.partial && !d.missing.some(function (m) { return m.id === c.key; })) d.missing.push({ id: c.key, why: "nest in a nest" }); });
      if (!d || !d.missing || !d.missing.length) return d;
      return recover(d);
    }).then(function (d) {
      var natRegions = {};
      if (d) { det = d; d.clips.forEach(function (c) { natRegions[c.id] = c.regions; }); }
      // A NAT clip whose sound could not be read at all (no file, no render): the music dips
      // under the whole clip, so it can never play full over speech; listed in the report.
      (det.unreadable || []).forEach(function (u) { natRegions[u.id] = [[u.start, u.end]]; });
      return lineEnds().then(function (ends) {
        regions = P.regionsFrom(scan, rl, natRegions, { full: full, ends: ends });
      });
    }).then(function () {
      step("gain");
      say("Duck music: music clip gain to " + GAIN_TARGET + " dB…");
      // A clip crossing In or Out keeps its clip gain (gain is the whole clip); Volume carries it.
      return jsx({ action: "gain", target: GAIN_TARGET, clips: music.filter(function (c) { return !crossing[c.key]; }).map(function (c) { return { key: c.key }; }) });
    }).then(function (g) {
      gains = {};
      g.details.clips.forEach(function (c) { gains[c.key] = c; });
      music.forEach(function (c) { if (crossing[c.key]) gains[c.key] = { key: c.key, before: c.gainDb, after: c.gainDb, path: "volume", note: "crosses " + (c.start < range.a ? "In" : "Out") + ": clip gain left, only In to Out changed" }; });
      report.gain = { writes: g.details.gainWrites, test: g.details.test };
      plan = P.plan({ regions: regions, down: down, upRamp: upR, gap: gapFull, bump: bump, into: into, delay: delay, frame: scan.fps > 0 ? 1 / scan.fps : 0.04,
        music: music.map(function (c) { var x = gains[c.key] || {}; return { key: c.key, start: c.start, end: c.end, gainDb: typeof x.after === "number" ? x.after : null }; }) });
      step("keys");
      var byKey = {};
      music.forEach(function (c) { byKey[c.key] = c; });
      var batches = [], cur = [];
      plan.clips.forEach(function (pc) {
        var c = byKey[pc.key];
        if (crossing[pc.key]) {
          var ek = P.edgeKeys(pc, c.volume, range, scan.fps > 0 ? 1 / scan.fps : 0.04);
          pc.edge = ek;
          cur.push({ track: c.track, nodeId: c.nodeId, range: ek.range, keys: ek.keys });
        } else cur.push(pc.static !== null ? { track: c.track, nodeId: c.nodeId, "static": pc.static } : { track: c.track, nodeId: c.nodeId, keys: pc.keys.map(function (x) { return { t: x.t, db: x.db }; }) });
        if (cur.length >= CHUNK) { batches.push(cur); cur = []; }
      });
      if (cur.length) batches.push(cur);
      var chain = Promise.resolve();
      batches.forEach(function (b, i) {
        chain = chain.then(function () {
          say("Duck music: writing Volume on music clips " + (i * CHUNK + 1) + "-" + (i * CHUNK + b.length) + " of " + plan.clips.length + "…");
          return api.evalSkill({ action: "keys", clips: b, sequenceId: lockId || undefined }).then(function (r) { written = written.concat((r.details && r.details.clips) || []); if (!r.ok) report.keysError = (report.keysError ? report.keysError + "; " : "") + r.error; });
        });
      });
      return chain;
    }).then(function () {
      step("report");
      var byNode = {};
      written.forEach(function (w) { byNode[w.nodeId] = w; });
      var byKey = {};
      music.forEach(function (c) { byKey[c.key] = c; });
      var rows = plan.clips.map(function (pc) {
        var c = byKey[pc.key], g = gains[pc.key] || {}, w = byNode[c.nodeId] || {};
        var notes = [];
        if (g.note) notes.push(g.note);
        if (!pc.gainKnown) notes.push("clip gain unknown, taken as 0 dB");
        if (pc.clamped) notes.push(pc.clamped + " key(s) held at +15 dB (Volume maximum)");
        if (Math.abs(c.speed - 1) > 1e-6) notes.push("speed " + c.speed + " (key times scaled, unverified)");
        if (c.reversed) notes.push("reversed clip (key times not checked)");
        if (w.error) notes.push(w.error);
        if (w.bad && w.bad.length) notes.push(w.bad.length + " value(s) did not read back");
        return { track: "A" + (c.track + 1), clip: c.name, start: fmt(c.start), end: fmt(c.end), gainBefore: g.before, gainAfter: g.after, gainPath: g.path || "",
          ducked: pc.ducked ? "yes" : "no", volume: pc.edge ? pc.edge.keys.length + " keys between " + fmt(pc.edge.range[0]) + " and " + fmt(pc.edge.range[1]) + " (rest of the clip as it was)" : pc.static !== null ? "static " + pc.static + " dB" : pc.keys.length + " keys", hadKeyframes: w.hadKeys ? "yes" : "no",
          written: w.set || 0, notes: notes.join("; ") };
      });
      var natFound = det.clips.reduce(function (s, c) { return s + c.regions.length; }, 0);
      var natWith = det.clips.filter(function (c) { return c.regions.length; }).length;
      var paths = { gain: 0, volume: 0 };
      rows.forEach(function (r) { if (r.gainPath) paths[r.gainPath]++; });
      var ducked = rows.filter(function (r) { return r.ducked === "yes"; }).length, bad = rows.filter(function (r) { return /did not|not found|no Volume/.test(r.notes); }).length;
      // Self-check (Lee, 15 Dec 2026: "any slight issue will never show up again"): wherever a
      // dialogue line or NAT speech plays over a music clip (inside In to Out), the planned
      // music level must be fully down from `into` s after the line starts to its end.
      var holes = [];
      regions.forEach(function (g) {
        var a = g.a + into + 0.05, b = g.b - 0.05;
        if (b <= a) return;
        if (!music.some(function (m) { return m.start < b && m.end > a && (!range || (a < range.b && b > range.a)); })) return;
        for (var s = a; s <= b; s += 0.1) {
          if (range && (s < range.a || s > range.b)) continue;
          if (!music.some(function (m) { return s >= m.start && s < m.end; })) continue;
          if (P.valueAt(plan.curve, s) > g.level + 0.5) { holes.push({ at: Math.round(s * 10) / 10, level: Math.round(P.valueAt(plan.curve, s) * 10) / 10, want: g.level, why: g.why }); break; }
        }
      });
      report.holes = holes;
      // Muted dialogue / NAT tracks with clips: their lines get no dip (a mute is often only
      // for listening), so the summary says so.
      var clipsOn = {};
      tr.tracks.forEach(function (x) { clipsOn[x.index] = x.clips; });
      var mutedLines = rl.filter(function (r) { return (r.role === "dialogue" || r.role === "nat") && r.muted && clipsOn[r.index] > 0; }).map(function (r) { return r.label + (r.name ? " " + r.name : ""); });
      report.mutedLines = mutedLines;
      var keyCount = plan.clips.reduce(function (s, c) { return s + (c.edge ? c.edge.keys.length : c.keys.length); }, 0);
      report.regions = regions; report.stretches = plan.stretches; report.curve = plan.curve; report.nat = det; report.clips = rows;
      report.seconds = Math.round((Date.now() - t0) / 1000);
      fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
      fs.writeFileSync(path.join(dir, "clips.csv"), csv(rows));
      fs.writeFileSync(path.join(dir, "stretches.csv"), "start,end,level_dB\n" + plan.stretches.map(function (s) { return [fmt(s.a), fmt(s.b), s.level].join(","); }).join("\n") + "\n");
      var summary = "Ducked " + ducked + " of " + rows.length + " music clip(s) on \"" + scan.sequence + "\"" +
        (range ? " between In " + fmt(range.a) + " and Out " + fmt(range.b) + " (nothing outside changed" + (Object.keys(crossing).length ? "; " + Object.keys(crossing).length + " clip(s) crossing an edge keep their level outside it" : "") + ")" : "") + (copyInfo.made ? " (new safe copy; the original is untouched)" : "") +
        ": " + plan.stretches.length + " ducked stretch(es) from " + regions.length + " region(s)" +
        "; NAT speech: " + natFound + " region(s) in " + natWith + " of " + nat.length + " NAT clip(s)" + (det.missing.length ? " (" + det.missing.length + " clip(s) whose file can't be read: " + (det.recovered || 0) + " read from a render of the NAT tracks" + ((det.unreadable || []).length ? ", " + det.unreadable.length + " still unreadable, so the music dips under the whole clip (" + det.unreadable.map(function (u) { return fmt(u.start); }).join(", ") + ")" : "") + ")" : "") +
        "; gain path: " + (paths.gain ? paths.gain + " clip(s) clip gain " + GAIN_TARGET + " dB" : "") + (paths.gain && paths.volume ? ", " : "") +
        (paths.volume ? paths.volume + " clip(s) gain left, difference in Volume" : "") +
        "; under dialogue the music Volume dips to " + dip + " dB" + " (" + full + " dB in total" + (paths.volume ? "; on clips whose gain could not be set Volume carries the difference, so they reach " + full + " dB too" : "") + ")" + " with " + down + " s / " + upR + " s fades" + (into > 0 ? " (fully down " + into + " s into each line)" : "") +
        "; " + keyCount + " Volume keyframes" +
        (bad ? ". " + bad + " clip(s) did not take their Volume (see the report)" : "") +
        (report.note ? ". " + report.note : "") +
        (holes.length ? ". CHECK: the music is not fully down under " + holes.length + " line(s): " + holes.slice(0, 5).map(function (h) { return fmt(h.at) + " (" + h.why + ")"; }).join(", ") : "") +
        (mutedLines.length ? ". " + mutedLines.join(", ") + " muted: no dips under " + (mutedLines.length > 1 ? "them" : "it") + "; unmute and run again if that is dialogue" : "") +
        ". Took " + report.seconds + " s. Report: " + path.join(dir, "clips.csv");
      say(summary);
      return { ok: !bad && !report.keysError, summary: summary, error: report.keysError ? summary + " " + report.keysError : summary,
        details: { sequence: scan.sequence, range: range, workFolder: dir, ducked: ducked, musicClips: rows.length, stretches: plan.stretches.length, regions: regions.length,
          natRegions: natFound, natClips: nat.length, gainPaths: paths, gain: report.gain, keyframes: keyCount, clips: rows } };
    }).catch(function (e) {
      var msg = e && e.stop ? e.stop : "Duck music stopped: " + (e && e.message ? e.message : String(e));
      say(msg);
      return { ok: false, error: msg, details: { workFolder: dir, more: e && e.details ? e.details : null } };
    }).then(function (r) { if (task) task.done(!!r.ok); busy = null; return r; });
  }

  return { actions: { run: run }, busy: function () { return busy; } };
};
