/* Peny Toolkit: how long every task takes, on every Mac, and what to expect next time
 * (Lee, 12 Dec 2026: "logging all the times it takes to do the tasks ... gets better over
 * time as it logs each task and each environment its done it in on what machine").
 *
 * Log. Every run is one JSON line: app + button, ok, total seconds, its steps and their
 * seconds, the job size (clips, files...), the Mac (name, chip, cores, RAM, Premiere and
 * Toolkit version) and where the media was (office server, other drive, this Mac) and how
 * many clips had proxies. Lines go to ~/.peny-toolkit/timings.jsonl first, then are copied
 * to the office server (SHARE_DIR/<mac>.jsonl, one file per Mac so two Macs never write
 * the same file). Lines made while the server is not mounted are copied the next time it is.
 * Every other Mac's file is read back, so each Mac learns from every run on every Mac.
 * All server access is async: a dropped network volume must never freeze the panel.
 *
 * Learner. Each step (and each whole run) is expected to take a + b x size seconds:
 *  - this Mac's own runs of that step (newest count most: weight halves every 8 runs,
 *    same media place preferred), fitted by weighted least squares once it has seen two
 *    sizes; with one size only, its runs scale the all-Mac line instead;
 *  - a Mac that never ran it borrows the all-Mac line, times this Mac's speed (how its runs
 *    of everything compare with the other Macs: 1.3 = 30% slower). A Mac with no runs at
 *    all borrows the speed of a Mac with the same chip, else 1.
 *  - the all-Mac line is every Mac's runs brought to the same speed, then fitted the same way.
 *  - only one size ever seen anywhere: half the time is taken as fixed and half as per item
 *    (an assumption until a second size is seen; the fit replaces it then).
 * A simple statistical fit, not a neural network: right for a few hundred runs. */

var fs = require("fs");
var path = require("path");
var os = require("os");

var SHARE_DIR = "/Volumes/ampdata/Peny/Claude/PenyToolkit/timings";
var KEEP = 5000;          // lines kept in memory per Mac
var HALF_LIFE = 8;        // runs: an older run counts half as much 8 runs later
var REFRESH_MS = 10 * 60 * 1000;

function slug(s) { return String(s || "mac").replace(/\.local$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "mac"; }

function machineInfo(extra) {
  var cpus = os.cpus() || [];
  var m = { id: slug(os.hostname()), name: os.hostname().replace(/\.local$/i, ""), chip: cpus.length ? String(cpus[0].model).trim() : "",
    cores: cpus.length, ramGB: Math.round(os.totalmem() / 1073741824) };
  for (var k in (extra || {})) if (extra.hasOwnProperty(k) && extra[k] !== undefined) m[k] = extra[k];
  return m;
}

// Where a clip's file lives: "server" (the office server), "drive" (any other mounted volume), "local".
function mediaPlace(p) {
  p = String(p || "");
  if (/^\/Volumes\/ampdata(\/|$)/.test(p)) return "server";
  if (/^\/Volumes\//.test(p)) return "drive";
  return p ? "local" : "";
}

// ---- Fitting ----
function wls(pts) {
  var sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, lo = Infinity, hi = -Infinity;
  pts.forEach(function (p) { sw += p.w; sx += p.w * p.x; sy += p.w * p.y; sxx += p.w * p.x * p.x; sxy += p.w * p.x * p.y; lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); });
  if (!sw) return null;
  var mx = sx / sw, my = sy / sw, vx = sxx / sw - mx * mx;
  // Two sizes at least 30% apart (and two points) before a slope is trusted.
  if (pts.length < 2 || hi < lo * 1.3 || vx <= 1e-9) return { a: my / 2, b: my / 2 / Math.max(mx, 1), n: pts.length, guess: true };
  var b = (sxy / sw - mx * my) / vx, a = my - b * mx;
  if (b < 0) { b = 0; a = my; }
  if (a < 0) { a = 0; b = (sxy / sw) / (sxx / sw); }
  return { a: a, b: b, n: pts.length };
}
function wmedian(vals) { // [{v, w}]
  if (!vals.length) return null;
  vals = vals.slice().sort(function (p, q) { return p.v - q.v; });
  var tot = vals.reduce(function (s, p) { return s + p.w; }, 0), acc = 0;
  for (var i = 0; i < vals.length; i++) { acc += vals[i].w; if (acc >= tot / 2) return vals[i].v; }
  return vals[vals.length - 1].v;
}
function at(f, x) { return f ? f.a + f.b * Math.max(x || 1, 1) : null; }

// records -> points per key ("skill|action|step"; step "" = whole run), newest first.
function pointsOf(records) {
  var keys = {};
  records.slice().sort(function (p, q) { return q.t - p.t; }).forEach(function (r) {
    if (!r.ok || !(r.ms > 0)) return;
    var base = r.skill + "|" + (r.action || "") + "|", x = Math.max(r.size || 1, 1);
    function add(k, y) { if (y > 0) (keys[k] = keys[k] || []).push({ x: x, y: y, m: r.m, t: r.t, place: (r.env || {}).place || "" }); }
    add(base, r.ms / 1000);
    (r.steps || []).forEach(function (s) { add(base + s.id, s.s); });
  });
  return keys;
}

function Learner(records) {
  this.records = records;
  this.keys = pointsOf(records);
  this._build();
}
Learner.prototype._build = function () {
  var keys = this.keys, speed = {}, global = {};
  function weigh(list) { var n = {}; return list.map(function (p) { var i = n[p.m] = (n[p.m] || 0) + 1; return { x: p.x, y: p.y / (speed[p.m] || 1), m: p.m, w: Math.pow(0.5, (i - 1) / HALF_LIFE) }; }); }
  // A few rounds of: a line per step from every Mac's runs brought to the same speed, then
  // each Mac's speed against those lines.
  function fitAll() { global = {}; Object.keys(keys).forEach(function (k) { global[k] = wls(weigh(keys[k])); }); }
  for (var pass = 0; pass < 3; pass++) {
    fitAll();
    var ratios = {};
    Object.keys(keys).forEach(function (k) {
      var macs = {}; keys[k].forEach(function (p) { macs[p.m] = 1; });
      if (Object.keys(macs).length < 2) return; // only steps two Macs both ran say anything about speed
      var f = global[k], n = {};
      keys[k].forEach(function (p) {
        var e = at(f, p.x); if (!(e > 0)) return;
        var i = n[p.m] = (n[p.m] || 0) + 1;
        (ratios[p.m] = ratios[p.m] || []).push({ v: p.y / e, w: Math.pow(0.5, (i - 1) / HALF_LIFE) });
      });
    });
    var next = {}, all = [];
    Object.keys(ratios).forEach(function (m) { next[m] = wmedian(ratios[m]); all.push(next[m]); });
    // Keep the average speed at 1 so "1.3" reads as 30% slower than the typical Mac.
    var mid = all.length ? wmedian(all.map(function (v) { return { v: v, w: 1 }; })) : 1;
    Object.keys(next).forEach(function (m) { next[m] = next[m] / mid; });
    speed = next;
  }
  fitAll();
  this.speed = speed;
  this.global = global;
  var chips = {};
  this.records.forEach(function (r) { if (r.mi && r.mi.chip) chips[r.m] = r.mi.chip; });
  this.chips = chips;
};
// Speed of a Mac against the others (1 = typical, 1.3 = 30% slower). chip: for a Mac with no runs.
Learner.prototype.speedOf = function (m, chip) {
  if (this.speed[m]) return this.speed[m];
  var self = this, same = Object.keys(this.speed).filter(function (o) { return chip && self.chips[o] === chip; });
  if (same.length) return same.reduce(function (s, o) { return s + self.speed[o]; }, 0) / same.length;
  return 1;
};
// Expected seconds of a step (step "" = whole run) of size x on Mac m, or null if never seen.
// opts: { chip, place, prior: {a, b} (the skill's own starting numbers) }.
Learner.prototype.estimate = function (skill, action, step, x, m, opts) {
  opts = opts || {};
  var k = skill + "|" + (action || "") + "|" + (step || ""), pts = this.keys[k] || [], sp = this.speedOf(m, opts.chip);
  x = Math.max(x || 1, 1);
  var own = pts.filter(function (p) { return p.m === m; });
  var samePlace = opts.place ? own.filter(function (p) { return p.place === opts.place; }) : [];
  if (samePlace.length >= 2) own = samePlace;
  var g = this.global[k] || (opts.prior ? { a: opts.prior.a || 0, b: opts.prior.b || 0, guess: true } : null);
  var w = own.map(function (p, i) { return { x: p.x, y: p.y, w: Math.pow(0.5, i / HALF_LIFE) }; });
  var f = own.length ? wls(w) : null;
  if (f && !f.guess) return { seconds: at(f, x), how: "this Mac", runs: own.length, a: f.a, b: f.b };
  if (own.length && g) {
    // One size on this Mac: its runs say how far off the all-Mac line it is.
    var s = wmedian(w.map(function (p) { return { v: p.y / Math.max(at(g, p.x) * sp, 0.01), w: p.w }; }));
    return { seconds: at(g, x) * sp * s, how: "this Mac, scaled", runs: own.length, a: g.a * sp * s, b: g.b * sp * s };
  }
  if (g) return { seconds: at(g, x) * sp, how: pts.length ? "other Macs" : "starting numbers", runs: 0, speed: sp, a: g.a * sp, b: g.b * sp };
  return null;
};
// Steps the last good run of this app + button went through, in order (any Mac).
Learner.prototype.stepsOf = function (skill, action) {
  var best = null;
  this.records.forEach(function (r) { if (r.ok && r.skill === skill && (r.action || "") === (action || "") && r.steps && r.steps.length && (!best || r.t > best.t)) best = r; });
  return best ? best.steps.map(function (s) { return { id: s.id, label: s.label || s.id }; }) : [];
};
// One row per app + button + Mac for the Timings view.
Learner.prototype.table = function (me) {
  var self = this, rows = {};
  this.records.forEach(function (r) {
    var k = r.skill + "|" + (r.action || "") + "|" + r.m;
    var row = rows[k] = rows[k] || { skill: r.skill, app: r.app || r.skill, action: r.action || "", m: r.m, name: (r.mi && r.mi.name) || r.m, chip: (r.mi && r.mi.chip) || "",
      runs: 0, failed: 0, slow: 0, last: null, secs: [], me: r.m === me };
    if (!r.ok) row.failed++; else { row.runs++; row.secs.push({ t: r.t, s: r.ms / 1000, x: r.size || 1 }); }
    if (r.slow) row.slow++;
    if (!row.last || r.t > row.last.t) row.last = r;
  });
  return Object.keys(rows).map(function (k) {
    var row = rows[k], f = self.estimate(row.skill, row.action, "", 1, row.m);
    var recent = row.secs.sort(function (p, q) { return q.t - p.t; }).slice(0, 5).map(function (p) { return p.s; }).sort(function (p, q) { return p - q; });
    row.typical = recent.length ? recent[Math.floor(recent.length / 2)] : null;
    row.perItem = f && f.how === "this Mac" ? f.b : null;
    row.fixed = f && f.how === "this Mac" ? f.a : null;
    row.speed = self.speed[row.m] || null;
    delete row.secs;
    return row;
  }).sort(function (p, q) { return (p.app + p.action).localeCompare(q.app + q.action) || (q.me - p.me) || p.name.localeCompare(q.name); });
};
// A finished run is slow when it took over 1.5x what was expected and at least 20 s more.
function slowness(actual, expected) {
  if (!(expected > 0) || !(actual > 0)) return null;
  return actual > expected * 1.5 && actual - expected >= 20 ? actual / expected : null;
}

// ---- Store: local file + office server ----
function Store(opts) {
  opts = opts || {};
  this.home = opts.home || os.homedir();
  this.dir = path.join(this.home, ".peny-toolkit");
  this.localFile = path.join(this.dir, "timings.jsonl");
  this.syncFile = path.join(this.dir, "timings-synced.json");
  this.shareDir = opts.shareDir === undefined ? SHARE_DIR : opts.shareDir;
  this.machine = opts.machine || machineInfo();
  this.log = opts.log || function () {};
  this.mine = [];
  this.others = {};     // mac id -> records from the office server
  this.shareOk = null;  // true / false once tried
  this.learner = new Learner([]);
  this._syncing = false; this._loading = false;
  this.mine = readLines(this.localFile);
  this._rebuild();
}
function readLines(file) {
  var out = [];
  try {
    fs.readFileSync(file, "utf-8").split("\n").forEach(function (l) { if (l) try { out.push(JSON.parse(l)); } catch (e) {} });
  } catch (e) {}
  return out.slice(-KEEP);
}
Store.prototype._rebuild = function () {
  var all = this.mine.slice(), me = this.machine.id, o = this.others;
  Object.keys(o).forEach(function (m) { if (m !== me) all = all.concat(o[m]); });
  this.learner = new Learner(all);
};
// Writes one run (local file at once, office server in the background).
Store.prototype.record = function (r) {
  r.id = r.id || (this.machine.id + "-" + r.t + "-" + Math.random().toString(36).slice(2, 6));
  r.m = this.machine.id;
  r.mi = this.machine;
  try { fs.mkdirSync(this.dir, { recursive: true }); fs.appendFileSync(this.localFile, JSON.stringify(r) + "\n"); }
  catch (e) { this.log("Timings: could not save the run on this Mac: " + e.message, "err"); }
  this.mine.push(r);
  if (this.mine.length > KEEP) this.mine.shift();
  this._rebuild();
  this.sync();
  return r;
};
// Copies this Mac's lines the server does not have yet. cb(ok)
Store.prototype.sync = function (cb) {
  cb = cb || function () {};
  var self = this;
  if (!this.shareDir || this._syncing) return cb(false);
  this._syncing = true;
  function done(ok, why) {
    self._syncing = false;
    if (self.shareOk !== ok) self.log(ok ? "Timings: shared on the office server" : "Timings: office server not reachable (" + why + "), runs kept on this Mac until it is");
    self.shareOk = ok; cb(ok);
  }
  fs.access(path.dirname(this.shareDir), function (err) {
    if (err) return done(false, "not mounted");
    fs.mkdir(self.shareDir, { recursive: true }, function (err) {
      if (err && err.code !== "EEXIST") return done(false, err.code);
      var sent = 0;
      try { sent = JSON.parse(fs.readFileSync(self.syncFile, "utf-8")).bytes || 0; } catch (e) {}
      fs.readFile(self.localFile, function (err, buf) {
        if (err) return done(err.code === "ENOENT", "nothing yet");
        if (buf.length < sent) sent = 0; // local file was replaced: send it again (ids stop doubles)
        if (buf.length === sent) return done(true);
        fs.appendFile(path.join(self.shareDir, self.machine.id + ".jsonl"), buf.slice(sent), function (err) {
          if (err) return done(false, err.code);
          try { fs.writeFileSync(self.syncFile, JSON.stringify({ bytes: buf.length, at: new Date().toISOString() })); } catch (e) {}
          done(true);
        });
      });
    });
  });
};
// Reads every other Mac's file from the office server. cb(macsRead)
Store.prototype.load = function (cb) {
  cb = cb || function () {};
  var self = this;
  if (!this.shareDir || this._loading) return cb(0);
  this._loading = true;
  fs.readdir(this.shareDir, function (err, names) {
    if (err) { self._loading = false; return cb(0); }
    var files = names.filter(function (n) { return /\.jsonl$/.test(n) && n !== self.machine.id + ".jsonl"; }), left = files.length, got = {};
    if (!left) { self._loading = false; return cb(0); }
    files.forEach(function (n) {
      fs.readFile(path.join(self.shareDir, n), "utf-8", function (err, text) {
        if (!err) {
          var list = [], seen = {};
          text.split("\n").forEach(function (l) { if (l) try { var r = JSON.parse(l); if (!seen[r.id]) { seen[r.id] = 1; list.push(r); } } catch (e) {} });
          got[n.replace(/\.jsonl$/, "")] = list.slice(-KEEP);
        }
        if (--left) return;
        self.others = got;
        self._loading = false;
        self._rebuild();
        cb(Object.keys(got).length);
      });
    });
  });
};
// Panel start: copy what is owed, read the other Macs, again every 10 minutes.
Store.prototype.start = function () {
  var self = this;
  function tick() { self.sync(function () { self.load(); }); }
  tick();
  this.timer = setInterval(tick, REFRESH_MS);
  return this;
};
Store.prototype.stop = function () { if (this.timer) clearInterval(this.timer); this.timer = null; };
Store.prototype.estimate = function (skill, action, step, x, opts) {
  opts = opts || {};
  opts.chip = this.machine.chip;
  return this.learner.estimate(skill, action, step, x, this.machine.id, opts);
};
Store.prototype.macs = function () {
  var me = this.machine.id, n = {};
  n[me] = 1;
  Object.keys(this.others).forEach(function (m) { n[m] = 1; });
  return Object.keys(n).length;
};

// ---- Steps from status lines ----
// Apps without their own step bar still say what they are doing ("Reading the sound of
// "Tod"…", "Transcribing 20:00 of audio: 3 of 9 pieces"). The same words with names and
// numbers taken out are the same step, so every button gets steps with no change to the app.
function stepKey(text) {
  var t = String(text || "");
  t = t.replace(/"[^"]*"|“[^”]*”|'[^']*'/g, " ").replace(/\([^)]*\)/g, " ");
  var c = t.indexOf(": ");
  if (c > 0 && /\//.test(t.slice(c))) t = t.slice(0, c); // "Scanning: Day 1 / A001" -> "Scanning"
  t = t.toLowerCase().replace(/[0-9]+([.:,][0-9]+)*/g, "#").replace(/[^a-z# ]+/g, " ").replace(/\s+/g, " ").trim();
  return t.split(" ").slice(0, 5).join(" ");
}
// "3 of 9" / "(3/9)" in a status line: how far through its step the app is (0-1), or null.
function stepFraction(text) {
  var m = /(\d+)\s*(?:of|\/)\s*(\d+)/.exec(String(text || ""));
  if (!m) return null;
  var a = +m[1], b = +m[2];
  return b > 0 && a <= b ? a / b : null;
}

module.exports = { Store: Store, Learner: Learner, machineInfo: machineInfo, mediaPlace: mediaPlace, slowness: slowness,
  stepKey: stepKey, stepFraction: stepFraction, wls: wls, SHARE_DIR: SHARE_DIR };
