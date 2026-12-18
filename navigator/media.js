/* Grade Navigator: clip thumbnails and audio waveforms, like the timeline's (18 Dec 2026).
 * ffmpeg (the Toolkit's bundled one, else Homebrew) reads the clip's proxy when it has one,
 * else its media (R3D without a proxy: no picture or sound, ffmpeg cannot read R3D).
 * - thumb(file, seconds) -> Promise of a small JPEG path (cached, 72 px high).
 * - wave(file) -> Promise of { rate, peaks: Uint8Array } (peak level 0-255, RATE per second,
 *   cached per file + size + date). One ffmpeg at a time; newest request first. */
var fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto"), childProcess = require("child_process");

var RATE = 50; // peaks per second
var CACHE = path.join(os.homedir(), ".peny-toolkit", "nav-cache");
function BUNDLED(name) { return path.join(os.homedir(), "Library", "Application Support", "PenyToolkit", "bin", name); }
var FFMPEG_LIST = [process.env.PENY_FFMPEG || "", BUNDLED("ffmpeg"), "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"];
function firstExisting(list) { for (var i = 0; i < list.length; i++) if (list[i] && fs.existsSync(list[i])) return list[i]; return null; }
var ffmpeg = firstExisting(FFMPEG_LIST);

function key(parts) { return crypto.createHash("md5").update(parts.join("|")).digest("hex"); }
function statKey(file) { var st = fs.statSync(file); return st.size + ":" + Math.round(st.mtimeMs); }
function readable(file) { return file && !/\.r3d$/i.test(file) && fs.existsSync(file); }

var queue = [], running = 0, pending = {};
function run(id, fn) {
  if (pending[id]) return pending[id];
  pending[id] = new Promise(function (resolve, reject) { queue.unshift({ fn: fn, resolve: resolve, reject: reject }); next(); });
  pending[id].then(function () { delete pending[id]; }, function () { delete pending[id]; });
  return pending[id];
}
function next() {
  if (running || !queue.length) return;
  var job = queue.shift(); running++;
  Promise.resolve().then(job.fn).then(function (v) { running--; job.resolve(v); next(); }, function (e) { running--; job.reject(e); next(); });
}
function exec(args, opts) {
  return new Promise(function (resolve, reject) {
    childProcess.execFile(ffmpeg, args, Object.assign({ encoding: "buffer", maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60 * 1000 }, opts || {}), function (err, out) {
      if (err) return reject(err); resolve(out);
    });
  });
}

function thumb(file, t) {
  if (!ffmpeg) return Promise.reject(new Error("ffmpeg not found"));
  if (!readable(file)) return Promise.reject(new Error("unreadable"));
  t = Math.max(0, Math.round((t || 0) * 10) / 10);
  var out;
  try { out = path.join(CACHE, "thumbs", key([file, statKey(file), t]) + ".jpg"); } catch (e) { return Promise.reject(e); }
  if (fs.existsSync(out)) return Promise.resolve(out);
  return run(out, function () {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    var tmp = out + ".tmp.jpg";
    return exec(["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=-2:72", "-q:v", "5", "-y", tmp], { timeout: 60000 })
      .then(function () { fs.renameSync(tmp, out); return out; });
  });
}

function wave(file) {
  if (!ffmpeg) return Promise.reject(new Error("ffmpeg not found"));
  if (!readable(file)) return Promise.reject(new Error("unreadable"));
  var out;
  try { out = path.join(CACHE, "waves", key([file, statKey(file), RATE]) + ".bin"); } catch (e) { return Promise.reject(e); }
  if (fs.existsSync(out)) return Promise.resolve({ rate: RATE, peaks: new Uint8Array(fs.readFileSync(out)) });
  return run(out, function () {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    var sr = 8000, per = sr / RATE;
    return exec(["-hide_banner", "-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(sr), "-f", "s16le", "-"]).then(function (buf) {
      var n = Math.floor(buf.length / 2), m = Math.ceil(n / per), peaks = new Uint8Array(m);
      for (var i = 0; i < m; i++) {
        var a = i * per, b = Math.min(n, a + per), mx = 0;
        for (var j = a; j < b; j++) { var v = Math.abs(buf.readInt16LE(j * 2)); if (v > mx) mx = v; }
        // dB-ish scale like the timeline's waveforms: -48 dB -> 0, 0 dB -> 255
        var db = mx > 0 ? 20 * Math.log10(mx / 32768) : -96;
        peaks[i] = Math.max(0, Math.min(255, Math.round((db + 48) / 48 * 255)));
      }
      fs.writeFileSync(out + ".tmp", Buffer.from(peaks)); fs.renameSync(out + ".tmp", out);
      return { rate: RATE, peaks: peaks };
    });
  });
}

module.exports = { thumb: thumb, wave: wave, RATE: RATE, hasFfmpeg: function () { return !!ffmpeg; } };
