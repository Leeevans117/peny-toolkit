// Level Dialogue, panel side: render, measure (analyse.py), apply, render again, check.
var fs = require("fs"), path = require("path"), os = require("os"), childProcess = require("child_process");
var WORK = "/tmp/peny-toolkit/level-dialogue";
function bundled(n) { return path.join(os.homedir(), "Library", "Application Support", "PenyToolkit", "bin", n); }
var FFMPEG = [bundled("ffmpeg"), "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
var PYTHON = [bundled("python3"), "/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"];

// "A5-A16, A18" -> [4..15, 17]
function parseTracks(text, fallback) {
  var out = [];
  String(text || fallback).toUpperCase().replace(/\s*-\s*/g, "-").split(/[\s,;]+/).forEach(function (p) {
    var m = /^A?(\d+)(?:-A?(\d+))?$/.exec(p);
    if (m) for (var i = +m[1]; i <= +(m[2] || m[1]); i++) if (i > 0 && out.indexOf(i - 1) < 0) out.push(i - 1);
  });
  return out;
}
function tc(s) { var m = Math.floor(s / 60); return m + ":" + (s % 60 < 10 ? "0" : "") + (s % 60).toFixed(1); }
function note(c, extra) { return "A" + (c.track + 1) + " | " + c.a.toFixed(3) + " | gain " + c.gain + " | " + extra; }
// TARGET: speech loudness each clip is brought to. Lee, 12 Dec: -20 left the dialogue "around
// 4 dB off". Same measure on his own mixes: Ep 2 Mix3 -13.8 LUFS median speech (rendered), Ep 1
// final -19.7 (clip gain + Volume only, effects left out). Default -16; the "Target loudness"
// box sets it per run and analyse.py gets the same value.
var DEFAULT_TARGET = -16, TARGET = DEFAULT_TARGET, BOOST_MAX = 24, OFF = 1.5; // OFF: dB from TARGET that counts as off
var PEAK_MAX = -1; // as analyse.py: a clip held below target by a loud word is not "off"
function outside(c) { return c.loudness !== null && c.loudness !== undefined && Math.abs(c.loudness - TARGET) > OFF && !(c.loudness < TARGET && c.peak > PEAK_MAX - 0.6); }
function fixBy(c) { return Math.min(TARGET - c.loudness, PEAK_MAX - c.peak); }

// Which Amplify on a clip is ours (the boost for clips too quiet for Volume's +15 dB):
// remembered per copy, track and clip start, so a re-run moves the same Amplify rather than
// adding another. Lee's own Amplify effects are never touched.
var BOOST_FILE = path.join(os.homedir(), ".peny-toolkit", "level-dialogue-boosts.json");
function boostKey(seqId, c) { return seqId + ":" + c.track + ":" + c.ticks; }
function readBoosts() { try { return JSON.parse(fs.readFileSync(BOOST_FILE, "utf-8")); } catch (e) { return {}; } }
function saveBoosts(b) {
  try { fs.mkdirSync(path.dirname(BOOST_FILE), { recursive: true }); fs.writeFileSync(BOOST_FILE, JSON.stringify(b, null, 1)); } catch (e) {}
}
// Marks each scanned clip with ampIndex (our Amplify, -1 if none) and boost (its dB now).
function ourBoosts(seqId, clips) {
  var b = readBoosts();
  clips.forEach(function (c) {
    var i = b[boostKey(seqId, c)];
    var ok = typeof i === "number" && c.amps && i < c.amps.length && c.amps[i] !== null;
    c.ampIndex = ok ? i : -1;
    c.boost = ok ? c.amps[i] : 0;
  });
}
// A whole-clip correction (dB) shared between Volume and our boost, as analyse.split does.
// Keys on the clip all move with it, so its phrase rides keep their shape.
function correction(c, want) {
  var v = c.maxv + c.delta, b = c.boost || 0, dv, nb = b;
  if (want < 0 && b > 0) { nb = Math.max(0, b + want); want -= nb - b; }
  dv = Math.max(-6, Math.min(want, 15 - v, 6));
  var rest = Math.min(want, 6) - dv;
  if (rest > 0.05 && b + rest > 0.1) nb = Math.min(BOOST_MAX, b + rest);
  var out = { track: c.track, id: c.id, delta: Math.round(dv * 100) / 100, keys: [] };
  if (Math.abs(nb - b) > 0.01) out.boost = { db: Math.round(nb * 100) / 100, index: c.ampIndex };
  return out;
}

// In to Out only (Lee, 12 Dec 2026): range {a, b} in sequence seconds, or null for the whole sequence.
function inRange(c, range) { return !range || (c.b > range.a + 1e-3 && c.a < range.b - 1e-3); }
// A clip crossing In or Out is measured and changed only inside the range (c.edge keeps its real
// edges); Amplify is the whole clip, so it gets Volume only (noBoost).
function limit(c, range) {
  if (!range) return c;
  var a = Math.max(c.a, range.a), b = Math.min(c.b, range.b);
  if (a > c.a + 1e-3 || b < c.b - 1e-3) { c.edge = { a: c.a, b: c.b }; c.a = a; c.b = b; c.noBoost = true; }
  return c;
}

module.exports = function (api) {
  var busy = null, range = null, say = api.status;
  function jsx(p) { return api.evalSkill(p).then(function (r) { if (!r.ok) throw new Error("[" + p.action + "] " + r.error); return r.details; }); }
  function tools() {
    var ff = FFMPEG.filter(fs.existsSync)[0];
    var py = PYTHON.filter(function (p) {
      if (!fs.existsSync(p)) return false;
      try { childProcess.execFileSync(p, ["-c", "import numpy"], { stdio: "ignore" }); return true; } catch (e) { return false; }
    })[0];
    if (!ff || !py) throw new Error("ffmpeg or python3 with numpy not found.");
    return { ff: ff, py: py };
  }
  function analyse(t, mode, wav, clips) {
    if (!clips.length) return Promise.resolve([]);
    return new Promise(function (ok, no) {
      var child = childProcess.spawn(t.py, [path.join(api.skillDir, "analyse.py")]), out = "", err = "";
      child.stdout.on("data", function (d) { out += d; });
      child.stderr.on("data", function (d) { err += d; });
      child.on("error", no);
      child.on("close", function (code) {
        if (code !== 0) return no(new Error("analyse.py: " + err.slice(-400)));
        try { ok(JSON.parse(out)); } catch (e) { no(e); }
      });
      // The render of In to Out starts at In: clip times move by In and back.
      var off = range ? range.a : 0;
      child.stdin.end(JSON.stringify({ mode: mode, wav: wav, ffmpeg: t.ff, target: TARGET, clips: clips.map(function (c) {
        var x = {}; for (var k in c) if (c.hasOwnProperty(k)) x[k] = c[k];
        x.a = c.a - off; x.b = c.b - off; return x;
      }) }));
    }).then(function (out) { var off = range ? range.a : 0; out.forEach(function (c) { c.a += off; c.b += off; }); return out; });
  }
  function render(dir, name, tracks) {
    var wav = path.join(dir, name + ".wav");
    say("Level Dialogue: rendering (" + name + ")…");
    return jsx({ action: "render", tracks: tracks, path: wav, range: range, preset: path.join(api.skillDir, "..", "sound-pass", "wav-float.epr") })
      .then(function () { return wav; });
  }
  function changes(plan) {
    return plan.filter(function (c) { return c.action === "set"; }).map(function (c) {
      var ch = { track: c.track, id: c.id, delta: c.delta, keys: c.keys };
      // Crossing In or Out: keys are relative to the part inside; the jsx wants them from the clip's start.
      if (c.edge) { ch.range = [c.a, c.b]; ch.keys = (c.keys || []).map(function (k) { return [Math.round((k[0] + c.a - c.edge.a) * 1000) / 1000, k[1]]; }); return ch; }
      if (c.boost !== null && c.boost !== undefined && (c.ampIndex >= 0 || c.boost > 0)) ch.boost = { db: c.boost, index: c.ampIndex };
      return ch;
    });
  }
  // Applies, then remembers which Amplify is ours on each boosted clip.
  var seqId = null, byId = {};
  function apply(list) {
    if (!list.length) return Promise.resolve();
    // Boosts are remembered even when some clip failed, so a re-run never adds a second Amplify.
    return api.evalSkill({ action: "apply", clips: list }).then(function (r) {
      var d = r.details, b = readBoosts();
      ((d && d.boosts) || []).forEach(function (x) {
        var c = byId[x.track + ":" + x.id];
        if (!c || typeof x.index !== "number") return;
        b[boostKey(seqId, c)] = x.index; c.ampIndex = x.index;
        if (!x.error) { c.boost = x.db; c.boostLast = x.last; }
      });
      saveBoosts(b);
      if (!r.ok) throw new Error("[apply] " + r.error + (d && d.bad ? " " + d.bad.slice(0, 5).join("; ") : ""));
      return d;
    });
  }
  function remember(s) {
    seqId = s.sequenceId || s.name;
    ourBoosts(seqId, s.clips);
    s.clips.forEach(function (c) { byId[c.track + ":" + c.id] = c; });
  }

  // Levels `clips` using renders of `tracks`, checks the result and corrects once.
  function level(t, dir, name, tracks, clips) {
    var plan, left = [];
    if (!clips.length) return Promise.resolve({ plan: [], outside: [] });
    return render(dir, name + "-before", tracks).then(function (wav) {
      return analyse(t, "plan", wav, clips).then(function (p) { plan = p; fs.unlinkSync(wav); });
    }).then(function () { return apply(changes(plan)); }).then(function () {
      return check(t, dir, name + "-after", tracks, plan);
    }).then(function (got) {
      // Speech loudness off by more than 1 dB in the render (boost, pan, overlaps): the whole
      // clip moves once. Peaks never move a clip.
      // A clip crossing In or Out is not corrected as a whole (that would move it outside the range).
      var fix = got.filter(function (c) { return c.loudness !== null && Math.abs(fixBy(c)) > 1 && !c.edge; }).map(function (c) {
        var s = byId[c.track + ":" + c.id] || c;
        return correction({ track: c.track, id: c.id, maxv: c.maxv, delta: c.delta, boost: s.boost, ampIndex: s.ampIndex }, fixBy(c));
      });
      if (!fix.length) return got;
      return apply(fix).then(function () { return check(t, dir, name + "-final", tracks, plan); });
    }).then(function (got) {
      left = got.filter(outside);
      return { plan: plan, outside: left, clipping: got.filter(function (c) { return c.peak !== null && c.peak > PEAK_MAX + 0.1; }) };
    });
  }
  function check(t, dir, name, tracks, plan) {
    return render(dir, name, tracks).then(function (wav) {
      return analyse(t, "check", wav, plan.filter(function (c) { return c.action === "set"; })).then(function (r) { fs.unlinkSync(wav); return r; });
    });
  }
  function workDir() {
    var dir = path.join(WORK, new Date().toISOString().replace(/[:.]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  function finish(dir, report, summary) {
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
    say(summary);
    return { ok: true, summary: summary, details: { workFolder: dir, range: range, levelled: report.levelled ? report.levelled.length : undefined, outside: report.outside.map(function (c) { return "A" + (c.track + 1) + " " + tc(c.a) + " speech " + c.loudness.toFixed(1) + " LUFS"; }) } };
  }

  // "Target loudness" box: blank means DEFAULT_TARGET; anything else must read as -30 to -6.
  function targetOf(v) {
    if (v === undefined || v === null || String(v).trim() === "") return DEFAULT_TARGET;
    var n = parseFloat(String(v).replace(/lufs|db/ig, ""));
    return isNaN(n) || n < -30 || n > -6 ? null : n;
  }
  function run(params) {
    var tg = targetOf(params.target);
    if (tg === null) return Promise.resolve({ ok: false, error: "Target loudness \"" + params.target + "\" not understood (-30 to -6 LUFS, e.g. -16). Nothing was changed." });
    TARGET = tg;
    var t = tools(), main = parseTracks(params.tracks, "A5-A16"), mixed = params.onlyListed ? [] : parseTracks(params.check, "A18, A19"), dir;
    // "Only the dialogue tracks listed" (Lee, 12 Dec 20:51): the mixed tracks are skipped, so
    // none of their one-track renders runs and nothing on them changes.
    say = typeof params.onStatus === "function" ? params.onStatus : api.status;
    range = null;
    var voice, spoken = [], checks = [], ignored = 0, report = { levelled: [], boosted: [], needGain: [], outside: [], clipping: [], noSpeech: [] };
    function take(r) {
      report.levelled = report.levelled.concat(r.plan.filter(function (c) { return c.action === "set"; }));
      report.boosted = report.boosted.concat(r.plan.filter(function (c) { return c.action === "set" && c.boost > 0; }).map(function (c) {
        return { track: c.track, a: c.a, id: c.id, note: "boosted +" + c.boost.toFixed(1) + " dB" + (c.short_by ? ", still " + c.short_by + " dB short" : "") };
      }));
      report.needGain = report.needGain.concat(r.plan.filter(function (c) { return c.short_by > 0; }));
      report.outside = report.outside.concat(r.outside);
      report.clipping = report.clipping.concat(r.clipping || []);
      // No speech found in the clip: left as it was, marked for a listen.
      r.plan.filter(function (c) { return c.action === "nospeech"; }).forEach(function (c) { report.noSpeech.push(c); checks.push(c); });
    }
    // In to Out only: the range Lee marked, read before the copy is made (or passed in by the
    // combined button); none marked stops before anything changes.
    var first = params.inOut && !params.range ? jsx({ action: "range" }) : Promise.resolve(null);
    return first.then(function (rg) {
      if (params.inOut) {
        rg = params.range || rg;
        if (!rg || !rg.set) throw new Error("In to Out only is ticked but no In or Out point is marked on this sequence. Mark them (I and O) or untick the box; nothing was changed.");
        range = { a: rg.a, b: rg.b };
      }
      dir = workDir();
      report.range = range;
      return jsx({ action: "copy" });
    }).then(function () { return jsx({ action: "scan", tracks: main }); }).then(function (s) {
      remember(s);
      voice = s.clips.filter(function (c) { return inRange(c, range); }).map(function (c) { return limit(c, range); });
      report.muted = s.muted; report.noGain = s.noGain;
      voice.forEach(function (c) { c.ride = !c.keyed; });
      return mixed.reduce(function (chain, tr) {
        return chain.then(function () { return jsx({ action: "scan", tracks: [tr] }); }).then(function (m) {
          remember(m);
          m.clips = m.clips.filter(function (c) { return inRange(c, range); }).map(function (c) { return limit(c, range); });
          if (!m.clips.length) return;
          return render(dir, "speech-A" + (tr + 1), [tr]).then(function (wav) {
            return analyse(t, "speech", wav, m.clips).then(function (res) {
              fs.unlinkSync(wav);
              res.forEach(function (c) {
                if (c.speech === "speech") spoken.push(c);
                else if (c.speech === "unsure") checks.push(c);
                else ignored++;
              });
            });
          });
        });
      }, Promise.resolve());
    }).then(function () { return level(t, dir, "dialogue", main, voice); }).then(take).then(function () {
      var tracks = [];
      spoken.forEach(function (c) { c.ride = false; if (tracks.indexOf(c.track) < 0) tracks.push(c.track); });
      return level(t, dir, "mixed", tracks, spoken).then(take);
    }).then(function () {
      var add = report.needGain.map(function (c) {
        return { t: c.a, kind: "needs gain", note: note(c, "boosted +" + BOOST_MAX + " dB and still too quiet; raise Audio Gain by about " + Math.ceil(c.short_by + 3) + " dB") };
      }).concat(checks.map(function (c) { return { t: c.a, kind: "check", note: note(c, c.action === "nospeech" ? "no clear speech found; left as it was" : "might be speech; not levelled") }; }));
      return jsx({ action: "markers", remove: ["needs gain", "check"], add: add, within: range ? [range.a, range.b] : null });
    }).then(function () {
      report.checks = checks; report.ignored = ignored;
      var edges = report.levelled.filter(function (c) { return c.edge; }).length;
      return finish(dir, report, (range ? "Between In " + tc(range.a) + " and Out " + tc(range.b) + " (nothing outside changed" + (edges ? "; " + edges + " clip(s) crossing an edge changed only inside it" : "") + "): " : "") + report.levelled.length + " clips levelled (" + report.boosted.length + " boosted past +15 dB with Amplify), " + report.needGain.length + " need gain, " + checks.length +
        " to check (" + report.noSpeech.length + " with no clear speech, left as they were), " + ignored + " with no speech ignored, " + report.outside.length +
        " more than " + OFF + " dB off " + TARGET + " LUFS speech" + (params.onlyListed ? "; only " + String(params.tracks || "A5-A16") + " done, all other tracks ignored" : "") + (report.clipping.length ? ", " + report.clipping.length + " peaking over " + PEAK_MAX + " dB" : "") + ". Nothing saved.");
    });
  }

  // Second button: marked clips whose Audio Gain has gone up since they were marked.
  function marked() {
    TARGET = DEFAULT_TARGET;
    var t = tools(), dir = workDir(), todo = [], waiting = [], markers;
    range = null; say = api.status;
    return jsx({ action: "marked" }).then(function (m) {
      markers = m.markers;
      var tracks = [];
      markers.forEach(function (k) { var tr = parseInt(k.note.slice(1), 10) - 1; if (tracks.indexOf(tr) < 0) tracks.push(tr); });
      if (!tracks.length) throw new Error("No \"needs gain\" markers on this sequence.");
      return jsx({ action: "scan", tracks: tracks }).then(function (s) {
        remember(s);
        markers.forEach(function (k) {
          var p = k.note.split(" | "), tr = parseInt(p[0].slice(1), 10) - 1, at = parseFloat(p[1]), was = parseFloat(p[2].replace("gain ", ""));
          var c = s.clips.filter(function (x) { return x.track === tr && Math.abs(x.a - at) < 0.05; })[0];
          if (c && c.gain !== null && c.gain > was + 0.1) { c.ride = !c.keyed; todo.push(c); } else waiting.push(k);
        });
        if (!todo.length) throw new Error("None of the " + markers.length + " marked clips has had its Audio Gain raised yet.");
        return level(t, dir, "marked", tracks, todo);
      });
    }).then(function (r) {
      var still = r.plan.filter(function (c) { return c.action !== "set" || c.short_by > 0; });
      var add = waiting.map(function (k) { return { t: k.t, kind: "needs gain", note: k.note }; })
        .concat(still.map(function (c) { return { t: c.a, kind: "needs gain", note: note(c, "still too quiet; raise Audio Gain more") }; }));
      return jsx({ action: "markers", remove: ["needs gain"], add: add }).then(function () {
        return finish(dir, { outside: r.outside, plan: r.plan }, (todo.length - still.length) + " marked clip(s) levelled, " +
          (waiting.length + still.length) + " still marked. Nothing saved.");
      });
    });
  }

  function guard(name, fn) {
    return function (params) {
      busy = name;
      return new Promise(function (ok) { ok(fn(params || {})); }).catch(function (e) {
        say("Level Dialogue stopped: " + e.message);
        return { ok: false, error: "Level Dialogue stopped: " + e.message };
      }).then(function (r) { busy = null; return r; });
    };
  }
  return { actions: { run: guard("Level Dialogue", run), marked: guard("Level marked clips", marked) }, busy: function () { return busy; } };
};
