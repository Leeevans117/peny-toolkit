// Level Dialogue, panel side: render, measure (analyse.py), apply, render again, check.
var fs = require("fs"), path = require("path"), os = require("os"), childProcess = require("child_process");
var WORK = process.env.PENY_LEVEL_DIALOGUE_WORK || "/tmp/peny-toolkit/level-dialogue"; // tests use their own
var ame = require(path.join(__dirname, "..", "..", "core", "ame.js"));

// Seconds of audio in a wav (RIFF: fmt byte rate, data size; a data size left at 0 or
// 0xFFFFFFFF by the writer counts as "to the end of the file"). null when unreadable.
function wavSeconds(file) {
  try {
    var fd = fs.openSync(file, "r"), size = fs.fstatSync(fd).size, head = Buffer.alloc(12), ch = Buffer.alloc(8), pos = 12, rate = 0, secs = null;
    fs.readSync(fd, head, 0, 12, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") { fs.closeSync(fd); return null; }
    while (pos + 8 <= size) {
      fs.readSync(fd, ch, 0, 8, pos);
      var id = ch.toString("ascii", 0, 4), len = ch.readUInt32LE(4);
      if (id === "fmt ") { var f = Buffer.alloc(16); fs.readSync(fd, f, 0, 16, pos + 8); rate = f.readUInt32LE(8); }
      if (id === "data") { var n = len === 0 || len === 0xFFFFFFFF || pos + 8 + len > size ? size - pos - 8 : len; secs = rate > 0 ? n / rate : null; break; }
      pos += 8 + len + (len % 2);
    }
    fs.closeSync(fd);
    return secs;
  } catch (e) { return null; }
}
// Renders left by earlier runs (a run that stopped mid-way leaves its last one, ~250 MB):
// every .wav in WORK's run folders other than `keep` goes; report.json files stay.
function clearOldRenders(keep) {
  try {
    fs.readdirSync(WORK).forEach(function (d) {
      var full = path.join(WORK, d);
      if (full === keep) return;
      try { fs.readdirSync(full).forEach(function (f) { if (/\.wav$/i.test(f)) try { fs.unlinkSync(path.join(full, f)); } catch (e) {} }); } catch (e1) {}
    });
  } catch (e2) {}
}
function clearRenders(dir) {
  if (!dir) return;
  try { fs.readdirSync(dir).forEach(function (f) { if (/\.wav$/i.test(f)) try { fs.unlinkSync(path.join(dir, f)); } catch (e) {} }); } catch (e1) {}
}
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
var DEFAULT_TARGET = -16, TARGET = DEFAULT_TARGET, BOOST_MAX = 40, OFF = 1.5;
// Volume baseline 0 dB (Lee, 14 Dec 2026 23:30): VMAX is the highest the clip's Volume base goes;
// past it the raise is our Hard Limiter's Input Boost. 15 (Volume's top) when the box is unticked.
var ZERO = false, VMAX = 15, VOLFIRST = true;
// One Input Boost for every clip (Lee, 14 Dec 2026 23:35); corrections then move Volume only (up to
// +15) so the shared boost stays the same on every clip.
var SHARED = false; // OFF: dB from TARGET that counts as off
// PEAK_MAX: as analyse.py, a clip held below target by a loud word is not "off". -1 dBFS unless the
// run says otherwise ("Dialogue peaks up to" on the combined button, 0 at most so nothing clips).
// Measured 14 Dec 2026: speech lines peak 15-18 dB over their speech loudness, so at -16 LUFS a
// -1 dBFS ceiling holds many short lines 1-3 dB short of the target.
var DEFAULT_PEAK = -1, PEAK_MAX = DEFAULT_PEAK;
// Dialogue limiter (Lee, 14 Dec 2026, "go for it"): with LIMIT on, a line is levelled to TARGET even
// when a loud word would pass PEAK_MAX, by up to LIMIT_MAX dB (as analyse.py), and that clip gets one
// Hard Limiter of ours at PEAK_MAX. byId clips with lim set have it (their renders are after it).
// Lee, 14 Dec 2026 18:09: "sit them at -6db": with the limiter on, the ceiling (its Maximum
// Amplitude) is LIMIT_PEAK unless "Dialogue peaks up to" says otherwise.
// Lee, 18:43 (card): "Ceiling back to -1 dB, keep -16" after his -6 run sounded squashed.
// Lee, 14 Dec 2026 22:47 ("level discrepancy... fix this"): lines whose loudest word peaks 15-18 dB
// over their speech could not reach -14 under -1 dBFS and dropped 3-6 dB at cuts. The limiter is on
// by default again (checkbox gentleLimit), at -1 dBFS and taking 4 dB at most (the -6 run took ~9).
// Lee, 15 Dec 2026 15:24 ("overly compressed by the limiter"): his 14:40 run planned the full 4 dB
// of limiting on 127 of 229 lines (196 limited). Now 1.5 dB at most: a line whose loudest word
// would need more sits that much under target instead of being squashed.
var LIMIT = false, LIMIT_MAX = 1.5, LIMIT_PEAK = -1;
var PUMP_DB = 3; // as analyse.py: room tone moving more than this between a clip's pauses is marked
// Always on unless a caller (tests) passes false (Lee, 14 Dec 2026: no tick boxes).
function limitOn(params) { return params.gentleLimit !== undefined ? params.gentleLimit !== false : params.limit !== false; }
function ceilingOf(c) { return PEAK_MAX + (LIMIT && c && c.lim ? LIMIT_MAX : 0); }
// goalOf: a piece of a take (analyse.py TAKE_GAP) is aimed at its take's level, not TARGET, so a
// correction never pulls it away from its neighbours again.
// A piece Volume and the boost could not lift all the way (short_by) is aimed that much lower.
function goalOf(c) { return typeof c.goal === "number" ? c.goal - (c.short_by || 0) : TARGET; }
function outside(c) { var g = goalOf(c); return c.loudness !== null && c.loudness !== undefined && Math.abs(c.loudness - g) > OFF && !(c.loudness < g && c.peak > ceilingOf(c) - 0.6); }
function fixBy(c) { return Math.min(goalOf(c) - c.loudness, ceilingOf(c) - c.peak); }

// The boost for clips too quiet for Volume's +15 dB is our Hard Limiter's Input Boost (Lee, 14 Dec
// 2026 19:26, "half arsed": in both of his Ep 3 runs every Amplify boost of ours, up to +11 dB,
// left the render where Volume alone put it, so the quietest lines stayed quiet. Sound Pass and
// Master for YouTube boost with Hard Limiter Input Boost, measured by render). Its Maximum
// Amplitude sits at the peak ceiling, so it only catches what would pass it. Which Hard Limiter is
// ours is remembered per copy, track and clip start (key + ":hl"), so a re-run moves the same one.
// An Amplify of ours from an earlier run (key alone) is set back to 0 dB when its clip changes.
// Lee's own Amplify and Hard Limiter effects are never touched.
var BOOST_FILE = path.join(os.homedir(), ".peny-toolkit", "level-dialogue-boosts.json");
function boostKey(seqId, c) { return seqId + ":" + c.track + ":" + c.ticks; }
function limitKey(seqId, c) { return boostKey(seqId, c) + ":hl"; }
function readBoosts() { try { return JSON.parse(fs.readFileSync(BOOST_FILE, "utf-8")); } catch (e) { return {}; } }
function saveBoosts(b) {
  try { fs.mkdirSync(path.dirname(BOOST_FILE), { recursive: true }); fs.writeFileSync(BOOST_FILE, JSON.stringify(b, null, 1)); } catch (e) {}
}
// Marks each scanned clip with hlIndex (our Hard Limiter, -1 if none), boost (its Input Boost, dB),
// and ampIndex / ampDb (an old Amplify of ours, -1 if none).
function ourBoosts(seqId, clips) {
  var b = readBoosts();
  clips.forEach(function (c) {
    var i = b[boostKey(seqId, c)];
    var ok = typeof i === "number" && c.amps && i < c.amps.length && c.amps[i] !== null;
    c.ampIndex = ok ? i : -1;
    c.ampDb = ok ? c.amps[i] : 0;
    var h = b[limitKey(seqId, c)];
    c.hlIndex = typeof h === "number" && c.hls && h < c.hls.length ? h : -1;
    c.lim = c.hlIndex >= 0;
    var hb = c.lim && c.hls[c.hlIndex] ? c.hls[c.hlIndex].boost : null;
    c.boost = typeof hb === "number" ? hb : 0;
  });
}
// The Hard Limiter change for a clip: boost dB on ours (index -1 adds one) at the ceiling, and an
// old Amplify of ours back to 0 dB.
function hlChange(ch, s, boost) {
  ch.hl = { index: s.hlIndex >= 0 ? s.hlIndex : -1, boost: Math.round(Math.max(0, boost) * 100) / 100, max: PEAK_MAX };
  if (s.ampIndex >= 0 && Math.abs(s.ampDb || 0) > 0.01) ch.ampZero = s.ampIndex;
  return ch;
}
// A whole-clip correction (dB) shared between Volume and our boost, as analyse.split does.
// Keys on the clip all move with it, so its phrase rides keep their shape.
function correction(c, want) {
  var v = c.maxv + c.delta, b = c.boost || 0, dv, nb = b;
  if (want < 0 && b > 0) { nb = Math.max(0, b + want); want -= nb - b; }
  dv = want >= 0 ? Math.min(want, Math.max(0, VMAX - v), 6) : Math.max(-6, want);
  var rest = Math.min(want, 6) - dv;
  if (rest > 0.05 && b + rest > 0.1) nb = Math.min(BOOST_MAX, b + rest);
  var out = { track: c.track, id: c.id, delta: Math.round(dv * 100) / 100, keys: [] };
  if (Math.abs(nb - b) > 0.01) hlChange(out, c, nb);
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

// Lee, 16 Dec 2026 (a line at 6:11 played 3 dB hot with Volume +4.6 and no limiter, not what the
// run set): every clip a run changed is read back at its end. -> what no longer matches, [] if all
// does. set / now: the jsx "state" records {found, vol, keyed, hls: [{max, boost, bypass}]}.
function notAsSet(set, now) {
  if (!now || !now.found) return ["the clip is gone from its track"];
  var out = [];
  if (Math.abs(now.vol - set.vol) > 0.1 || !!now.keyed !== !!set.keyed)
    out.push("Volume now " + (now.keyed ? "keyed, top " : "") + now.vol.toFixed(1) + " dB, set to " + (set.keyed ? "keys, top " : "") + set.vol.toFixed(1) + " dB");
  var a = set.hls || [], b = now.hls || [];
  if (b.length < a.length) out.push((a.length - b.length) + " Hard Limiter(s) missing");
  for (var i = 0; i < a.length && i < b.length; i++) {
    if (b[i].bypass && !a[i].bypass) out.push("Hard Limiter " + (i + 1) + " bypassed");
    if (Math.abs((b[i].boost || 0) - (a[i].boost || 0)) > 0.1) out.push("Hard Limiter Input Boost now " + b[i].boost + " dB, set to " + a[i].boost + " dB");
    if (Math.abs((b[i].max || 0) - (a[i].max || 0)) > 0.1) out.push("Hard Limiter Maximum now " + b[i].max + " dB, set to " + a[i].max + " dB");
  }
  return out;
}

module.exports = function (api) {
  var busy = null, range = null, say = api.status, lock = null, useAme = true, runDir = null, renderLog = [];
  // lock: the TOOLKIT COPY's sequence id once scanned; every later Premiere step names it.
  function call(p) { if (lock && !p.sequenceId) p.sequenceId = lock; return api.evalSkill(p); }
  function jsx(p) { return call(p).then(function (r) { if (!r.ok) throw new Error("[" + p.action + "] " + r.error); return r.details; }); }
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
      child.stdin.end(JSON.stringify({ mode: mode, wav: wav, ffmpeg: t.ff, target: TARGET, peakMax: PEAK_MAX, limit: LIMIT, limitMax: LIMIT_MAX, zeroBase: ZERO && !VOLFIRST, sharedBoost: SHARED, clips: clips.map(function (c) {
        var x = {}; for (var k in c) if (c.hasOwnProperty(k)) x[k] = c[k];
        x.a = c.a - off; x.b = c.b - off;
        return x;
      }) }));
    }).then(function (out) { var off = range ? range.a : 0; out.forEach(function (c) { c.a += off; c.b += off; }); return out; });
  }
  // One render of `tracks` (every other track muted) from In to Out, or the whole sequence.
  // Media Encoder first (Lee, 12 Dec 21:01: Premiere stays free while it renders); the mutes
  // and In/Out stay on the copy until the file is there, then go back. The file must be as long
  // as the range. Media Encoder not there, refusing, failing or giving a file of the wrong
  // length: rendered in Premiere instead (exportAsMediaDirect, as before), and said so.
  function render(dir, name, tracks) {
    var wav = path.join(dir, name + ".wav"), preset = path.join(api.skillDir, "..", "sound-pass", "wav-float.epr"), t0 = Date.now();
    function direct(why) {
      if (why) say("Level Dialogue: " + why + "; rendering " + name + " in Premiere instead…");
      else say("Level Dialogue: rendering (" + name + ")…");
      try { fs.unlinkSync(wav); } catch (e) {}
      return jsx({ action: "render", tracks: tracks, path: wav, range: range, preset: preset }).then(function () {
        renderLog.push({ name: name, via: "premiere", why: why || undefined, s: Math.round((Date.now() - t0) / 100) / 10 });
        return wav;
      });
    }
    if (!useAme) return direct(null);
    say("Level Dialogue: rendering " + name + " in Media Encoder (you can work in another sequence; leave the TOOLKIT COPY alone)…");
    return call({ action: "queue", tracks: tracks, path: wav, range: range, preset: preset }).then(function (q) {
      if (!q.ok) {
        if (q.details && q.details.restored === false) throw new Error("[queue] " + q.error);
        return direct("Media Encoder would not take the render (" + q.error + ")");
      }
      var d = q.details;
      return ame.wait(d.jobId, wav, { timeoutMs: Math.max(20 * 60000, d.seconds * 1000 * 3),
        onTick: function (ms) { if (ms % 15000 < 1000) say("Level Dialogue: Media Encoder rendering " + name + " (" + Math.round(ms / 1000) + " s)…"); } })
        .then(function (w) {
          return call({ action: "restore", saved: d.saved }).then(function (r) {
            if (!r.ok) throw new Error("[restore] " + r.error);
            if (!w.ok) return direct("Media Encoder: " + w.error);
            var got = wavSeconds(wav);
            if (got === null || Math.abs(got - d.seconds) > Math.max(0.5, d.seconds * 0.01))
              return direct("Media Encoder's file is " + (got === null ? "unreadable" : got.toFixed(1) + " s long, not " + d.seconds.toFixed(1) + " s"));
            renderLog.push({ name: name, via: "media encoder", s: Math.round((Date.now() - t0) / 100) / 10 });
            return wav;
          });
        });
    });
  }
  function changes(plan) {
    return plan.filter(function (c) { return c.action === "set"; }).map(function (c) {
      var ch = { track: c.track, id: c.id, delta: c.delta, keys: c.keys };
      // Crossing In or Out: keys are relative to the part inside; the jsx wants them from the clip's start.
      if (c.edge) { ch.range = [c.a, c.b]; ch.keys = (c.keys || []).map(function (k) { return [Math.round((k[0] + c.a - c.edge.a) * 1000) / 1000, k[1]]; }); return ch; }
      var s = byId[c.track + ":" + c.id] || c, nb = c.boost !== null && c.boost !== undefined ? c.boost : 0;
      // Our Hard Limiter: added where the clip needs a boost past Volume's +15 dB or the plan asks
      // for the limiter, kept (at the new boost, at the ceiling) where there is one already.
      if (nb > 0 || c.limit || s.hlIndex >= 0) hlChange(ch, s, nb);
      return ch;
    });
  }
  // Applies, then remembers which Hard Limiter is ours on each boosted or limited clip.
  var seqId = null, byId = {};
  function apply(list) {
    if (!list.length) return Promise.resolve();
    // Ours are remembered even when some clip failed, so a re-run never adds a second one.
    return call({ action: "apply", clips: list }).then(function (r) {
      var d = r.details, b = readBoosts();
      ((d && d.zeros) || []).forEach(function (x) {
        var c = byId[x.track + ":" + x.id];
        if (c && !x.error) c.ampDb = 0;
      });
      ((d && d.limits) || []).forEach(function (x) {
        var c = byId[x.track + ":" + x.id];
        if (!c || typeof x.index !== "number") return;
        b[limitKey(seqId, c)] = x.index; c.hlIndex = x.index; c.lim = true;
        if (!x.error && typeof x.boost === "number") c.boost = x.boost;
      });
      saveBoosts(b);
      if (!r.ok) throw new Error("[apply] " + r.error + (d && d.bad ? " " + d.bad.slice(0, 5).join("; ") : ""));
      return jsx({ action: "state", clips: list.map(function (c) { return { track: c.track, id: c.id }; }) }).then(function (st) {
        st.states.forEach(function (x) { if (x.found) setState[x.track + ":" + x.id] = x; });
        return d;
      });
    });
  }
  // What each changed clip read back as after its last change (key track:id).
  var setState = {};
  // End of the run: every changed clip read again; what moved since is marked "not as set".
  function readBack() {
    var keys = Object.keys(setState);
    if (!keys.length) return Promise.resolve([]);
    return jsx({ action: "state", clips: keys.map(function (k) { return { track: setState[k].track, id: setState[k].id }; }) }).then(function (st) {
      var bad = [];
      st.states.forEach(function (x) {
        var k = x.track + ":" + x.id, why = notAsSet(setState[k], x), c = byId[k];
        if (why.length) bad.push({ track: x.track, id: x.id, a: c ? c.a : 0, gain: c ? c.gain : null, why: why });
      });
      return bad;
    });
  }
  function remember(s) {
    seqId = s.sequenceId || s.name;
    if (s.sequenceId) lock = s.sequenceId;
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
    }).then(function (got) { return pass(t, dir, name, tracks, plan, got, 1, {}); }).then(function (got) {
      got.forEach(function (c) { var s = byId[c.track + ":" + c.id]; if (s) c.lim = s.lim; });
      left = got.filter(outside);
      return { plan: plan, outside: left, clipping: got.filter(function (c) { return c.peak !== null && c.peak > PEAK_MAX + 0.1; }),
        // Room tone moved unevenly from pause to pause (analyse.py pump, dB): a pumping sound.
        pumping: got.filter(function (c) { return c.pump > PUMP_DB; }) };
    });
  }
  // Speech loudness off by more than 1 dB in the render (boost, pan, overlaps): the whole clip
  // moves, then is rendered and checked again, up to PASSES times (Lee, 14 Dec 2026 22:05: one
  // correction left 31 of 98 cuts jumping 3 dB or more). Peaks never move a clip. A clip
  // crossing In or Out is not corrected as a whole (that would move it outside the range).
  // moved: Volume already added by earlier passes, per clip, on top of the plan's delta.
  var PASSES = 3, STUCK = 0.3, tried = {}, stuck = {}, passLog = [];
  function pass(t, dir, name, tracks, plan, got, n, moved) {
    got.forEach(function (c) { var s = byId[c.track + ":" + c.id]; if (s) c.lim = s.lim; });
    if (n > PASSES) return Promise.resolve(got);
    // Pieces of one take (analyse.py TAKE_GAP) move together by the take's average miss, so a
    // correction never opens a jump at their cuts (Lee, 15 Dec 2026 13:10). The loudest piece's
    // peak still caps it.
    var takeFix = {};
    got.forEach(function (c) {
      if (!c.take || c.edge) return;
      var t2 = takeFix[c.take] || (takeFix[c.take] = { sum: 0, n: 0, cap: Infinity });
      // Every piece's peak caps the move, no-speech pieces too (they move with the take).
      if (c.peak !== null && c.peak !== undefined) t2.cap = Math.min(t2.cap, ceilingOf(c) - c.peak);
      if (c.loudness === null) return;
      t2.sum += goalOf(c) - c.loudness; t2.n++;
    });
    function fixOf(c) {
      if (!c.take) return c.loudness !== null ? fixBy(c) : 0;
      var t2 = takeFix[c.take];
      return t2 && t2.n ? Math.min(t2.sum / t2.n, t2.cap) : 0;
    }
    // Stuck (Lee, 16 Dec 2026: "faster without losing any of the changes"): a clip (or a take)
    // whose last correction moved its speech by under STUCK of what was asked, usually pressed into
    // its limiter, is not pushed again; each Media Encoder render costs about 3 minutes, so a pass
    // left with only stuck clips is not rendered at all. They stay "off" and get check markers.
    var resp = {};
    got.forEach(function (c) {
      var k = c.track + ":" + c.id, h = tried[k];
      if (!h || c.loudness === null || h.loud === null || Math.abs(h.want) < 0.01) return;
      var g = c.take ? "t:" + c.take : k, r = resp[g] || (resp[g] = { got: 0, want: 0 });
      r.got += c.loudness - h.loud; r.want += h.want;
    });
    Object.keys(resp).forEach(function (g) { if (resp[g].got / resp[g].want < STUCK) stuck[g] = true; });
    function isStuck(c) { return !!stuck[c.take ? "t:" + c.take : c.track + ":" + c.id]; }
    var nStuck = got.filter(function (c) { return isStuck(c) && Math.abs(fixOf(c)) > 1; }).length;
    var fix = got.filter(function (c) { return (c.loudness !== null || c.take) && Math.abs(fixOf(c)) > 1 && !c.edge && !isStuck(c); }).map(function (c) {
      tried[c.track + ":" + c.id] = { loud: c.loudness, want: fixOf(c) };
      var s = byId[c.track + ":" + c.id] || c, k = c.track + ":" + c.id;
      var f = correction({ track: c.track, id: c.id, maxv: c.maxv, delta: c.delta + (moved[k] || 0), boost: s.boost, ampIndex: s.ampIndex, ampDb: s.ampDb, hlIndex: s.hlIndex }, fixOf(c));
      moved[k] = (moved[k] || 0) + f.delta;
      return f;
    }).filter(function (f) { return Math.abs(f.delta) > 0.01 || f.hl; });
    passLog.push({ track: name, pass: n, corrected: fix.length, stuck: nStuck, rendered: fix.length > 0 });
    if (!fix.length) return Promise.resolve(got);
    return apply(fix).then(function () { return check(t, dir, name + "-pass" + n, tracks, plan); }).then(function (g2) { return pass(t, dir, name, tracks, plan, g2, n + 1, moved); });
  }
  function check(t, dir, name, tracks, plan) {
    return render(dir, name, tracks).then(function (wav) {
      return analyse(t, "check", wav, plan.filter(function (c) { return c.action === "set"; })).then(function (r) { fs.unlinkSync(wav); return r; });
    });
  }
  function workDir() {
    var dir = path.join(WORK, new Date().toISOString().replace(/[:.]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    clearOldRenders(dir);
    runDir = dir;
    return dir;
  }
  function finish(dir, report, summary) {
    report.renders = renderLog;
    var viaP = renderLog.filter(function (r) { return r.via === "premiere"; }).length;
    if (useAme && renderLog.length) summary = summary.replace(/ Nothing saved\.$/, " " + (renderLog.length - viaP) + " of " + renderLog.length + " renders in Media Encoder" + (viaP ? " (" + viaP + " in Premiere: " + (renderLog.filter(function (r) { return r.why; })[0] || {}).why + ")" : "") + ". Nothing saved.");
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
    say(summary);
    return { ok: true, summary: summary, details: { workFolder: dir, range: range, sequenceId: lock, levelled: report.levelled ? report.levelled.length : undefined, outside: report.outside.map(function (c) { return "A" + (c.track + 1) + " " + tc(c.a) + " speech " + c.loudness.toFixed(1) + " LUFS"; }) } };
  }

  // "Target loudness" box: blank means DEFAULT_TARGET; anything else must read as -30 to -6.
  function targetOf(v) {
    if (v === undefined || v === null || String(v).trim() === "") return DEFAULT_TARGET;
    var n = parseFloat(String(v).replace(/lufs|db/ig, ""));
    return isNaN(n) || n < -30 || n > -6 ? null : n;
  }
  // "Dialogue peaks up to" (combined button): blank means DEFAULT_PEAK; else -6 to +6 dBFS.
  function peakOf(v, limit) {
    if (v === undefined || v === null || String(v).trim() === "") return limit ? LIMIT_PEAK : DEFAULT_PEAK;
    var n = parseFloat(String(v).replace(/dbfs|db/ig, ""));
    return isNaN(n) || n < -12 || n > 0 ? null : n;
  }
  function run(params) {
    setState = {}; tried = {}; stuck = {}; passLog = [];
    var tg = targetOf(params.target), pk = peakOf(params.peakMax, limitOn(params));
    if (tg === null) return Promise.resolve({ ok: false, error: "Target loudness \"" + params.target + "\" not understood (-30 to -6 LUFS, e.g. -16). Nothing was changed." });
    if (pk === null) return Promise.resolve({ ok: false, error: "Dialogue peaks up to \"" + params.peakMax + "\" not understood (-12 to 0 dBFS, e.g. -6). Nothing was changed." });
    TARGET = tg; PEAK_MAX = pk; LIMIT = limitOn(params);
    // Lee, 15 Dec 2026 15:24: "push it as far up as we can go with the volume on the clip then
    // boost it to the correct point with the limiter". Volume first, up to +15 dB, per clip; only
    // the rest is the Hard Limiter's Input Boost, so most clips get no limiter at all. Clips still
    // start from a flat 0 dB Volume (zeroBase, Lee 14 Dec 23:30). The shared boost is off.
    ZERO = params.zeroBase !== false; SHARED = params.sharedBoost === true;
    VOLFIRST = params.volumeFirst !== false; VMAX = ZERO && !SHARED && !VOLFIRST ? 0 : 15;
    useAme = params.ame !== false; lock = null; renderLog = [];
    var t = tools(), main = parseTracks(params.tracks, "A5-A16"), mixed = params.onlyListed !== false ? [] : parseTracks(params.check, "A18, A19"), dir;
    // "Only the dialogue tracks listed" (Lee, 12 Dec 20:51): the mixed tracks are skipped, so
    // none of their one-track renders runs and nothing on them changes.
    say = typeof params.onStatus === "function" ? params.onStatus : api.status;
    range = null;
    var voice, spoken = [], checks = [], ignored = 0, report = { levelled: [], boosted: [], limited: [], needGain: [], outside: [], clipping: [], noSpeech: [] };
    function take(r) {
      report.levelled = report.levelled.concat(r.plan.filter(function (c) { return c.action === "set"; }));
      report.boosted = report.boosted.concat(r.plan.filter(function (c) { return c.action === "set" && c.boost > 0; }).map(function (c) {
        return { track: c.track, a: c.a, id: c.id, note: "boosted +" + c.boost.toFixed(1) + " dB" + (c.short_by ? ", still " + c.short_by + " dB short" : "") };
      }));
      report.needGain = report.needGain.concat(r.plan.filter(function (c) { return c.short_by > 0; }));
      // Limited: lines whose loudest words the limiter takes down (with the limiter ticked).
      report.limited = report.limited.concat(r.plan.filter(function (c) { return c.action === "set" && c.limit; }).map(function (c) {
        return { track: c.track, a: c.a, id: c.id, limitBy: c.limitBy };
      }));
      report.outside = report.outside.concat(r.outside);
      report.clipping = report.clipping.concat(r.clipping || []);
      report.pumping = (report.pumping || []).concat(r.pumping || []);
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
    }).then(function () { return jsx({ action: "scan", tracks: main, skipNat: !!params.skipNat }); }).then(function (s) {
      remember(s);
      voice = s.clips.filter(function (c) { return inRange(c, range); }).map(function (c) { return limit(c, range); });
      report.muted = s.muted; report.noGain = s.noGain;
      // Volume baseline 0 dB: every dialogue clip (not one crossing In or Out, which keeps its
      // Volume outside the range) starts flat at 0 dB, Lee's old keys and levels cleared on the copy.
      var flat = ZERO ? voice.filter(function (c) { return !c.edge; }) : [];
      return (flat.length ? jsx({ action: "flatten", clips: flat.map(function (c) { return { track: c.track, id: c.id }; }) }) : Promise.resolve()).then(function () {
        flat.forEach(function (c) { c.maxv = 0; c.keyed = false; });
        voice.forEach(function (c) { c.ride = !c.keyed; });
      });
    }).then(function () {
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
      }).concat(checks.map(function (c) { return { t: c.a, kind: "check", note: note(c, c.action === "nospeech" ? (ZERO && !c.edge ? "no clear speech found; Volume set to 0 dB, not levelled" : "no clear speech found; left as it was") : "might be speech; not levelled") }; }))
        .concat((report.pumping || []).map(function (c) { return { t: c.a, kind: "check", note: note(c, "room tone moves " + c.pump + " dB between pauses; listen for pumping") }; }))
        // Still off target or over the peak ceiling in the last check render (16 Dec 2026).
        .concat(report.outside.map(function (c) { return { t: c.a, kind: "check", note: note(c, "speech " + c.loudness.toFixed(1) + " LUFS after levelling, aim " + goalOf(c).toFixed(1) + "; listen") }; }))
        .concat(report.clipping.map(function (c) { return { t: c.a, kind: "check", note: note(c, "peaks " + c.peak.toFixed(1) + " dBFS, over " + PEAK_MAX + "; listen") }; }));
      return readBack().then(function (bad) {
        report.notAsSet = bad; report.passes = passLog;
        add = add.concat(bad.map(function (c) { return { t: c.a, kind: "not as set", note: note(c, c.why.join("; ")) }; }));
        return jsx({ action: "markers", remove: ["needs gain", "check", "not as set"], add: add, within: range ? [range.a, range.b] : null });
      });
    }).then(function () {
      report.checks = checks; report.ignored = ignored;
      var edges = report.levelled.filter(function (c) { return c.edge; }).length;
      // Pieces of cut-up takes held near their take's level rather than on TARGET (Lee, 15 Dec
      // 2026: no jumps at cuts), named when one sits more than OFF dB from TARGET.
      function takesNote() {
        var tp = report.levelled.filter(function (c) { return c.take; }), off = tp.filter(function (c) { return typeof c.goal === "number" && Math.abs(goalOf(c) - TARGET) > OFF; });
        if (!tp.length) return "";
        report.takeHeld = off.map(function (c) { return { track: c.track, a: c.a, goal: goalOf(c) }; });
        return "; " + tp.length + " piece(s) of cut-up takes kept within " + 2 + " dB of each other" + (off.length ? " (" + off.length + " sit more than " + OFF + " dB off " + TARGET + " to stay with their take, most " + Math.max.apply(null, off.map(function (c) { return Math.abs(goalOf(c) - TARGET); })).toFixed(1) + " dB: " + off.slice(0, 4).map(function (c) { return "A" + (c.track + 1) + " " + tc(c.a); }).join(", ") + ")" : "");
      }
      return finish(dir, report, (range ? "Between In " + tc(range.a) + " and Out " + tc(range.b) + " (nothing outside changed" + (edges ? "; " + edges + " clip(s) crossing an edge changed only inside it" : "") + "): " : "") + report.levelled.length + " clips levelled (" + report.boosted.length + " boosted past +15 dB with Hard Limiter Input Boost" + (LIMIT ? ", " + report.limited.length + " with a Hard Limiter at " + PEAK_MAX + " dB for their loudest words" : "") + ")" + takesNote() + ", " + report.needGain.length + " need gain, " + checks.length +
        " to check (" + report.noSpeech.length + " with no clear speech, left as they were), " + ignored + " with no speech ignored, " + report.outside.length +
        " more than " + OFF + " dB off " + TARGET + " LUFS speech" + (params.onlyListed !== false ? "; only " + String(params.tracks || "A5-A16") + " done, all other tracks ignored" : "") + (report.clipping.length ? ", " + report.clipping.length + " peaking over " + PEAK_MAX + " dB" : "") + ", " + (report.pumping || []).length + " with room tone moving over " + PUMP_DB + " dB between pauses (marked)" + (Object.keys(stuck).length ? "; " + Object.keys(stuck).length + " clip(s) or take(s) that did not move when corrected not pushed again" : "") + (report.notAsSet.length ? "; " + report.notAsSet.length + " clip(s) no longer as set when read back at the end (red \"not as set\" markers)" : "; every changed clip read back as set") + ". Nothing saved.");
    });
  }

  // Second button: marked clips whose Audio Gain has gone up since they were marked.
  function marked(params) {
    TARGET = DEFAULT_TARGET; PEAK_MAX = DEFAULT_PEAK; LIMIT = false; setState = {}; tried = {}; stuck = {}; passLog = [];
    useAme = params.ame !== false; lock = null; renderLog = [];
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
      runDir = null;
      return new Promise(function (ok) { ok(fn(params || {})); }).catch(function (e) {
        clearRenders(runDir); // a stopped run's renders go now, not at the next run
        say("Level Dialogue stopped: " + e.message);
        return { ok: false, error: "Level Dialogue stopped: " + e.message };
      }).then(function (r) { busy = null; return r; });
    };
  }
  // The combined button, before Duck Music: the copy this run levelled back in front.
  function frontAction(params) {
    if (!params || !params.sequenceId) return Promise.resolve({ ok: false, error: "No sequence id." });
    return api.evalSkill({ action: "front", sequenceId: params.sequenceId });
  }
  return { notAsSet: notAsSet, actions: { run: guard("Level Dialogue", run), marked: guard("Level marked clips", marked), front: frontAction }, busy: function () { return busy; } };
};
