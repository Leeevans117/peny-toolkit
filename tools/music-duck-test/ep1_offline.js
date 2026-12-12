// Offline run of Duck music under dialogue on Lee's Episode 1 (no Premiere): the sequence as
// read from a copy of the .prproj (ducking-sample/ep1-audio-all.json) is turned into the scan
// premiere.jsx would return, the NAT track goes through detect.py from the source media, the
// plan is made with plan.js, and the result is compared with Lee's own music dips
// (ducking-sample/dip-analysis.json).
//   node ep1_offline.js <ep1-audio-all.json> <dip-analysis.json> <out folder> [python3]
var fs = require("fs"), path = require("path"), cp = require("child_process");
var SKILL = path.join(__dirname, "..", "..", "skills", "music-duck");
var P = require(path.join(SKILL, "plan.js"));
var src = process.argv[2], dipsFile = process.argv[3], out = process.argv[4], py = process.argv[5] || "python3";
fs.mkdirSync(out, { recursive: true });
var ep = JSON.parse(fs.readFileSync(src, "utf-8")), lee = JSON.parse(fs.readFileSync(dipsFile, "utf-8"));

function fixPath(p) { return p && p.indexOf(":Volumes/:") >= 0 ? "/Volumes/" + p.split(":Volumes/:")[1] : p; }
function level(c) {
  var e = (c.effects || []).filter(function (x) { return /^Internal Volume/.test(x.match_name || ""); })[0];
  var p = e && e.params.filter(function (x) { return x.name === "Level"; })[0];
  if (!p) return [[c.timeline_start_s, 0]];
  if (p.keyframes && p.keyframes.length) return p.keyframes.map(function (k) { return [k.timeline_time_s, k.dB === null ? -120 : k.dB]; });
  return [[c.timeline_start_s, p.CurrentValue_dB === null ? -120 : p.CurrentValue_dB]];
}

// The scan premiere.jsx "scan" returns (same fields).
var scan = { sequence: "Ep 1 (from .prproj copy)", tracks: [], clips: [] };
ep.tracks.forEach(function (t) {
  var idx = parseInt(t.track.slice(1), 10) - 1;
  scan.tracks.push({ index: idx, name: t.name || "", muted: false });
  t.clips.forEach(function (c) {
    var media = fixPath(c.source_media_path), speed = Number(c.playback_speed) || 1;
    scan.clips.push({ track: idx, key: idx + ":" + c.start_ticks, name: c.clip_name, start: c.timeline_start_s, end: c.timeline_end_s,
      inPoint: c.source_in_s, speed: speed, disabled: (c.is_muted_field || "").toLowerCase() === "true", gainDb: c.clip_gain_dB, volume: level(c),
      nested: c.source_class === "AudioSequenceSource",
      pieces: c.source_class === "AudioSequenceSource" ? [] : [{ media: media, in: c.source_in_s, start: c.timeline_start_s, end: c.timeline_end_s, speed: speed }] });
  });
});

var rl = P.roles(scan.tracks, "A1-A4", "A5-A16");
var natTrack = rl.filter(function (r) { return r.role === "nat"; });
var nat = scan.clips.filter(function (c) { return natTrack.length && c.track === natTrack[0].index && !c.disabled; });
var job = { ffmpeg: "/opt/homebrew/bin/ffmpeg", work: out, tune: process.env.TUNE ? JSON.parse(process.env.TUNE) : {}, clips: nat.map(function (c) {
  return { id: c.key, start: c.start, end: c.end, gainDb: c.gainDb || 0, volume: c.volume, pieces: c.pieces };
}) };
var t0 = Date.now();
var r = cp.spawnSync(py, [path.join(SKILL, "detect.py")], { input: JSON.stringify(job), maxBuffer: 1 << 28 });
if (r.status !== 0) { console.error(String(r.stderr)); process.exit(1); }
var det = JSON.parse(String(r.stdout)), detectSec = (Date.now() - t0) / 1000;
fs.writeFileSync(path.join(out, "detect.json"), JSON.stringify(det, null, 1));
var natRegions = {};
det.clips.forEach(function (c) { natRegions[c.id] = c.regions; });

var regions = P.regionsFrom(scan, rl, natRegions);
var music = scan.clips.filter(function (c) { var x = rl[c.track]; return x && x.role === "music"; })
  .map(function (c) { return { key: c.key, track: c.track, start: c.start, end: c.end, gainDb: -6 }; });
var plan = P.plan({ regions: regions, music: music });
fs.writeFileSync(path.join(out, "plan.json"), JSON.stringify({ roles: rl, regions: regions, plan: plan }, null, 1));

// Agreement with Lee, sampled every 0.1 s over the time a music clip plays.
var leeDips = lee.dips.map(function (d) { return { track: parseInt(d.track.slice(1), 10) - 1, a: d.down_start, b: d.up_end, main: d.main_dialogue_track }; });
function leeDown(track, t) { for (var i = 0; i < leeDips.length; i++) if (leeDips[i].track === track && t >= leeDips[i].a && t <= leeDips[i].b) return true; return false; }
var both = 0, onlyLee = 0, onlyMine = 0, neither = 0;
music.forEach(function (m) {
  for (var t = m.start; t < m.end; t += 0.1) {
    var a = leeDown(m.track, t), b = P.valueAt(plan.curve, t) < P.UP - 1;
    if (a && b) both++; else if (a) onlyLee++; else if (b) onlyMine++; else neither++;
  }
});
// Each of Lee's dips: share of its ducked time that the plan also ducks.
function cover(d) { var n = 0, k = 0; for (var t = d.a; t <= d.b; t += 0.1) { n++; if (P.valueAt(plan.curve, t) < P.UP - 1) k++; } return n ? k / n : 0; }
var natDips = leeDips.filter(function (d) { return d.main === "A16"; }), spDips = leeDips.filter(function (d) { return d.main !== "A16"; });
function caught(list) { return list.filter(function (d) { return cover(d) >= 0.5; }).length; }
var speechSec = det.clips.reduce(function (s, c) { return s + c.regions.reduce(function (x, g) { return x + g[1] - g[0]; }, 0); }, 0);
var natSec = nat.reduce(function (s, c) { return s + c.end - c.start; }, 0);
// NAT clips with media: every 0.1 s, is it detected speech, and is Lee's music down there?
var nb = { both: 0, onlyLee: 0, onlyMine: 0, neither: 0 };
nat.filter(function (c) { return !c.nested; }).forEach(function (c) {
  var g = natRegions[c.key] || [];
  for (var t = c.start + 0.05; t < c.end; t += 0.1) {
    var a = leeDips.some(function (d) { return t >= d.a && t <= d.b; }), b = g.some(function (x) { return t >= x[0] && t <= x[1]; });
    nb[a && b ? "both" : a ? "onlyLee" : b ? "onlyMine" : "neither"]++;
  }
});
var keyCount = plan.clips.reduce(function (s, c) { return s + c.keys.length; }, 0);
var res = {
  detectSeconds: detectSec, natClips: nat.length, natNested: nat.filter(function (c) { return c.nested; }).length, natMissing: det.missing.length,
  natSpeechRegions: det.clips.reduce(function (s, c) { return s + c.regions.length; }, 0), natSpeechSec: Math.round(speechSec), natClipSec: Math.round(natSec),
  natClipsWithSpeech: det.clips.filter(function (c) { return c.regions.length; }).length,
  regions: regions.length, stretches: plan.stretches.length, musicClips: music.length, ducked: plan.clips.filter(function (c) { return c.ducked; }).length, keyframes: keyCount,
  agreement: { both: both, onlyLee: onlyLee, onlyMine: onlyMine, neither: neither, samples: both + onlyLee + onlyMine + neither,
    agree: Math.round((both + neither) / (both + onlyLee + onlyMine + neither) * 1000) / 10,
    leeDownAlsoMine: Math.round(both / (both + onlyLee) * 1000) / 10, mineDownAlsoLee: Math.round(both / (both + onlyMine) * 1000) / 10 },
  natFrames: nb, natRecallVsLee: Math.round(nb.both / (nb.both + nb.onlyLee) * 1000) / 10, natPrecisionVsLee: Math.round(nb.both / (nb.both + nb.onlyMine) * 1000) / 10,
  leeDipsCaught: { speech: caught(spDips) + "/" + spDips.length, nat: caught(natDips) + "/" + natDips.length }
};
fs.writeFileSync(path.join(out, "compare.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
