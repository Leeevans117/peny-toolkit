// Peny Toolkit core (ExtendScript, ES3: var only, no JSON object assumed).
// Premiere's ExtendScript engine is shared with every other panel (including the
// MCP bridge), so everything lives under the single global PenyToolkit and no
// global such as JSON is touched.

// The panel loads this file with $.evalFile inside a function, which scopes a plain
// var to that call; pin the object to $.global so state (e.g. the proxy item cache)
// survives from one call to the next.
$.global.PenyToolkit = $.global.PenyToolkit || {};
var PenyToolkit = $.global.PenyToolkit;

(function (T) {
  T.TICKS_PER_SECOND = 254016000000;
  T.COPY_SUFFIX = "TOOLKIT COPY";
  T.LOG_PATH = "~/Library/Logs/PenyToolkit.log";
  T.skills = T.skills || {};

  // ---- JSON out (ES3 has no JSON) ----
  T.json = function (v) {
    if (v === null || v === undefined) return "null";
    var t = typeof v;
    if (t === "number") return isFinite(v) ? String(v) : "null";
    if (t === "boolean") return v ? "true" : "false";
    if (t === "string") {
      return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\x00-\x1f]/g, "") + '"';
    }
    if (v instanceof Array) {
      var a = [];
      for (var i = 0; i < v.length; i++) a.push(T.json(v[i]));
      return "[" + a.join(",") + "]";
    }
    var parts = [];
    for (var k in v) {
      if (v.hasOwnProperty(k) && typeof v[k] !== "function") parts.push(T.json(k) + ":" + T.json(v[k]));
    }
    return "{" + parts.join(",") + "}";
  };

  // ---- File log ----
  function pad(n, w) { var s = String(n); while (s.length < (w || 2)) s = "0" + s; return s; }
  T.stamp = function () {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
      pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "." + pad(d.getMilliseconds(), 3);
  };
  T.log = function (msg) {
    try {
      var f = new File(T.LOG_PATH);
      f.encoding = "UTF-8";
      f.lineFeed = "Unix";
      if (f.open("a")) { f.writeln(T.stamp() + " [jsx] " + msg); f.close(); }
    } catch (e) {}
  };

  // ---- Results ----
  T.ok = function (summary, details) { return { ok: true, summary: summary, details: details || {} }; };
  T.fail = function (error, details) { return { ok: false, error: error, details: details || {} }; };

  // ---- Time ----
  T.sec = function (ticks) { return parseFloat(ticks) / T.TICKS_PER_SECOND; };
  T.ticks = function (seconds) { return Math.round(parseFloat(seconds) * T.TICKS_PER_SECOND); };
  T.fmt = function (seconds) {
    var s = Math.max(0, seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    var r = s - h * 3600 - m * 60;
    return h + ":" + pad(m) + ":" + (r < 10 ? "0" : "") + r.toFixed(2);
  };
  // Accepts plain seconds ("3832.8"), h:mm:ss / m:ss with optional decimal seconds
  // ("1:03:52.8"), or h:mm:ss:ff timecode using the sequence frame rate.
  // Returns NaN when the text cannot be read.
  T.parseTime = function (text, seq) {
    var s = String(text).replace(/^\s+|\s+$/g, "");
    if (s === "") return NaN;
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    var m = /^(\d+):(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(s);
    if (m) {
      var fps = T.sequenceFps(seq);
      if (!fps) return NaN;
      return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + parseInt(m[4], 10) / fps;
    }
    m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
    if (m) return (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
    return NaN;
  };
  T.sequenceFps = function (seq) {
    try { var tb = parseFloat(seq.timebase); if (tb > 0) return T.TICKS_PER_SECOND / tb; } catch (e) {}
    return 0;
  };

  // ---- Project / sequence ----
  // The project a skill works on. Normally the active project; the Ingest + Proxies job queue sets
  // params.projectPath so Ingest and Proxies keep working on the project the job was started in
  // (Adobe: scripts can act on any project in app.projects). With a path set and that
  // project not open this is null, so nothing falls back to the project in front.
  T.targetPath = null;
  T.samePath = function (a, b) {
    try { return new File(String(a)).fsName === new File(String(b)).fsName; } catch (e) { return String(a) === String(b); }
  };
  T.findOpenProject = function (p) {
    var ps = app.projects;
    for (var i = 0; i < ps.numProjects; i++) { try { if (T.samePath(ps[i].path, p)) return ps[i]; } catch (e) {} }
    return null;
  };
  T.proj = function () {
    if (T.targetPath) return T.findOpenProject(T.targetPath);
    return app.project || null;
  };
  T.activeSequence = function () {
    if (!app || !app.project) return null;
    return app.project.activeSequence || null;
  };
  T.sequenceList = function () {
    var out = [], seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) out.push(seqs[i]);
    return out;
  };
  T.findSequenceById = function (id) {
    var list = T.sequenceList();
    for (var i = 0; i < list.length; i++) if (String(list[i].sequenceID) === String(id)) return list[i];
    return null;
  };
  T.sequenceNameExists = function (name) {
    var list = T.sequenceList();
    for (var i = 0; i < list.length; i++) if (list[i].name === name) return true;
    return false;
  };
  T.isToolkitCopy = function (seq) {
    var n = String(seq.name);
    return n.length >= T.COPY_SUFFIX.length && n.substr(n.length - T.COPY_SUFFIX.length) === T.COPY_SUFFIX;
  };

  // The sequence's In/Out in seconds: {a, b, end, set}. An edge that is not marked reads as
  // 0 / negative (In) or 0 / negative / past the end (Out) and counts as the sequence's start or
  // end; set is false when neither edge is marked. (Duck Music / Level Dialogue "In to Out only".)
  T.inOut = function (seq) {
    var end = T.sec(seq.end), a = -1, b = -1;
    try { a = T.sec(seq.getInPointAsTime().ticks); } catch (e) { try { a = parseFloat(seq.getInPoint()); } catch (e1) {} }
    try { b = T.sec(seq.getOutPointAsTime().ticks); } catch (e2) { try { b = parseFloat(seq.getOutPoint()); } catch (e3) {} }
    if (isNaN(a) || a < 0.001) a = 0;
    if (isNaN(b) || b <= 0.001 || b > end - 0.001) b = end;
    if (b <= a) return { a: 0, b: end, end: end, set: false };
    return { a: a, b: b, end: end, set: a > 0 || b < end };
  };

  // Fingerprint of a sequence's timeline (track and clip counts, names, edges) so
  // a caller can show a sequence was not changed by an operation.
  T.fingerprint = function (seq) {
    var parts = [], clips = 0;
    function walk(tracks, tag) {
      for (var t = 0; t < tracks.numTracks; t++) {
        var tc = tracks[t].clips;
        for (var c = 0; c < tc.numItems; c++) {
          var it = tc[c];
          parts.push(tag + t + "|" + it.name + "|" + it.start.ticks + "|" + it.end.ticks);
          clips++;
        }
      }
    }
    walk(seq.videoTracks, "V");
    walk(seq.audioTracks, "A");
    var s = parts.join("\n"), h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 2147483647;
    return { videoTracks: seq.videoTracks.numTracks, audioTracks: seq.audioTracks.numTracks, clips: clips, hash: String(h) };
  };

  // Duplicates seq with Sequence.clone() (the call the MCP bridge's
  // duplicate_sequence uses), finds the new sequence by diffing sequence IDs, and
  // names it "<name> TOOLKIT COPY". Only the new sequence is renamed.
  T.duplicateSequence = function (seq) {
    var originalName = String(seq.name);
    var originalId = String(seq.sequenceID);
    var before = {}, list = T.sequenceList(), i;
    for (i = 0; i < list.length; i++) before[String(list[i].sequenceID)] = true;
    var printBefore = T.fingerprint(seq);

    seq.clone();

    var created = null;
    for (var tries = 0; tries < 20 && !created; tries++) {
      list = T.sequenceList();
      for (i = 0; i < list.length; i++) {
        if (!before[String(list[i].sequenceID)]) { created = list[i]; break; }
      }
      if (!created) $.sleep(250);
    }
    if (!created) return T.fail("Sequence.clone() did not create a new sequence (checked for 5 s).");

    var wanted = originalName + " " + T.COPY_SUFFIX;
    for (var n = 2; T.sequenceNameExists(wanted) && n < 100; n++) wanted = originalName + " (" + n + ") " + T.COPY_SUFFIX;
    var cloneName = String(created.name);
    created.name = wanted;
    if (String(created.name) !== wanted && created.projectItem) created.projectItem.name = wanted;
    if (String(created.name) !== wanted) {
      return T.fail("The copy was created as \"" + cloneName + "\" but could not be renamed to \"" + wanted + "\".",
        { copyId: String(created.sequenceID), copyName: String(created.name) });
    }

    var original = T.findSequenceById(originalId);
    var printAfter = original ? T.fingerprint(original) : null;
    var printCopy = T.fingerprint(created);
    return T.ok("Created \"" + wanted + "\".", {
      originalName: original ? String(original.name) : null,
      originalId: originalId,
      originalUnchanged: !!(printAfter && printAfter.hash === printBefore.hash && printAfter.clips === printBefore.clips &&
        String(original.name) === originalName),
      originalBefore: printBefore,
      originalAfter: printAfter,
      copyName: String(created.name),
      copyId: String(created.sequenceID),
      copyMatchesOriginal: printCopy.hash === printBefore.hash
    });
  };

  // ---- Timeline helpers ----
  T.deselectAll = function (seq) {
    function off(tracks) {
      for (var t = 0; t < tracks.numTracks; t++) {
        var tc = tracks[t].clips;
        for (var c = 0; c < tc.numItems; c++) if (tc[c].isSelected()) tc[c].setSelected(false, true);
      }
    }
    off(seq.videoTracks);
    off(seq.audioTracks);
  };
  // Every clip overlapping (startSec, endSec) on every track, as plain records
  // that keep a reference to the TrackItem.
  T.clipsOverlapping = function (seq, startSec, endSec) {
    var a = T.ticks(startSec), b = T.ticks(endSec), out = [];
    function scan(tracks, kind) {
      for (var t = 0; t < tracks.numTracks; t++) {
        var tc = tracks[t].clips;
        for (var c = 0; c < tc.numItems; c++) {
          var it = tc[c], s = parseFloat(it.start.ticks), e = parseFloat(it.end.ticks);
          if (s < b && e > a) out.push({ item: it, kind: kind, track: t, name: String(it.name), nodeId: String(it.nodeId), startTicks: s, endTicks: e });
        }
      }
    }
    scan(seq.videoTracks, "video");
    scan(seq.audioTracks, "audio");
    return out;
  };
  // Real link state, read the way the MCP bridge's get_linked_items does it:
  // TrackItem.getLinkedItems() (not in Adobe's docs; verified on the Mac mini).
  T.linkedNodeIds = function (item) {
    var ids = [], linked = item.getLinkedItems();
    if (linked) for (var i = 0; i < linked.numItems; i++) ids.push(String(linked[i].nodeId));
    return ids;
  };
  T.trackLabel = function (kind, t) { return (kind === "video" ? "V" : "A") + (t + 1); };
  // QE audio clips for DOM clips (20 Dec 2026). QE's audio track numbers do not always match
  // the DOM's: on Lee's "HWR_Ep_4_Build_V5 ... LEE SOUND" copy QE had no clip at the DOM track
  // number + start for A6-A19 (A1-A4, A21 fine), so every Hard Limiter add failed with "QE item
  // not found". T.qeAudioIndex reads every QE audio track once: start ticks -> [{track, end,
  // name}]. T.qeAudioItem tries the DOM track number first; else it looks the clip up in the
  // index by start AND end ticks (name breaks ties), takes only a single fit, and reads that
  // QE track again so the item handed back is fresh.
  // -> {item, track: QE track index, moved: true when not the DOM number} or {error}
  function qeClipsAt(qs, t, ws) {
    var out = [], qt = null, n = 0;
    try { qt = qs.getAudioTrackAt(t); n = qt ? qt.numItems : 0; } catch (e) { return out; }
    for (var i = 0; i < n; i++) {
      var qi = null;
      try { qi = qt.getItemAt(i); if (!qi || String(qi.type) !== "Clip") continue; if (ws !== null && String(qi.start.ticks) !== ws) continue; } catch (e1) { continue; }
      out.push(qi);
    }
    return out;
  }
  T.qeAudioIndex = function (qs, domTracks) {
    var idx = {}, count = 0;
    try { count = Number(qs.numAudioTracks); } catch (e) { count = 0; }
    if (!(count > 0)) count = (domTracks || 0) + 16;
    for (var t = 0; t < count; t++) {
      var got = qeClipsAt(qs, t, null);
      for (var g = 0; g < got.length; g++) {
        try {
          var k = String(got[g].start.ticks);
          (idx[k] = idx[k] || []).push({ track: t, end: String(got[g].end.ticks), name: String(got[g].name) });
        } catch (e2) {}
      }
    }
    return idx;
  };
  T.qeAudioItem = function (qs, track, item, index) {
    var ws = String(item.start.ticks), we = String(item.end.ticks), wn = String(item.name), s;
    var same = qeClipsAt(qs, track, ws);
    if (same.length === 1) return { item: same[0], track: track, moved: false };
    for (s = 0; s < same.length; s++) if (String(same[s].name) === wn) return { item: same[s], track: track, moved: false };
    if (!index) return { error: "QE item not found" };
    var c = index[ws] || [], hits = [], named = [];
    for (s = 0; s < c.length; s++) if (c[s].track !== track && c[s].end === we) hits.push(c[s]);
    for (s = 0; s < hits.length; s++) if (hits[s].name === wn) named.push(hits[s]);
    var pick = hits.length === 1 ? hits[0] : named.length === 1 ? named[0] : null;
    if (!pick) return { error: hits.length ? "QE item not found (" + hits.length + " QE clips fit, none for sure)" : "QE item not found on any QE audio track" };
    var fresh = qeClipsAt(qs, pick.track, ws), f = [];
    for (s = 0; s < fresh.length; s++) { try { if (String(fresh[s].end.ticks) === we && (hits.length === 1 || String(fresh[s].name) === wn)) f.push(fresh[s]); } catch (e3) {} }
    if (f.length !== 1) return { error: "QE item not found (QE track " + (pick.track + 1) + " changed)" };
    return { item: f[0], track: pick.track, moved: true };
  };

  // ---- Media Encoder renders (6 Nov 2026: Premiere stays usable while they render) ----
  // Queues seq to Media Encoder and returns at once. When the job ends, Media Encoder calls
  // back into this engine and T.AME_DIR/<jobId>.json is written ({ok, path} or {ok:false,
  // error}); core/ame.js waits for it. workArea: 0 whole sequence, 1 in to out.
  T.AME_DIR = "/tmp/peny-toolkit/ame";
  function ameNote(jobID, ok, text) {
    try {
      Folder(T.AME_DIR).create();
      var f = new File(T.AME_DIR + "/" + jobID + ".json");
      f.encoding = "UTF-8";
      if (f.open("w")) { f.write(T.json({ ok: ok, path: ok ? String(text) : "", error: ok ? "" : String(text) })); f.close(); }
    } catch (e) {}
  }
  $.global.PenyAmeDone = function (jobID, outputFilePath) { ameNote(jobID, true, outputFilePath); };
  $.global.PenyAmeError = function (jobID, errorMessage) { ameNote(jobID, false, errorMessage || "Media Encoder reported an error"); };
  $.global.PenyAmeCancel = function (jobID) { ameNote(jobID, false, "cancelled in Media Encoder"); };
  T.queueRender = function (seq, outPath, preset, workArea) {
    var enc = app.encoder;
    if (!enc) return T.fail("Media Encoder is not available to scripting.");
    enc.bind("onEncoderJobComplete", $.global.PenyAmeDone);
    enc.bind("onEncoderJobError", $.global.PenyAmeError);
    enc.bind("onEncoderJobCanceled", $.global.PenyAmeCancel);
    try { enc.launchEncoder(); } catch (e0) {}
    var id = null, err = null;
    try { id = enc.encodeSequence(seq, outPath, preset, workArea, 1); } catch (e1) { err = String(e1); }
    if (err || !id || String(id) === "0") return T.fail("Media Encoder would not take the render: " + (err || String(id)));
    try { enc.startBatch(); } catch (e2) {}
    return T.ok("Queued in Media Encoder.", { jobId: String(id), path: outPath, ame: true });
  };

  // ---- Entry point used by the panel for every skill run ----
  T.run = function (skillId, params) {
    var started = new Date().getTime();
    try {
      var fn = T.skills[skillId];
      if (!fn) return T.json(T.fail("Unknown skill: " + skillId));
      T.targetPath = params && params.projectPath ? String(params.projectPath) : null;
      var quiet = params && params.quiet; // frequent read-only polls (Zoom's preview) stay out of the log
      if (!quiet) T.log("run " + skillId + " params=" + T.json(params || {}));
      var r = fn(params || {});
      r.skill = skillId;
      try { var rp = T.proj(); r.project = rp ? String(rp.name) : null; } catch (eP) {}
      r.ms = new Date().getTime() - started;
      if (!quiet) T.log("done " + skillId + " ok=" + r.ok + " " + (r.ok ? r.summary : r.error) + " (" + r.ms + " ms)");
      return T.json(r);
    } catch (e) {
      var msg = String(e) + (e && e.line ? " (line " + e.line + ")" : "");
      T.log("error " + skillId + ": " + msg);
      return T.json({ ok: false, skill: skillId, error: msg, ms: new Date().getTime() - started });
    }
  };
}(PenyToolkit));
