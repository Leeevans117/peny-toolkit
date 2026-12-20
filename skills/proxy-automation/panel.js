/* Proxy automation, panel side (Node). Ported from the Proxy Automation panel
 * (com.peny.proxyautomation main.js + hostscript.jsx). Renders run here through
 * core/jobs.js instead of ExtendScript's system.callSystem, which is undefined in
 * Premiere 26 (the original panel's main blocker).
 *
 * Kept from the original: proxy naming (<item name>_Proxy.mov in a folder tree that
 * mirrors the bins), the ffmpeg and REDline commands, the moov-atom completeness check,
 * the proxy lookup (same folder, up to 4 levels up, then a whole-tree index matched by
 * folder similarity), max 4 renders at once, stall/timeout kills, Pause/Resume/Cancel.
 *
 * Changed on purpose:
 *  - never deletes or overwrites a proxy: ffmpeg runs with -n, an existing incomplete
 *    file is reported, not removed (the original deleted it and re-rendered).
 *  - works on a chosen bin (or the bins selected in the Project panel); "ALL" = whole project.
 *  - MP4/R3D (or any) clips that would write the same proxy file: the R3D wins, the
 *    others are reported (Lee's rule for the known collision bug).
 *  - the same media in two bins renders once; attach finds the shared proxy.
 *  - every attach/detach is read back in Premiere.
 *  - a proxy's audio must be its source's audio (same streams, channels, sample rate):
 *    checked after every render (core/jobs.js) and before every attach; a proxy that
 *    differs, or cannot be checked, is reported and never attached (14 Nov 2026).
 */
var fs = require("fs");
var path = require("path");
// Tools put in place by the one-click installer (no Homebrew needed). Used first when
// present: they are the versions the toolkit was tested with, and their python3 has numpy
// (a Homebrew python3 without numpy would break Sync, Sound Pass and Colour).
function BUNDLED(name) { return path.join(process.env.HOME || "", "Library", "Application Support", "PenyToolkit", "bin", name); }

var PROXY_INFIX = "_Proxy";
var LOOKUP_LEVELS_UP = 4;
var ATTACH_PIECE = 10; // proxies per Premiere call (842 in one call froze Premiere for over a minute)
var SCALE_W = 1280, SCALE_H = 720;
var FFMPEG = [BUNDLED("ffmpeg"), "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
var REDLINE = ["/Applications/REDCINE-X Professional/REDCINE-X PRO.app/Contents/MacOS/REDline"];

function firstExisting(list) { for (var i = 0; i < list.length; i++) if (fs.existsSync(list[i])) return list[i]; return null; }
function q(s) { return '"' + String(s).replace(/(["\\$`])/g, "\\$1") + '"'; }
function extOf(p) { var d = p.lastIndexOf("."); return d === -1 ? "" : p.substring(d + 1).toLowerCase(); }
// Only real movie files are proxies: Premiere writes sidecars next to them
// ("X_Proxy.mov.pek", "X_Proxy.xmp") that the name match alone would take for a proxy.
function isProxyFile(name) { var e = extOf(name); return e === "mov" || e === "mp4"; }
function stripExt(n) { var d = n.lastIndexOf("."); return d > -1 ? n.substring(0, d) : n; }
// Source bytes, the ETA's work measure. A RED clip is _001.R3D, _002.R3D... in one folder.
function sourceBytes(p) {
  try {
    var m = /^(.*)_\d{3}\.r3d$/i.exec(path.basename(p));
    if (!m) return fs.statSync(p).size;
    var dir = path.dirname(p), pre = m[1].toLowerCase() + "_", total = 0;
    fs.readdirSync(dir).forEach(function (n) {
      var l = n.toLowerCase();
      if (l.indexOf(pre) === 0 && /_\d{3}\.r3d$/.test(l)) { try { total += fs.statSync(path.join(dir, n)).size; } catch (e) {} }
    });
    return total || fs.statSync(p).size;
  } catch (e) { return 0; }
}
// Camera model from the first 256 KB of the file ("KOMODO-X 6K S35", "NIKON ZR",
// "Canon EOS R5m2"): the ETA times each camera separately, as their render speed per byte
// differs a lot (Komodo 10 s/GB, Nikon ZR R3D 5 s/GB, 12 Oct 2026). "" if none found.
var CAMERA_RE = /(KOMODO[-\w]*(?: \w+)*?(?= S35|\b)|V-RAPTOR[-\w ]*?(?=\x00|$)|RAPTOR|MONSTRO|HELIUM|GEMINI|DRAGON[-\w]*|NIKON Z\w+|Canon EOS [\w-]+|ILME-\w+|ILCE-\w+|DC-\w+|BMPCC\w*|URSA[\w ]*)/;
function cameraOf(p) {
  try {
    var fd = fs.openSync(p, "r"), buf = Buffer.alloc(262144), n;
    try { n = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    var m = CAMERA_RE.exec(buf.toString("latin1", 0, n));
    return m ? m[1].trim() : "";
  } catch (e) { return ""; }
}
function commonPrefix(a, b) { var i = 0, n = Math.min(a.length, b.length); while (i < n && a.charAt(i) === b.charAt(i)) i++; return i; }

module.exports = function (api) {
  var jobs = api.jobs;
  var pool = null;
  var warming = null;   // set while the files are read ahead of a plan or attach (warm)

  // RED proxies use --useMeta: REDline develops each clip with its own recorded colour
  // space, gamma, white balance/tint and ISO, as Premiere does for the R3D. Log clips
  // (Komodo, V-Raptor: Log3G10/RWG) come out log; clips recorded with a display gamma
  // (the DSMC2 Gemini clips: BT.1886) come out graded, as Premiere shows them.
  // Without --useMeta REDline uses its defaults (IPP2 Rec.709 look, 5600K, ISO 320): the
  // "LUT" and the warm cast Lee saw (2 Oct 2026). --primaryDev (always log) was used
  // from 2 Oct; it matched the log cameras but made Gemini proxies flat (19 Oct 2026).
  // --metaIgnoreFrameGuide keeps in-camera frame guides from cropping.
  // REDline renders to a ".redline-part.mov" first (no "_Proxy." in the name, so lookups
  // never take it for a proxy); red-proxy-finish.sh then makes the real proxy: levels
  // pre-expanded against Premiere's legal-range squeeze of RED proxies, and the camera
  // audio (which REDline writes rotated by one channel) put back in the R3D's channel
  // order (Lee, 19 Oct 2026; details in the script).
  function encodeCommand(entry) {
    var ffmpeg = firstExisting(FFMPEG);
    if (extOf(entry.mediaPath) === "r3d") {
      var redline = firstExisting(REDLINE);
      if (!redline || !ffmpeg) return null;
      var dir = path.dirname(entry.outputPath), part = entry.nameNoExt + ".redline-part";
      var partFile = path.join(dir, part + ".mov");
      return "rm -f " + q(partFile) + " && " +
        q(redline) + " --i " + q(entry.mediaPath) + " --o " + q(part) +
        " --outDir " + q(dir) + " --format 201 --res 4 --resizeX " + SCALE_W +
        " --resizeY " + SCALE_H + " --fit 3 --useMeta --metaIgnoreFrameGuide" +
        " && /bin/bash " + q(path.join(__dirname, "red-proxy-finish.sh")) + " " + q(ffmpeg) + " " +
        q(partFile) + " " + q(entry.outputPath);
    }
    if (!ffmpeg) return null;
    // -n: never overwrite (the original used -y).
    // No -hwaccel videotoolbox: the videotoolbox h264 decoder drops the first ~9 frames of
    // Sony FX30 clips (issue 1, Orbea Canonball: C4472.MP4 = 588 frames, proxy = 579,
    // "hardware accelerator failed to decode picture", every such proxy stuttered with a
    // dropped frame in Premiere and mis-matched the source when full-res was re-linked).
    // Tested 9 Nov 2026: software decode + prores_videotoolbox is frame-exact (588 = 588),
    // so the ProRes encoder stays hardware.
    return q(ffmpeg) + " -n -i " + q(entry.mediaPath) +
      ' -map 0:v:0 -map "0:a?" -vf scale=' + SCALE_W + ":" + SCALE_H +
      " -c:v prores_videotoolbox -profile:v 0 -pix_fmt yuv422p10le -c:a pcm_s24le " + q(entry.outputPath);
  }

  // Whole-tree index of existing proxy files under root: lower-case base name -> [{file, dir}].
  function indexProxies(root) {
    var index = {}, stack = [root], infix = PROXY_INFIX.toLowerCase() + ".";
    while (stack.length) {
      var dir = stack.pop(), entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
      entries.forEach(function (d) {
        if (d.name.charAt(0) === ".") return;
        var full = path.join(dir, d.name);
        if (d.isDirectory()) { stack.push(full); return; }
        var pos = d.name.toLowerCase().indexOf(infix);
        if (pos === -1 || !isProxyFile(d.name)) return;
        var base = d.name.substring(0, pos).toLowerCase();
        (index[base] = index[base] || []).push({ file: full, dir: dir });
      });
    }
    return index;
  }

  // One ffprobe call per file, kept between runs (core/jobs.js probeMedia): the length,
  // the frame count and the audio layout all come from it.
  function ffprobePath() { var ff = firstExisting(FFMPEG); return ff ? path.join(path.dirname(ff), "ffprobe") : null; }
  function probe(file) { return extOf(file) === "r3d" ? { ok: false } : jobs.probeMedia(ffprobePath(), file); }
  // Seconds of video in a file, or null when it cannot be read (offline, R3D).
  function mediaSeconds(file) { var r = probe(file); return r.ok ? r.duration : null; }
  // Is this proxy's audio the source's audio? core/jobs.js audioCheck:
  // { state: "ok" | "differs" | "unchecked", reason }. Only "ok" may be attached.
  // A proxy whose length could not be compared with the source (lengthState) is "unchecked"
  // here too, so it is reported and left detached like one whose audio could not be read.
  function audioState(proxyFile, mediaPath) {
    var l = lengthState(proxyFile, mediaPath);
    if (l.state === "unchecked") return l;
    return jobs.audioCheck({ ffprobe: ffprobePath(), redline: firstExisting(REDLINE), mediaPath: mediaPath, proxyPath: proxyFile });
  }
  function lengthState(proxyFile, mediaPath) {
    return jobs.lengthCheck({ ffprobe: ffprobePath(), redline: firstExisting(REDLINE), mediaPath: mediaPath, proxyPath: proxyFile });
  }
  // A proxy with a different frame count than its source is broken, even though it looks
  // finished (issue 1: the Orbea Canonball proxies lost 9 frames in render and stuttered
  // in Premiere; the re-rendered "V2" set lost them again). { proxy, source } or null.
  function brokenFrames(proxyFile, mediaPath) {
    if (!mediaPath) return null;
    var l = lengthState(proxyFile, mediaPath);
    return l.state === "differs" ? { proxy: l.proxy, source: l.source } : null;
  }

  // A proxy found away from the clip's own folder only counts if it is as long as the clip:
  // two different files can share a name (Les Gets: A_0044C902...CANON.mp4 in the shoot
  // root, 68.6 s, and another in YouthCamp/Day2/R5, 12.7 s), and the old lookup gave the
  // root clip the other one's proxy, which Premiere then refused (20 Oct 2026). R3D clip
  // names carry the camera's clip ID and cannot be probed here, so they are not checked.
  function sameLength(proxyFile, mediaPath) {
    if (!mediaPath) return true;
    var a = mediaSeconds(mediaPath), b = mediaSeconds(proxyFile);
    if (a === null || b === null) return true;
    return Math.abs(a - b) <= Math.max(0.5, a * 0.01);
  }

  // Before a plan or an attach: read every file the checks will ask about (each clip's
  // media, every proxy file with the clip's name anywhere under the proxy folder, the
  // proxy attached now), several at once, into the probe cache. Without it the checks
  // read them one by one with the panel frozen.
  function warm(items, index, what) {
    var files = [];
    items.forEach(function (it) {
      if (it.offline) return;
      if (it.mediaPath) files.push(it.mediaPath);
      if (it.hasProxy && it.proxyPath) files.push(it.proxyPath);
      (index[stripExt(it.name).toLowerCase()] || []).forEach(function (c) { files.push(c.file); });
    });
    var last = 0, w = warming = { cancelled: false };
    return jobs.warmProbes({ ffprobe: ffprobePath(), redline: firstExisting(REDLINE), files: files,
      cancelled: function () { return w.cancelled; },
      onProgress: function (done, total) {
        if (done === total || Date.now() - last > 500) { last = Date.now(); api.status(what + ": reading files " + done + " of " + total + "…"); }
      } }).then(function () {
        if (warming === w) warming = null;
        // Cancel pressed while reading: nothing has been rendered or attached yet.
        if (w.cancelled) { var e = new Error("Cancelled while reading files. Nothing was rendered or attached."); e.cancelled = true; throw e; }
      });
  }
  function cancelledResult(e) { if (e && e.cancelled) return { ok: false, error: e.message, summary: e.message }; throw e; }

  // Same lookup order as the original findExistingProxyFile + resolveProxyFromGlobalIndex,
  // but never climbing above the proxy root. Matches outside the clip's own folder must
  // pass sameLength().
  function resolveProxy(root, binPath, nameNoExt, index, mediaPath) {
    var prefix = (nameNoExt + PROXY_INFIX + ".").toLowerCase();
    var dir = path.join(root, binPath);
    for (var level = 0; level <= LOOKUP_LEVELS_UP; level++) {
      var names = [];
      try { names = fs.readdirSync(dir); } catch (e) {}
      for (var i = 0; i < names.length; i++) {
        if (names[i].toLowerCase().indexOf(prefix) !== 0 || !isProxyFile(names[i])) continue;
        var hit = path.join(dir, names[i]);
        if (level === 0 || sameLength(hit, mediaPath)) return hit;
      }
      if (path.resolve(dir) === path.resolve(root)) break;
      dir = path.dirname(dir);
    }
    var c = index[nameNoExt.toLowerCase()];
    if (!c || !c.length) return null;
    var want = path.join(root, binPath);
    var ranked = c.slice().sort(function (x, y) { return commonPrefix(y.dir, want) - commonPrefix(x.dir, want); });
    for (var k = 0; k < ranked.length; k++) if (sameLength(ranked[k].file, mediaPath)) return ranked[k].file;
    return null;
  }

  function checkRoot(params) {
    // No trim(): real folder names can end in a space ("Joe La Thuile FMD ").
    var root = params.dest ? String(params.dest).replace(/(.)\/+$/, "$1") : "";
    if (!root) return { error: "Choose the proxy folder first." };
    try { if (!fs.statSync(root).isDirectory()) return { error: "Not a folder: " + root }; }
    catch (e) { return { error: "Proxy folder does not exist: " + root }; }
    return { root: root };
  }

  function listScope(params) {
    var q = { action: "list", bin: params.bin || "", binNodeId: params.binNodeId || "" };
    if (params.mediaPaths) { q.mediaPaths = params.mediaPaths; q.bootPrefixes = params.bootPrefixes || []; }
    return api.evalSkill(q);
  }

  // Works out what to render without touching anything.
  function plan(items, root, index) {
    // audioDiffers / unchecked: also in skipped (with the reason), listed apart for the counts.
    var p = { render: [], done: [], skipped: [], shared: [], audioDiffers: [], unchecked: [] };
    function audioBad(rec, file, what) {
      var a = audioState(file, rec.mediaPath);
      if (a.state === "ok") return false;
      rec.reason = (a.state === "differs" ? what : "proxy could not be checked") + ": " + file + " - " + a.reason + (a.state === "differs" ? " - it must not be attached; delete it by hand to re-render" : "; not attached");
      p.skipped.push(rec);
      (a.state === "differs" ? p.audioDiffers : p.unchecked).push(rec);
      return true;
    }
    var byOutput = {}, byMedia = {};
    items.forEach(function (it) {
      var rec = { nodeId: it.nodeId, name: it.name, mediaPath: it.mediaPath, binPath: it.binPath };
      if (it.offline) { rec.reason = "media offline"; p.skipped.push(rec); return; }
      if (it.hasProxy && it.proxyPath && fs.existsSync(it.proxyPath) && jobs.isCompleteMov(it.proxyPath)) {
        var badAtt = brokenFrames(it.proxyPath, it.mediaPath);
        if (badAtt) { rec.reason = "attached proxy is broken: " + it.proxyPath + " has " + badAtt.proxy +
          " video frames, the source " + badAtt.source + " (frames lost in an earlier render)"; p.skipped.push(rec); }
        else if (audioBad(rec, it.proxyPath, "attached proxy has the wrong audio")) { /* reported */ }
        else { rec.reason = "proxy attached: " + it.proxyPath; p.done.push(rec); }
        return;
      }
      var nameNoExt = stripExt(it.name);
      var found = resolveProxy(root, it.binPath, nameNoExt, index, it.mediaPath);
      if (found) {
        if (!jobs.isCompleteMov(found)) { rec.reason = "incomplete proxy on disk, left alone (delete it by hand to re-render): " + found; p.skipped.push(rec); }
        else {
          var bad = brokenFrames(found, it.mediaPath);
          if (bad) { rec.reason = "broken proxy on disk: " + found + " has " + bad.proxy +
            " video frames, the source " + bad.source + " (frames lost in an earlier render) - delete it by hand to re-render"; p.skipped.push(rec); }
          else if (audioBad(rec, found, "proxy on disk has the wrong audio")) { /* reported */ }
          else { rec.reason = "proxy on disk: " + found; p.done.push(rec); }
        }
        return;
      }
      var mediaKey = it.mediaPath;
      if (byMedia[mediaKey]) { rec.reason = "same media as " + byMedia[mediaKey].binPath + "/" + byMedia[mediaKey].name + "; rendered once, attach shares it"; p.shared.push(rec); return; }
      rec.nameNoExt = nameNoExt;
      rec.outputPath = path.join(root, it.binPath, nameNoExt + PROXY_INFIX + ".mov");
      var outKey = rec.outputPath.toLowerCase();
      var clash = byOutput[outKey];
      if (clash) {
        var newIsR3d = extOf(rec.mediaPath) === "r3d", oldIsR3d = extOf(clash.mediaPath) === "r3d";
        if (newIsR3d && !oldIsR3d) {
          p.render.splice(p.render.indexOf(clash), 1);
          delete byMedia[clash.mediaPath];
          clash.reason = "same proxy name as " + rec.mediaPath + "; the R3D wins";
          p.skipped.push(clash);
        } else {
          rec.reason = "same proxy name as " + clash.mediaPath + (oldIsR3d ? "; the R3D wins" : "; first one wins");
          p.skipped.push(rec);
          return;
        }
      }
      byOutput[outKey] = rec;
      byMedia[mediaKey] = rec;
      p.render.push(rec);
    });
    return p;
  }

  function brief(list, n) {
    return list.slice(0, n || 50).map(function (r) {
      return { name: r.name, bin: r.binPath, outputPath: r.outputPath, reason: r.reason };
    });
  }

  // " (2 audio differs, 1 could not be checked)" or "".
  function audioCounts(p) {
    var a = [];
    if (p.audioDiffers.length) a.push(p.audioDiffers.length + " audio differs from the source");
    if (p.unchecked.length) a.push(p.unchecked.length + " audio could not be checked");
    return a.length ? " (" + a.join(", ") + ")" : "";
  }

  var actions = {};

  actions.render = function (params) {
    if (pool) return Promise.resolve({ ok: false, error: "A render is already running. Pause, resume or cancel it first." });
    var c = checkRoot(params);
    if (c.error) return Promise.resolve({ ok: false, error: c.error });
    return listScope(params).then(function (res) {
      if (!res.ok) return res;
      var index = indexProxies(c.root);
      return warm(res.details.items, index, "Checking proxies").then(function () {
      var p = plan(res.details.items, c.root, index);
      api.log("Plan: " + p.render.length + " to render, " + p.done.length + " already have proxies, " +
        p.shared.length + " share media, " + p.skipped.length + " skipped" + audioCounts(p) + ".");
      p.skipped.forEach(function (r) { api.log("  skipped: " + r.binPath + "/" + r.name + " - " + r.reason, "warn"); });
      if (params.dryRun) {
        var dryBad = p.audioDiffers.length + p.unchecked.length;
        var drySummary = "Dry run: " + p.render.length + " would render" + (dryBad ? "; " + p.skipped.length + " skipped" + audioCounts(p) : "") + ".";
        return { ok: true, summary: drySummary, details: {
          scope: res.details.scope, tally: res.details.tally, render: brief(p.render, 500), done: brief(p.done),
          shared: brief(p.shared), skipped: brief(p.skipped, 500),
          audioDiffers: brief(p.audioDiffers, 500), unchecked: brief(p.unchecked, 500) } };
      }
      if (!p.render.length) {
        api.progress({ event: "none", total: 0, finished: 0, ok: 0, failed: 0, running: 0, queued: 0, fraction: 1, percent: 100,
          already: p.done.length });
        var noneBad = p.audioDiffers.length + p.unchecked.length;
        var noneSummary = "Nothing to render" + (noneBad ? "; " + p.skipped.length + " skipped" + audioCounts(p) : "") + ".";
        return { ok: true, summary: noneSummary, details: { done: brief(p.done), shared: brief(p.shared),
          skipped: brief(p.skipped, 500), audioDiffers: brief(p.audioDiffers, 500), unchecked: brief(p.unchecked, 500) } };
      }

      pool = new jobs.JobPool({
        maxConcurrent: params.maxConcurrent || 4,
        // Full / Half speed switch (Lee, 6 Nov 2026), read whenever a render could start.
        // Half measured on the M4 Pro: 1 REDline uses ~7.5 of 14 cores (4 at once ~12.9), and
        // runs at 70% of Full's R3D speed; ffmpeg is light (2 at once ~2.9 cores).
        limits: function () {
          var sp = "full";
          try { sp = JSON.parse(fs.readFileSync(path.join(require("os").homedir(), ".peny-toolkit", "settings.json"), "utf-8")).speed || "full"; } catch (e) {}
          return sp === "half" ? { total: 2, perKind: { r3d: 1 } } : { total: params.maxConcurrent || 4 };
        },
        // Render speed per kind kept between runs, so the time left is right from the start.
        etaHistoryFile: params.etaHistoryFile || path.join(require("os").homedir(), ".peny-toolkit", "proxy-eta.json"),
        log: api.log,
        onChange: function () {
          var s = pool.summary();
          api.status((s.paused ? "Paused. " : "") + s.ok + "/" + s.total + " done, " + s.running + " running, " +
            s.queued + " queued" + (s.failed + s.killed ? ", " + (s.failed + s.killed) + " failed" : ""));
        },
        // Drives the overall progress bar: finished renders (real process exits) plus the
        // running renders' own fractions; see core/jobs.js.
        onProgress: function (pr) { pr.already = p.done.length; api.progress(pr); }
      });
      var noCmd = [];
      // ETA: each camera is timed separately, so the first wave starts one clip of each
      // camera (in order of first appearance) instead of leaving some until the end.
      var seenCam = {}, firsts = [];
      p.render.forEach(function (r, i) { r.camera = cameraOf(r.mediaPath) || extOf(r.mediaPath); if (!seenCam[r.camera]) { seenCam[r.camera] = 1; firsts.push(i); } });
      var waveN = params.maxConcurrent || 4;
      firsts.slice(0, waveN).forEach(function (idx, slot) {
        var at = p.render.indexOf(p.render.filter(function (r) { return r.camera === p.render[idx].camera; })[0]);
        if (at > slot) p.render.splice(slot, 0, p.render.splice(at, 1)[0]);
      });
      p.render.forEach(function (r) {
        try { fs.mkdirSync(path.dirname(r.outputPath), { recursive: true }); } catch (e) {}
        var cmd = encodeCommand(r);
        if (!cmd) { r.reason = "no " + (extOf(r.mediaPath) === "r3d" ? "REDline or ffmpeg" : "ffmpeg") + " found"; noCmd.push(r); return; }
        var isR3d = extOf(r.mediaPath) === "r3d";
        var ff = firstExisting(FFMPEG);
        pool.add({ key: r.outputPath, cmd: cmd, outputPath: r.outputPath, label: r.binPath + "/" + r.name,
          partPath: isR3d ? path.join(path.dirname(r.outputPath), r.nameNoExt + ".redline-part.mov") : null,
          weight: sourceBytes(r.mediaPath), kind: isR3d ? "r3d" : "ffmpeg",
          group: r.camera,
          // core/jobs.js refuses the proxy when its frame count differs from the source
          // (issue 1: the Orbea Canonball renders lost 9 frames and looked finished) or
          // when its audio is not the source's audio (redline: reads an R3D's channels).
          mediaPath: r.mediaPath, ffprobe: ff ? path.join(path.dirname(ff), "ffprobe") : null,
          redline: firstExisting(REDLINE) });
      });
      var startedAt = Date.now();
      pool.start();
      return pool.wait().then(function (s) {
        var pr = pool.progress(); pr.event = "finished"; pr.already = p.done.length; api.progress(pr);
        // First ETA vs the real finish, for checking the estimate (log + result details).
        var e = pool.eta, etaCheck = null;
        if (e) {
          etaCheck = { firstEstimateAfterSec: Math.round((e.firstAt - startedAt) / 1000), firstEstimateLeftSec: Math.round(e.firstSec),
            actualLeftSec: Math.round((Date.now() - e.firstAt) / 1000), totalSec: Math.round((Date.now() - startedAt) / 1000) };
          api.log("ETA check: first estimate " + etaCheck.firstEstimateAfterSec + " s in said " + etaCheck.firstEstimateLeftSec +
            " s left; it took " + etaCheck.actualLeftSec + " s (whole run " + etaCheck.totalSec + " s).");
        }
        pool = null;
        var summary = s.ok + " of " + s.total + " rendered and checked complete" +
          (s.failed + s.killed ? ", " + (s.failed + s.killed) + " failed or killed" : "") +
          (s.cancelled ? " (cancelled)" : "") + ". " + p.done.length + " already had proxies, " + p.skipped.length + " skipped" + audioCounts(p) + ".";
        // Existing proxies with the wrong audio do not fail the render (as with broken
        // frame counts): they are in the summary here and Attach refuses them.
        return { ok: s.failed + s.killed === 0 && !s.cancelled && !noCmd.length, summary: summary, error: summary, details: {
          scope: res.details.scope, jobs: s.jobs, done: brief(p.done), shared: brief(p.shared),
          skipped: brief(p.skipped, 500), audioDiffers: brief(p.audioDiffers, 500), unchecked: brief(p.unchecked, 500),
          noCommand: brief(noCmd), eta: etaCheck } };
      });
      }).catch(cancelledResult);
    });
  };

  actions.pause = function () {
    if (!pool) return Promise.resolve({ ok: false, error: "No render running." });
    pool.pause();
    return Promise.resolve({ ok: true, summary: "Paused. Renders already running carry on; nothing new starts until Resume." });
  };
  actions.resume = function () {
    if (!pool) return Promise.resolve({ ok: false, error: "No render running." });
    pool.resume();
    return Promise.resolve({ ok: true, summary: "Resumed." });
  };
  actions.cancel = function () {
    if (!pool && warming) {
      warming.cancelled = true;
      return Promise.resolve({ ok: true, summary: "Cancel sent: stopping after the files being read now. Nothing has been rendered or attached." });
    }
    if (!pool) return Promise.resolve({ ok: false, error: "No render running." });
    pool.cancel();
    return Promise.resolve({ ok: true, summary: "Cancel sent: queued renders dropped, running ones killed. Partial files are left on disk (nothing is deleted)." });
  };

  actions.attach = function (params) {
    var c = checkRoot(params);
    if (c.error) return Promise.resolve({ ok: false, error: c.error });
    return listScope(params).then(function (res) {
      if (!res.ok) return res;
      var index = indexProxies(c.root), pairs = [], missing = [], incomplete = [], already = [], broken = [];
      return warm(res.details.items, index, "Attaching proxies").then(function () {
      // audioDiffers: the proxy's audio is not the source's. unchecked: the source or the
      // proxy could not be read, so the audio could not be compared. Neither is attached.
      var audioDiffers = [], unchecked = [];
      function audioBad(it, file, attachedNow) {
        var a = audioState(file, it.mediaPath);
        if (a.state === "ok") return false;
        var rec = { name: it.name, bin: it.binPath, file: file, reason: a.reason };
        if (attachedNow) rec.attached = true;
        (a.state === "differs" ? audioDiffers : unchecked).push(rec);
        return true;
      }
      // The clip keeps the proxy it has now (nothing usable was found to replace it):
      // if that one is another file, its audio is checked and reported too.
      function keepsAttached(it, found) {
        return !!(it.hasProxy && it.proxyPath && (!found || path.resolve(it.proxyPath) !== path.resolve(found)) &&
          fs.existsSync(it.proxyPath) && audioBad(it, it.proxyPath, true));
      }
      res.details.items.forEach(function (it) {
        var found = resolveProxy(c.root, it.binPath, stripExt(it.name), index, it.mediaPath);
        if (!found) { if (!keepsAttached(it, null)) missing.push({ name: it.name, bin: it.binPath }); return; }
        if (!jobs.isCompleteMov(found)) { incomplete.push({ name: it.name, bin: it.binPath, file: found }); keepsAttached(it, found); return; }
        var bad = brokenFrames(found, it.mediaPath);
        if (bad) { broken.push({ name: it.name, bin: it.binPath, file: found, frames: bad.proxy, source: bad.source }); keepsAttached(it, found); return; }
        if (audioBad(it, found, !!(it.hasProxy && it.proxyPath && path.resolve(it.proxyPath) === path.resolve(found)))) { keepsAttached(it, found); return; }
        if (it.hasProxy && it.proxyPath && path.resolve(it.proxyPath) === path.resolve(found)) { already.push({ name: it.name, file: found }); return; }
        pairs.push({ nodeId: it.nodeId, path: found });
      });
      // Small pieces with a pause between, so Premiere answers while it attaches (6 Nov 2026).
      var d = { attached: [], failed: [], broken: broken, audioDiffers: audioDiffers, unchecked: unchecked }, okAll = true;
      function piece(i) {
        if (i >= pairs.length) return Promise.resolve({ ok: okAll, details: d });
        return api.evalSkill({ action: "attach", pairs: pairs.slice(i, i + ATTACH_PIECE) }).then(function (r) {
          var rd = r.details || {};
          if (!rd.attached && !rd.failed) return { ok: false, details: d, error: r.error };
          d.attached = d.attached.concat(rd.attached || []); d.failed = d.failed.concat(rd.failed || []);
          if (!r.ok) okAll = false;
          api.status("Attaching proxies: " + Math.min(i + ATTACH_PIECE, pairs.length) + " of " + pairs.length + "…");
          return new Promise(function (res) { setTimeout(res, 300); }).then(function () { return piece(i + ATTACH_PIECE); });
        });
      }
      return piece(0).then(function (r) {
        var summary = (d.attached || []).length + " attached and verified, " + already.length + " already attached, " +
          (d.failed || []).length + " failed, " + missing.length + " have no proxy file, " + incomplete.length +
          " proxy files incomplete, " + broken.length + " broken (frames lost in render, left detached), " +
          audioDiffers.length + " audio differs from the source (not attached), " + unchecked.length +
          " could not be checked (not attached)." + (r.error ? " Stopped: " + r.error : "");
        audioDiffers.concat(unchecked).forEach(function (x) {
          api.log("  not attached: " + x.bin + "/" + x.name + " - " + x.file + " - " + x.reason + (x.attached ? " (this proxy is attached now: detach it)" : ""), "warn");
        });
        return { ok: r.ok && !incomplete.length && !broken.length && !audioDiffers.length && !unchecked.length, summary: summary, error: summary, details: {
          attached: d.attached || [], failed: d.failed || [], alreadyAttached: already, noProxyFile: missing,
          incomplete: incomplete, broken: broken, audioDiffers: audioDiffers, unchecked: unchecked } };
      });
      }).catch(cancelledResult);
    });
  };

  // Connect Full Res (Lee, 27 Nov 2026): every clip in the scope ends up on its full-res camera
  // file with no proxy attached, framing and keyframes unchanged:
  //  - media is a _Proxy file (imported as the clip itself): reconnected to the camera file with
  //    the same name (any video extension), and Motion Scale rescaled so the framing stays (jsx);
  //  - camera file offline / not at its stored path: the same path on the office server when the
  //    stored path is a drive mirror ("/Volumes/G-SPEED.../:Volumes/:ampdata/..."), else the file
  //    with the same name under the chosen full-res folder;
  //  - then any attached proxy is detached (read back).
  // Proxy files (_Proxy., .redline-part.) and Proxies folders are never taken as full res. When
  // several files share the name, the one whose parent folders match best wins; a tie is left
  // alone and reported, never guessed. A match must be as long as the clip (sameLength).
  var NOT_FOOTAGE = /\.(xml|wav|mp3|aac|aif|aiff|m4a|rtn|rmd|rsx|cpf|thm|lrv|xmp|txt|csv|bim|smi|ppn|pdf|jpg|jpeg|png|bin|dat|db|log)$/i;
  // Only real camera video files can stand in for a _Proxy file (27 Nov 2026: a Premiere
  // sidecar C001C0012327.prmi one folder above Clip/Clip/C001C0012327.MXF won the folder match).
  var CAMERA_VIDEO = /\.(mxf|mov|mp4|m4v|r3d|braw|crm|mts|m2ts|avi|mkv|insv|360)$/i;
  function indexFullRes(root) {
    var byName = {}, byStem = {}, stack = [root], count = 0;
    while (stack.length) {
      var dir = stack.pop(), entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
      entries.forEach(function (d) {
        if (d.name.charAt(0) === ".") return;
        var full = path.join(dir, d.name), low = d.name.toLowerCase();
        if (d.isDirectory()) { if (!/^proxies\b/.test(low.trim()) && !/proxies \(|^old .*proxies/.test(low)) stack.push(full); return; }
        if (low.indexOf(PROXY_INFIX.toLowerCase() + ".") !== -1 || low.indexOf(".redline-part.") !== -1) return;
        (byName[low] = byName[low] || []).push(full);
        if (!NOT_FOOTAGE.test(low) && CAMERA_VIDEO.test(low)) { var st = stripExt(low); (byStem[st] = byStem[st] || []).push(full); }
        count++;
      });
    }
    return { byName: byName, byStem: byStem, count: count };
  }
  // Parent folder names, ignoring RED clip folders (.RDC/.RDM) so a proxy folder
  // "RAPTOR_101126" matches the camera's "RAPTOR_101126/A007_A004_1110I5.RDC".
  function parents(p) {
    return path.dirname(p).toLowerCase().split("/").filter(function (x) { return x && !/\.(rdc|rdm)$/.test(x); });
  }
  function tailMatch(a, b) {
    var x = parents(a), y = parents(b), n = 0;
    while (n < x.length && n < y.length && x[x.length - 1 - n].trim() === y[y.length - 1 - n].trim()) n++;
    return n;
  }
  function pick(from, cands, mediaPath, checkLen) {
    cands = (cands || []).filter(function (f) { return !checkLen || sameLength(f, checkLen); });
    if (!cands.length) return { none: true };
    if (cands.length === 1) return { file: cands[0] };
    var scored = cands.map(function (f) { return { file: f, score: tailMatch(from, f) }; })
      .sort(function (p, q) { return q.score - p.score; });
    if (scored[0].score > scored[1].score) return { file: scored[0].file };
    return { tie: scored.filter(function (s) { return s.score === scored[0].score; }).map(function (s) { return s.file; }) };
  }
  // A drive copy of the office server keeps its path as a folder named "/Volumes/"
  // ("/Volumes/G-SPEED Shuttle Thunderbolt 3/:Volumes/:ampdata/..."): the same file is at /Volumes/ampdata/... .
  function serverPath(p) {
    var m = /^.*\/:Volumes\/:(.*)$/.exec(String(p));
    return m ? "/Volumes/" + m[1] : null;
  }
  var PROXY_FILE = new RegExp(PROXY_INFIX + "\\.[^./]+$", "i");

  actions.fullres = function (params) {
    var root = params.fullres ? String(params.fullres).replace(/(.)\/+$/, "$1") : "";
    if (root) {
      try { if (!fs.statSync(root).isDirectory()) return Promise.resolve({ ok: false, error: "Not a folder: " + root }); }
      catch (e) { return Promise.resolve({ ok: false, error: "Full-res folder does not exist: " + root }); }
    }
    return listScope(params).then(function (res) {
      if (!res.ok) return res;
      var fr = null;
      function index() { if (!fr) { api.status("Looking for camera files in " + root + "…"); fr = indexFullRes(root); } return fr; }
      var pairs = [], detachIds = [], fine = [], notFound = [], ambiguous = [], noFolder = [];
      res.details.items.forEach(function (it) {
        var rec = { name: it.name, bin: it.binPath, was: it.mediaPath };
        var mp = it.mediaPath, base = path.basename(mp);
        if (PROXY_FILE.test(base)) {
          if (!root) { noFolder.push(rec); return; }
          var stem = base.replace(PROXY_FILE, "").toLowerCase();
          var pk = pick(mp, index().byStem[stem], mp, fs.existsSync(mp) ? mp : null);
          if (pk.none) { notFound.push(rec); return; }
          if (pk.tie) { rec.candidates = pk.tie; ambiguous.push(rec); return; }
          pairs.push({ nodeId: it.nodeId, path: pk.file, rescale: true, name: it.name, bin: it.binPath, was: mp, how: "proxy file -> camera file" });
          return;
        }
        if (!it.offline && fs.existsSync(mp)) {
          if (it.hasProxy) detachIds.push(it.nodeId); else fine.push(rec);
          return;
        }
        var sp = serverPath(mp);
        if (sp && fs.existsSync(sp)) { pairs.push({ nodeId: it.nodeId, path: sp, rescale: false, name: it.name, bin: it.binPath, was: mp, how: "same path on the office server" }); return; }
        if (!root) { noFolder.push(rec); return; }
        var pk2 = pick(mp, index().byName[base.toLowerCase()], mp, null);
        if (pk2.none) { notFound.push(rec); return; }
        if (pk2.tie) { rec.candidates = pk2.tie; ambiguous.push(rec); return; }
        pairs.push({ nodeId: it.nodeId, path: pk2.file, rescale: false, name: it.name, bin: it.binPath, was: mp, how: "same name in the full-res folder" });
      });
      api.log("Connect Full Res: " + pairs.length + " to reconnect (" + pairs.filter(function (p) { return p.rescale; }).length +
        " from proxy files), " + detachIds.length + " online with a proxy to detach, " + fine.length + " already full res, " +
        notFound.length + " not found, " + ambiguous.length + " ambiguous, " + noFolder.length + " need the full-res folder." +
        (fr ? " (" + fr.count + " files indexed under " + root + ")" : ""));
      ambiguous.forEach(function (r) { api.log("  ambiguous, left alone: " + r.bin + "/" + r.name + " - " + r.candidates.join(" | "), "warn"); });
      notFound.forEach(function (r) { api.log("  not found: " + r.bin + "/" + r.name + " (" + r.was + ")", "warn"); });
      if (params.dryRun) return { ok: true, summary: "Dry run: " + pairs.length + " would reconnect, " + detachIds.length + " would detach.", details: {
        reconnect: pairs, detach: detachIds.length, alreadyFullRes: fine.length, notFound: notFound, ambiguous: ambiguous, needFolder: noFolder } };
      var d = { relinked: [], failed: [] }, okAll = true;
      function piece(i) {
        if (i >= pairs.length) return Promise.resolve({ ok: okAll });
        return api.evalSkill({ action: "relink", pairs: pairs.slice(i, i + ATTACH_PIECE).map(function (p) { return { nodeId: p.nodeId, path: p.path, rescale: p.rescale }; }) })
          .then(function (r) {
            var rd = r.details || {};
            if (!rd.relinked && !rd.failed) return { ok: false, error: r.error };
            d.relinked = d.relinked.concat(rd.relinked || []); d.failed = d.failed.concat(rd.failed || []);
            if (!r.ok) okAll = false;
            api.status("Connecting full res: " + Math.min(i + ATTACH_PIECE, pairs.length) + " of " + pairs.length + "…");
            return new Promise(function (ok) { setTimeout(ok, 300); }).then(function () { return piece(i + ATTACH_PIECE); });
          });
      }
      return piece(0).then(function (r) {
        if (r.error) return r;
        if (!detachIds.length) return { ok: r.ok, detach: null };
        return api.evalSkill({ action: "detach", nodeIds: detachIds }).then(function (dr) { return { ok: r.ok && dr.ok, detach: dr }; });
      }).then(function (r) {
        var dd = (r.detach && r.detach.details) || {};
        var checks = []; d.relinked.forEach(function (x) { (x.notes || []).forEach(function (n) { checks.push(x.name + ": " + n); }); });
        var summary = d.relinked.length + " connected to full res and verified" +
          (d.relinked.some(function (x) { return x.uses; }) ? " (framing kept)" : "") + ", " +
          (dd.detached || []).length + " more had their proxy detached, " + fine.length + " already full res, " +
          (d.failed.length + (dd.failed || []).length) + " failed, " + notFound.length + " not found, " + ambiguous.length +
          " left alone (same name in several folders)" + (noFolder.length ? ", " + noFolder.length + " need the full-res folder chosen" : "") + "." +
          (checks.length ? " Check: " + checks.join("; ") : "") + (r.error ? " Stopped: " + r.error : "");
        return { ok: !!r.ok && !d.failed.length, summary: summary, error: summary, details: {
          relinked: d.relinked, failed: d.failed, detached: dd.detached || [], detachFailed: dd.failed || [],
          notFound: notFound, ambiguous: ambiguous, needFolder: noFolder, alreadyFullRes: fine.length } };
      });
    });
  };

  actions.detach = function (params) {
    return listScope(params).then(function (res) {
      if (!res.ok) return res;
      var ids = res.details.items.filter(function (it) { return it.hasProxy; }).map(function (it) { return it.nodeId; });
      if (!ids.length) return { ok: true, summary: "No proxies attached in " + res.details.scope.join(", ") + ".", details: {} };
      return api.evalSkill({ action: "detach", nodeIds: ids });
    });
  };

  return { actions: actions, controls: ["pause", "resume", "cancel"], busy: function () { return pool ? "render pool running" : null; } };
};
