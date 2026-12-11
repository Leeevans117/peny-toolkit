/* Find answers: use Premiere's own transcript when the clips have one (Lee, 11 Dec 2026:
 * "The first choice is to check if there is a premiere transcript"), else whisper.
 *
 * Premiere's transcripts can only be read with the UXP API, so the small add-on in
 * uxp/peny-transcripts (Premiere > Window > UXP Plugins > Peny Transcripts) fetches them
 * through files in DIR. Here they are turned into whisper-style lines in sequence time:
 *  - each sequence audio piece (scan.segments) takes the words of its source clip between
 *    its in and out point; Premiere's word times are read as seconds from the start of the
 *    media file, the same as the piece's inPoint (an assumption the sound check below tests);
 *  - where pieces on several tracks overlap (camera sound under the lav), the lowest track
 *    with a transcript wins, so words are never doubled;
 *  - if more than MAX_GAP_S of the sequence's sound has no transcript, it is not used;
 *  - the words must sit on the sequence's speech: words on sound, gaps between them quiet,
 *    and better than with the words shifted (catches a wrong time base); else not used.
 * Any "not used" falls back to whisper with the reason in the Log. */

var fs = require("fs");
var path = require("path");
var pipeline = require("./pipeline.js");

var DIR = "/tmp/peny-toolkit/premiere-transcripts";
var ALIVE_MS = 15000, MAX_GAP_S = 3, LINE_MAX_S = 12, LINE_GAP_S = 0.8;

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch (e) { return null; } }

function alive() {
  var a = readJson(path.join(DIR, "alive.json"));
  return !!(a && a.at && Date.now() - a.at < ALIVE_MS);
}

// Asks the add-on for these media files' transcripts. Resolves the response, or rejects.
function request(paths, timeoutMs) {
  var id = "r" + Date.now() + "-" + Math.floor(Math.random() * 1e6);
  var req = path.join(DIR, "requests"), res = path.join(DIR, "responses", id + ".json");
  fs.mkdirSync(req, { recursive: true });
  fs.mkdirSync(path.join(DIR, "responses"), { recursive: true });
  fs.writeFileSync(path.join(req, id + ".json.part"), JSON.stringify({ id: id, paths: paths }));
  fs.renameSync(path.join(req, id + ".json.part"), path.join(req, id + ".json"));
  var t0 = Date.now();
  return new Promise(function (ok, no) {
    (function wait() {
      if (fs.existsSync(res)) {
        var j = readJson(res);
        try { fs.unlinkSync(res); } catch (e) {}
        return j ? ok(j) : no(new Error("the add-on's reply could not be read"));
      }
      if (Date.now() - t0 > (timeoutMs || 60000)) {
        try { fs.unlinkSync(path.join(req, id + ".json")); } catch (e) {}
        return no(new Error("the Peny Transcripts add-on did not answer within " + Math.round((timeoutMs || 60000) / 1000) + " s"));
      }
      setTimeout(wait, 250);
    }());
  });
}

function mediaOf(s) { return s.media || s.path; }

// Joins intervals [{a,b}] that touch.
function union(list) {
  var s = list.slice().sort(function (x, y) { return x.a - y.a; }), out = [];
  s.forEach(function (x) { var l = out[out.length - 1]; if (l && x.a <= l.b + 0.01) l.b = Math.max(l.b, x.b); else out.push({ a: x.a, b: x.b }); });
  return out;
}
function inside(t, list) { for (var i = 0; i < list.length; i++) if (t >= list[i].a && t < list[i].b) return true; return false; }
function uncovered(seg, cov) { // seconds of [seg.start, seg.end) outside cov
  var left = seg.end - seg.start;
  cov.forEach(function (c) { left -= Math.max(0, Math.min(seg.end, c.b) - Math.max(seg.start, c.a)); });
  return Math.max(0, left);
}

/* transcripts: { mediaPath: parsed Premiere JSON }. Returns { ok, reason, lines, words,
 * gapSeconds, missing: [piece names], speakers } with lines = [{a, b, text, speaker}]. */
function build(segments, transcripts) {
  var tracks = {}, order = [];
  segments.forEach(function (s) { if (!tracks[s.track]) { tracks[s.track] = []; order.push(s.track); } tracks[s.track].push(s); });
  order.sort(function (x, y) { return x - y; });
  var cov = [], words = [], speakers = {};
  order.forEach(function (tr) {
    var mine = [];
    tracks[tr].forEach(function (s) {
      var t = transcripts[mediaOf(s)];
      if (!t || !t.segments) return;
      (t.speakers || []).forEach(function (sp) { speakers[sp.id] = sp.name; });
      var len = s.end - s.start;
      t.segments.forEach(function (g) {
        (g.words || []).forEach(function (w) {
          var rel = w.start - s.inPoint;
          if (rel < 0 || rel >= len) return;
          var at = s.start + rel;
          if (inside(at, cov)) return; // a lower track already has the words here
          words.push({ a: at, b: Math.min(s.end, at + (w.duration || 0)), text: String(w.text || ""), eos: !!w.eos,
            punct: w.type === "punctuation", speaker: g.speaker || "" });
        });
      });
      mine.push({ a: s.start, b: s.end });
    });
    cov = union(cov.concat(mine));
  });
  var gap = 0, missing = [];
  segments.forEach(function (s) {
    var u = uncovered(s, cov);
    if (u > 0.05) { gap += u; if (missing.indexOf(s.name) < 0) missing.push(s.name); }
  });
  // Overlapping pieces count their shared time twice above; good enough for a limit.
  words.sort(function (x, y) { return x.a - y.a; });
  var lines = [], cur = null;
  words.forEach(function (w) {
    var brk = !cur || w.speaker !== cur.speaker || w.a - cur.b > LINE_GAP_S || cur.eos || w.b - cur.a > LINE_MAX_S;
    if (brk && !w.punct) { cur = { a: w.a, b: w.b, text: w.text, speaker: w.speaker, eos: w.eos }; lines.push(cur); return; }
    if (!cur) return;
    cur.text += (w.punct ? "" : " ") + w.text; cur.b = Math.max(cur.b, w.b); cur.eos = w.eos;
  });
  lines.forEach(function (l) { delete l.eos; l.text = l.text.trim(); });
  var res = { lines: lines.filter(function (l) { return l.text; }), words: words.length, gapSeconds: Math.round(gap * 10) / 10, missing: missing, speakers: speakers };
  if (!words.length) { res.ok = false; res.reason = "no words in Premiere's transcripts of these clips"; return res; }
  if (gap > MAX_GAP_S) { res.ok = false; res.reason = Math.round(gap) + " s of the sequence's sound has no Premiere transcript (" + missing.slice(0, 3).join(", ") + (missing.length > 3 ? " and " + (missing.length - 3) + " more" : "") + ")"; return res; }
  res.ok = true;
  return res;
}

/* Do the words sit on the speech in wav (16 kHz mono, sequence time)? Score = share of word
 * time that is speech minus share of quiet-gap time (>= 1 s with no words) that is speech.
 * Checked at the times as read and shifted by up to 5 s: the times as read must score well
 * and not worse than a shift (a wrong time base scores better shifted, or badly at 0). */
function soundCheck(lines, wav) {
  var db = null;
  try { db = pipeline.readWavDb(wav); } catch (e) {}
  if (!db || !db.length) return { ok: true, note: "no sound to check against" };
  var th = pipeline.speechThreshold(db), F = 0.02, n = db.length;
  function score(shift) {
    var inW = 0, nW = 0, inG = 0, nG = 0, i, f;
    for (i = 0; i < lines.length; i++) {
      for (f = Math.round((lines[i].a + shift) / F); f < Math.round((lines[i].b + shift) / F); f++) if (f >= 0 && f < n) { nW++; if (db[f] > th) inW++; }
      var next = lines[i + 1];
      if (next && next.a - lines[i].b >= 1) {
        for (f = Math.round((lines[i].b + 0.2 + shift) / F); f < Math.round((next.a - 0.2 + shift) / F); f++) if (f >= 0 && f < n) { nG++; if (db[f] > th) inG++; }
      }
    }
    return (nW ? inW / nW : 0) - (nG ? inG / nG : 0);
  }
  var s0 = score(0), best = s0, bestShift = 0;
  [-5, -2, -1, -0.5, 0.5, 1, 2, 5].forEach(function (sh) { var s = score(sh); if (s > best) { best = s; bestShift = sh; } });
  var r = { score: Math.round(s0 * 100) / 100, best: Math.round(best * 100) / 100, bestShift: bestShift };
  r.ok = s0 >= 0.25 && s0 >= best - 0.05;
  if (!r.ok) r.reason = "Premiere's word times don't line up with the sequence's sound (score " + r.score + ", best " + r.best + " when moved " + bestShift + " s)";
  return r;
}

function writeWhisperJson(dir, lines) {
  var out = { source: "premiere", transcription: lines.map(function (l) {
    return { offsets: { from: Math.round(l.a * 1000), to: Math.round(l.b * 1000) }, text: " " + l.text };
  }) };
  var file = path.join(dir, "transcript.json");
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  function srt(ms) {
    function p(x, w) { x = String(x); while (x.length < w) x = "0" + x; return x; }
    return p(Math.floor(ms / 3600000), 2) + ":" + p(Math.floor(ms / 60000) % 60, 2) + ":" + p(Math.floor(ms / 1000) % 60, 2) + "," + p(ms % 1000, 3);
  }
  fs.writeFileSync(path.join(dir, "transcript.srt"), out.transcription.map(function (l, i) {
    return (i + 1) + "\n" + srt(l.offsets.from) + " --> " + srt(l.offsets.to) + "\n" + l.text.trim() + "\n";
  }).join("\n"));
  return file;
}

/* The whole step: resolves { ok: true, file, note } with transcript.json written in dir, or
 * { ok: false, reason } (never rejects) so the caller runs whisper instead. */
function tryUse(scan, wav, dir, opts) {
  opts = opts || {};
  if (!alive()) return Promise.resolve({ ok: false, reason: "the Peny Transcripts add-on is not running in Premiere (Window > UXP Plugins > Peny Transcripts)" });
  var paths = [];
  scan.segments.forEach(function (s) { var m = mediaOf(s); if (paths.indexOf(m) < 0) paths.push(m); });
  return request(paths, opts.timeoutMs).then(function (res) {
    if (res.error) return { ok: false, reason: "the add-on said: " + res.error };
    var tx = {}, bad = 0;
    (res.results || []).forEach(function (r) {
      if (!r.json) return;
      try { tx[r.path] = JSON.parse(r.json); } catch (e) { bad++; }
    });
    fs.writeFileSync(path.join(dir, "premiere-transcripts.json"), JSON.stringify(res, null, 1));
    var b = build(scan.segments, tx);
    if (!b.ok) return { ok: false, reason: b.reason + (bad ? "; " + bad + " transcript(s) unreadable" : "") };
    var chk = soundCheck(b.lines, wav);
    if (!chk.ok) return { ok: false, reason: chk.reason };
    var file = writeWhisperJson(dir, b.lines);
    return { ok: true, file: file, lines: b.lines.length, words: b.words, check: chk,
      note: Object.keys(tx).length + " clip transcript(s), " + b.lines.length + " lines, " + b.words + " words, sound check " + chk.score };
  }).catch(function (e) { return { ok: false, reason: e.message || String(e) }; });
}

module.exports = { tryUse: tryUse, build: build, soundCheck: soundCheck, alive: alive, request: request, DIR: DIR };
