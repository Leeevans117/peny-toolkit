/* Duck music under dialogue: from dialogue regions to music Volume keyframes (pure, no I/O;
 * used by panel.js and by tools/music-duck-test).
 *
 * plan({ regions: [{a, b, level}], music: [{key, start, end, gainDb}], ... }) works in
 * sequence seconds and total music level (clip gain + Volume, dB):
 * 1. Step function: every moment covered by a region sits at the deepest covering level
 *    (FULL under every dialogue track: Commentator, IV and every other track alike), else UP (-6). Neighbouring regions merge.
 * 2. Gaps under GAP_FILL s between two ducked stretches stay down (at the shallower of the two).
 * 3. Ramps: each ducked stretch [a, b] at level L wants the music at UP until
 *    a + INTO - DOWN_RAMP, a straight line down to L at a + INTO (the fade finishes INTO s
 *    after the line starts, so the music is still partly up as the first word lands: no quiet
 *    hole before it), L until b + UP_DELAY, then a straight line back up to UP
 *    over UP_RAMP. The music follows the lowest of these at every moment, so the deeper duck
 *    always wins and overlapping ramps never fight.
 * 4. That curve is sampled every STEP s and reduced to its corners, then thinned so Lee can
 *    drag it by hand: values to 0.1 dB, no key inside a hold (same value both sides), and
 *    back-to-back slopes the same way merged into one straight line. Each dip edge is then
 *    exactly two keys (top and bottom of the ramp) and nothing else.
 * 5. Each music clip: Volume dB = curve - its clip gain, keys at the corners inside the clip;
 *    a key on the clip's first or last frame only when the clip starts or ends mid-ramp; a
 *    clip whose value never changes gets one static value and no keys. */
// Lee, 12 Dec 2026 (19:51): the music Volume reads -14 dB under dialogue, on top of the -6 dB
// clip gain (-20 total); shorter ramps, 0.6 s each way (his own Ep 1 dips). The panel can pass
// other values (skill.json settings).
var UP = -6, DIP = -14, FULL = UP + DIP;
var GAP_FILL = 3, DOWN_RAMP = 0.6, UP_RAMP = 0.6;
// 12 Dec 2026 (21:31): the fade up starts as the line ends (it waited 0.1 s). Ep 2 Mix3 Copy 01
// clips end a median 0.08 s after the last word, so the music starts back ~0.1 s after it.
var UP_DELAY = 0;
// Lee, 12 Dec 2026 (21:13): a gap shorter than GAP_FILL s is not held flat: the music rises
// GAP_BUMP dB above the dip (-14 -> -7 Volume), holds, and dips again for the next line, with
// the same fades. A gap too short for both fades and the lead (UP_DELAY + fade up + fade
// down) stays down. GAP_BUMP 0: every short gap stays down, as before.
var GAP_BUMP = 7;
// Lee, 12 Dec 2026 (21:27): "dip slightly over the dialogue": the fade down was all before the
// line, leaving a quiet moment before each one. His own Ep 1 dips (dip-analysis.md): the fade
// starts ~0.2 s before the dialogue clip and finishes ~0.4 s into it (clips trimmed to within
// 0.25 s of the first word there). INTO 0: the old timing (fully down as the line starts).
var INTO = 0.4;
var STEP = 0.01, TOL = 0.05, SAME = 0.05;
var VOL_MAX = 15, VOL_MIN = -96;

function r3(x) { return Math.round(x * 1000) / 1000; }
function r2(x) { return Math.round(x * 100) / 100; }
function r1(x) { return Math.round(x * 10) / 10; }

// [{a, b, level}] -> sorted, non-overlapping ducked stretches [{a, b, level}] (deepest wins).
function steps(regions, up) {
  var pts = [], i;
  regions.forEach(function (r) { if (r.b > r.a && r.level < up) { pts.push(r.a, r.b); } });
  pts.sort(function (x, y) { return x - y; });
  var uniq = [];
  for (i = 0; i < pts.length; i++) if (!uniq.length || pts[i] - uniq[uniq.length - 1] > 1e-6) uniq.push(pts[i]);
  // Sweep: regions sorted by start; active set small.
  var rs = regions.filter(function (r) { return r.b > r.a && r.level < up; }).sort(function (x, y) { return x.a - y.a; });
  var out = [], k = 0, active = [];
  for (i = 0; i + 1 < uniq.length; i++) {
    var a = uniq[i], b = uniq[i + 1], m = (a + b) / 2;
    while (k < rs.length && rs[k].a <= m) active.push(rs[k++]);
    active = active.filter(function (r) { return r.b > m; });
    if (!active.length) continue;
    var lv = up;
    active.forEach(function (r) { if (r.level < lv) lv = r.level; });
    var last = out[out.length - 1];
    if (last && Math.abs(last.b - a) < 1e-6 && last.level === lv) last.b = b;
    else out.push({ a: a, b: b, level: lv });
  }
  return out;
}

// Gaps shorter than gap between two stretches are filled at the shallower neighbour's level,
// except those at least bumpMin s long when bumps is an array: those stay open and are listed
// in bumps as {a, b, from, to} (the stretches either side keep their own levels).
function fillGaps(st, gap, bumps, bumpMin) {
  var out = [];
  st.forEach(function (s) {
    var last = out[out.length - 1];
    var g = last ? s.a - last.b : 0;
    if (last && bumps && g > 1e-6 && g < gap && g >= bumpMin - 1e-6) {
      bumps.push({ a: last.b, b: s.a, from: last.level, to: s.level });
      out.push({ a: s.a, b: s.b, level: s.level });
      return;
    }
    if (last && g > 1e-6 && g < gap) {
      var lv = Math.max(last.level, s.level);
      if (last.level === lv) last.b = s.a; else out.push({ a: last.b, b: s.a, level: lv });
      last = out[out.length - 1];
    }
    if (last && Math.abs(s.a - last.b) < 1e-6 && last.level === s.level) last.b = s.b;
    else out.push({ a: s.a, b: s.b, level: s.level });
  });
  return out;
}

// The curve (lowest of every stretch's wish), sampled every STEP from 0 to end.
function envelope(st, end, o) {
  var n = Math.ceil(end / STEP) + 2, env = new Float64Array(n), i;
  for (i = 0; i < n; i++) env[i] = o.up;
  st.forEach(function (s) {
    var t1 = s.a + o.into, t0 = t1 - o.down, t2 = s.b + o.delay, t3 = t2 + o.upRamp;
    var i0 = Math.max(0, Math.floor(t0 / STEP)), i1 = Math.min(n - 1, Math.ceil(t3 / STEP));
    for (i = i0; i <= i1; i++) {
      var t = i * STEP;
      // Down line and up line, each held at L past its end; the higher of the two (a line
      // shorter than the fade into it gives a shallow V, never a jump).
      var dn = t >= t1 ? s.level : (o.down > 0 ? o.up + (s.level - o.up) * Math.max(0, (t - t0) / o.down) : o.up);
      var upv = t <= t2 ? s.level : (o.upRamp > 0 ? s.level + (o.up - s.level) * Math.min(1, (t - t2) / o.upRamp) : o.up);
      var v = Math.max(dn, upv);
      if (v < env[i]) env[i] = v;
    }
  });
  // Short-gap bumps: from the line before, wait the lead, fade up to (shallower side + bump)
  // over the fade up, hold, fade down to the next line's level, there INTO s into that line.
  // Lower than either neighbour's own full-rise ramps, so the lowest wins here as elsewhere.
  (o.bumps || []).forEach(function (g) {
    var top = Math.min(o.up, Math.max(g.from, g.to) + o.bump);
    var u0 = g.a + o.delay, u1 = u0 + o.upRamp, d1 = g.b + o.into, d0 = d1 - o.down;
    var i0 = Math.max(0, Math.floor(g.a / STEP)), i1 = Math.min(n - 1, Math.ceil(d1 / STEP));
    for (i = i0; i <= i1; i++) {
      var t = i * STEP, v;
      if (t <= u0) v = g.from;
      else if (t < u1) v = g.from + (top - g.from) * (t - u0) / o.upRamp;
      else if (t < d0) v = top;
      else v = top + (g.to - top) * Math.min(1, (t - d0) / o.down);
      if (v < env[i]) env[i] = v;
    }
  });
  return env;
}

// Corners of a sampled piecewise-straight curve: [[t, dB]], first and last sample included.
function corners(env, tol) {
  var out = [[0, env[0]]], n = env.length, i = 0;
  while (i < n - 1) {
    // Extend a straight line from i as far as every sample stays within tol.
    var j = i + 1, best = j;
    while (j < n) {
      var ok = true, slope = (env[j] - env[i]) / (j - i);
      for (var k = i + 1; k < j; k++) if (Math.abs(env[i] + slope * (k - i) - env[k]) > tol) { ok = false; break; }
      if (!ok) break;
      best = j;
      // Flat runs are long: jump ahead while the value does not change.
      if (slope === 0) { while (j + 1 < n && env[j + 1] === env[i]) j++; best = j; }
      j++;
    }
    out.push([best * STEP, env[best]]);
    i = best;
  }
  return out.map(function (p) { return [r3(p[0]), r2(p[1])]; });
}

// Thins [[t, dB]] keys: values to 0.1 dB, no key in the middle of a hold, back-to-back slopes
// the same way (down then down, up then up) merged into one straight line.
function thin(keys) {
  var out = keys.map(function (k) { return [k[0], r1(k[1])]; }), changed = true;
  function dir(p, q) { var d = q[1] - p[1]; return Math.abs(d) < SAME ? 0 : (d > 0 ? 1 : -1); }
  while (changed) {
    changed = false;
    for (var i = 1; i + 1 < out.length; i++) {
      var d1 = dir(out[i - 1], out[i]), d2 = dir(out[i], out[i + 1]);
      if (d1 === d2) { out.splice(i, 1); changed = true; i--; }
    }
  }
  return out;
}

function valueAt(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (var i = 1; i < keys.length; i++) if (t <= keys[i][0]) {
    var p = keys[i - 1], q = keys[i];
    return q[0] === p[0] ? q[1] : p[1] + (q[1] - p[1]) * (t - p[0]) / (q[0] - p[0]);
  }
  return keys[keys.length - 1][1];
}

function plan(opts) {
  var o = { up: UP, gap: GAP_FILL, bump: GAP_BUMP, down: DOWN_RAMP, upRamp: UP_RAMP, delay: UP_DELAY, into: INTO, frame: 0.04 };
  for (var k in opts) if (opts.hasOwnProperty(k) && opts[k] !== undefined && k !== "regions" && k !== "music") o[k] = opts[k];
  var music = opts.music || [], end = 0;
  music.forEach(function (m) { if (m.end > end) end = m.end; });
  (opts.regions || []).forEach(function (r) { if (r.b > end) end = r.b; });
  var bumps = o.bump > 0 ? [] : null;
  var st = fillGaps(steps(opts.regions || [], o.up), o.gap, bumps, o.delay + o.upRamp + o.down);
  o.bumps = bumps || [];
  var env = envelope(st, end + o.upRamp + o.delay + 1, o);
  var keys = thin(corners(env, TOL));
  var clips = music.map(function (m) {
    var g = typeof m.gainDb === "number" ? m.gainDb : 0, last = Math.max(m.start, m.end - o.frame);
    var inner = keys.filter(function (p) { return p[0] > m.start + 1e-3 && p[0] < last - 1e-3; });
    var v0 = r1(valueAt(keys, m.start)), v1 = r1(valueAt(keys, last)), pts = inner.slice();
    // Edge keys only where the clip starts or ends mid-ramp (Premiere holds the first and
    // last key's value out to the clip's edges).
    if (!inner.length || Math.abs(inner[0][1] - v0) >= SAME) pts.unshift([r3(m.start), v0]);
    if (!inner.length || Math.abs(inner[inner.length - 1][1] - v1) >= SAME) pts.push([r3(last), v1]);
    var clamped = 0;
    var vk = pts.map(function (p) {
      var v = p[1] - g;
      if (v > VOL_MAX) { v = VOL_MAX; clamped++; }
      if (v < VOL_MIN) v = VOL_MIN;
      return { t: p[0], db: r1(v), total: p[1] };
    });
    // Clamping can flatten a stretch: drop keys in the middle of a hold again.
    vk = vk.filter(function (p, i) { return i === 0 || i === vk.length - 1 || !(Math.abs(vk[i - 1].db - p.db) < SAME && Math.abs(vk[i + 1].db - p.db) < SAME); });
    var lo = Infinity, hi = -Infinity;
    vk.forEach(function (p) { if (p.db < lo) lo = p.db; if (p.db > hi) hi = p.db; });
    var flat = hi - lo < 0.01;
    return { key: m.key, start: m.start, end: m.end, gainDb: g, gainKnown: typeof m.gainDb === "number",
      static: flat ? vk[0].db : null, keys: flat ? [] : vk, ducked: !flat || vk[0].total < o.up - 0.01, clamped: clamped };
  });
  var settings = {}; for (var s in o) if (o.hasOwnProperty(s) && s !== "bumps") settings[s] = o[s];
  return { stretches: st, bumps: o.bumps.map(function (g) { return { a: r3(g.a), b: r3(g.b) }; }), curve: keys, clips: clips, settings: settings };
}

// In to Out only (Lee, 12 Dec 2026). The range [a, b] in sequence seconds; clips are kept or
// left out by overlap(), and a clip that crosses an edge gets edgeKeys() instead of its plan.
var BLEND = 0.5; // s inside the range to go from the clip's old level to the new curve
function overlaps(c, range) { return !range || (c.end > range.a + 1e-3 && c.start < range.b - 1e-3); }
function crosses(c, range, frame) { return !!range && (c.start < range.a - 1e-3 || c.end - (frame || 0) > range.b + 1e-3); }
// pc: the clip's plan (static or keys [{t, db}], Volume dB in sequence time); old: its Volume
// now as [[t, dB]] (one pair when not keyframed). -> {range: [lo, hi], keys: [{t, db}]}: a key
// on each range edge inside the clip holding the old value (so nothing outside changes), the
// new curve between them, and a BLEND s straight line where the two differ. No key in a hold.
function edgeKeys(pc, old, range, frame) {
  frame = frame || 0.04;
  var last = pc.end - frame, lo = Math.max(range.a, pc.start), hi = Math.min(range.b, last);
  var newK = pc.static !== null && pc.static !== undefined ? [[pc.start, pc.static]] : pc.keys.map(function (k) { return [k.t, k.db]; });
  var oldK = old && old.length ? old : [[pc.start, 0]];
  function nv(t) { return r1(valueAt(newK, t)); }
  function ov(t) { return r1(valueAt(oldK, t)); }
  var atLo = range.a > pc.start + 1e-3, atHi = range.b < last - 1e-3;
  var blend = Math.min(BLEND, (hi - lo) / 4), pts = [], a2 = lo, b2 = hi;
  if (atLo) {
    pts.push({ t: r3(lo), db: ov(lo), edge: true });
    if (Math.abs(nv(lo) - ov(lo)) >= SAME) { a2 = lo + blend; pts.push({ t: r3(a2), db: nv(a2) }); }
  } else pts.push({ t: r3(lo), db: nv(lo) });
  newK.forEach(function (k) { if (k[0] > a2 + 1e-3 && k[0] < (atHi && Math.abs(nv(hi) - ov(hi)) >= SAME ? hi - blend : hi) - 1e-3) pts.push({ t: r3(k[0]), db: r1(k[1]) }); });
  if (atHi) {
    if (Math.abs(nv(hi) - ov(hi)) >= SAME) { b2 = hi - blend; pts.push({ t: r3(b2), db: nv(b2) }); }
    pts.push({ t: r3(hi), db: ov(hi), edge: true });
  } else pts.push({ t: r3(hi), db: nv(hi) });
  // No key in the middle of a hold (edge keys stay: they pin the old level outside).
  var out = pts.filter(function (p, i) {
    return p.edge || i === 0 || i === pts.length - 1 || !(Math.abs(pts[i - 1].db - p.db) < SAME && Math.abs(pts[i + 1].db - p.db) < SAME);
  });
  // The first / last key of a clip that starts / ends inside the range is held out to its edge
  // by Premiere: drop it when it repeats its neighbour.
  if (!atLo && out.length > 1 && Math.abs(out[0].db - out[1].db) < SAME) out.shift();
  if (!atHi && out.length > 1 && Math.abs(out[out.length - 1].db - out[out.length - 2].db) < SAME) out.pop();
  return { range: [r3(lo), r3(hi)], keys: out.map(function (p) { return p.edge ? { t: p.t, db: p.db, hold: true } : { t: p.t, db: p.db }; }) };
}

// "A1-A4", "A1, A2 A3", "1-4" -> {0: true, ..., 3: true}; null when nothing usable.
function trackSet(text) {
  var s = String(text || "").toUpperCase().replace(/\bTO\b/g, "-").replace(/\s*-\s*/g, "-"), out = {}, any = false;
  s.split(/[\s,;]+/).forEach(function (part) {
    var m = /^A?(\d+)(?:-A?(\d+))?$/.exec(part);
    if (!m) return;
    var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
    if (b < a) { var x = a; a = b; b = x; }
    for (var i = a; i <= b && i - a < 200; i++) if (i > 0) { out[i - 1] = true; any = true; }
  });
  return any ? out : null;
}
function isNat(name) { return /NAT/.test(String(name || "")); }

// scan.tracks [{index, name, muted}] -> each track's role: music / dialogue / nat / null.
function roles(tracks, musicText, dialogueText) {
  var mu = trackSet(musicText || "A1-A4") || {}, di = trackSet(dialogueText || "A5-A17") || {};
  return tracks.map(function (t) {
    var r = { index: t.index, label: "A" + (t.index + 1), name: String(t.name || ""), muted: !!t.muted, role: null };
    if (mu[t.index]) r.role = "music";
    else if (di[t.index]) r.role = isNat(r.name) ? "nat" : "dialogue";
    return r;
  });
}

// Regions from the scan: every enabled clip on an unmuted dialogue track (its whole length),
// plus the NAT speech regions detect.py found ({clipKey: [[a, b], ...]}).
function regionsFrom(scan, rl, natRegions, levels) {
  levels = levels || { full: FULL };
  var byIndex = {}, out = [];
  rl.forEach(function (r) { byIndex[r.index] = r; });
  scan.clips.forEach(function (c) {
    var r = byIndex[c.track];
    if (!r || r.muted || c.disabled) return;
    // A dialogue line's dip ends where its last word ends when that is known (levels.ends: the
    // clip's speech heard by detect.py), not at the clip's end with its room-tone tail (Lee,
    // 16 Dec 2026: "the dip back up ... seems to be rising up from the end of the clip").
    if (r.role === "dialogue") {
      var e = levels.ends && levels.ends[c.key], b = typeof e === "number" && e > c.start + 0.2 && e < c.end ? e : c.end;
      out.push({ a: c.start, b: b, level: levels.full, why: r.label + " " + c.name + (b < c.end ? " (to its last word)" : "") });
    }
    else if (r.role === "nat") (natRegions[c.key] || []).forEach(function (g) { out.push({ a: g[0], b: g[1], level: levels.full, why: r.label + " NAT speech " + c.name }); });
  });
  return out;
}

module.exports = { plan: plan, overlaps: overlaps, crosses: crosses, edgeKeys: edgeKeys, BLEND: BLEND, trackSet: trackSet, isNat: isNat, roles: roles, regionsFrom: regionsFrom, steps: steps, fillGaps: fillGaps, envelope: envelope, corners: corners, thin: thin, valueAt: valueAt,
  UP: UP, DIP: DIP, FULL: FULL, GAP_FILL: GAP_FILL, GAP_BUMP: GAP_BUMP, INTO: INTO, DOWN_RAMP: DOWN_RAMP, UP_RAMP: UP_RAMP, UP_DELAY: UP_DELAY };
