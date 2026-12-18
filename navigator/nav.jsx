// Peny Grade Navigator, Premiere side (ExtendScript, ES3). Lee, 17 Dec 2026.
// A small timeline for Color mode: the panel (navigator/nav.js) asks for the active
// sequence's tracks and clips, polls the playhead, and moves the playhead / selects a clip
// when one is clicked. Read-only apart from the playhead, the clip selection and opening
// another sequence. Everything lives under PenyToolkit.nav (the ExtendScript engine is
// shared with the Toolkit panel and the MCP bridge) and does not need core.jsx.
$.global.PenyToolkit = $.global.PenyToolkit || {};
$.global.PenyToolkit.nav = (function () {
  var TPS = 254016000000;
  var STILL = /\.(jpe?g|png|tiff?|psd|gif|bmp|heic|dng|exr|dpx|tga|ai|eps|svg)$/i;

  function q(s) {
    return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t")
      .replace(/[\x00-\x1f]/g, " ") + '"';
  }
  function json(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "number") return isFinite(v) ? String(v) : "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "string") return q(v);
    var out = [], k;
    if (v instanceof Array) { for (k = 0; k < v.length; k++) out.push(json(v[k])); return "[" + out.join(",") + "]"; }
    for (k in v) if (v.hasOwnProperty(k)) out.push(q(k) + ":" + json(v[k]));
    return "{" + out.join(",") + "}";
  }
  function sec(ticks) { return parseFloat(ticks) / TPS; }
  function seqNow() { try { return app.project ? app.project.activeSequence : null; } catch (e) { return null; } }
  function fps(seq) { var tb = 0; try { tb = parseFloat(seq.timebase); } catch (e) {} return tb > 0 ? TPS / tb : 25; }
  function trackName(tr, kind, i) { var n = ""; try { n = String(tr.name || ""); } catch (e) {} return n || (kind + (i + 1)); }

  function clipType(it, kind) {
    if (kind === "A") return "audio";
    try { if (it.isAdjustmentLayer && it.isAdjustmentLayer()) return "adjustment"; } catch (e0) {}
    try { if (it.isMGT && it.isMGT()) return "graphic"; } catch (e1) {}
    var pi = null;
    try { pi = it.projectItem; } catch (e2) {}
    if (!pi) return "graphic";
    try { if (pi.isSequence()) return "nest"; } catch (e3) {}
    var p = "";
    try { p = String(pi.getMediaPath() || ""); } catch (e4) {}
    if (!p) return "graphic"; // colour mattes, titles, bars
    return STILL.test(p) ? "still" : "video";
  }

  function tracks(seq, kind) {
    var list = kind === "V" ? seq.videoTracks : seq.audioTracks, out = [];
    for (var t = 0; t < list.numTracks; t++) {
      var tr = list[t], muted = false, targeted = false, clips = [];
      try { muted = !!tr.isMuted(); } catch (e) {}
      try { targeted = !!tr.isTargeted(); } catch (eT) {}
      var cs = tr.clips;
      for (var c = 0; c < cs.numItems; c++) {
        var it = cs[c], pi = null, label = -1, path = "", dis = false;
        try { pi = it.projectItem; } catch (e1) {}
        if (pi) {
          try { label = parseInt(pi.getColorLabel(), 10); if (isNaN(label)) label = -1; } catch (e2) {}
          try { path = String(pi.getMediaPath() || ""); } catch (e3) {}
        }
        try { dis = !!it.disabled; } catch (e4) {}
        clips.push({ s: sec(it.start.ticks), e: sec(it.end.ticks), n: String(it.name), t: clipType(it, kind), l: label, p: path, d: dis, id: String(it.nodeId) });
      }
      out.push({ k: kind, i: t, name: trackName(tr, kind, t), muted: muted, targeted: targeted, clips: clips });
    }
    return out;
  }

  // Cheap change check, polled with the playhead: clip counts per track and the end.
  function sig(seq) {
    var parts = [String(seq.end)], t;
    for (t = 0; t < seq.videoTracks.numTracks; t++) parts.push("v" + seq.videoTracks[t].clips.numItems);
    for (t = 0; t < seq.audioTracks.numTracks; t++) parts.push("a" + seq.audioTracks[t].clips.numItems);
    return parts.join(",");
  }

  // Selected clips' node ids, and a short signature of them for the poll.
  function selection(seq) {
    var out = [], sel = null;
    try { sel = seq.getSelection(); } catch (e) {}
    if (sel) for (var i = 0; i < sel.length; i++) { try { out.push(String(sel[i].nodeId)); } catch (e1) {} }
    return out;
  }
  function selSig(ids) { return ids.length + ":" + (ids[0] || "") + ":" + (ids[ids.length - 1] || ""); }
  function eachClip(seq, fn) {
    var groups = [["V", seq.videoTracks], ["A", seq.audioTracks]];
    for (var g = 0; g < 2; g++) for (var t = 0; t < groups[g][1].numTracks; t++) {
      var cs = groups[g][1][t].clips;
      for (var c = 0; c < cs.numItems; c++) fn(cs[c], groups[g][0], t);
    }
  }

  function findItem(seq, kind, ti, s) {
    var list = kind === "V" ? seq.videoTracks : seq.audioTracks;
    if (ti < 0 || ti >= list.numTracks) return null;
    var cs = list[ti].clips;
    for (var c = 0; c < cs.numItems; c++) if (Math.abs(sec(cs[c].start.ticks) - s) < 0.0005) return cs[c];
    return null;
  }
  function deselectAll(seq) {
    var sel = null;
    try { sel = seq.getSelection(); } catch (e0) {}
    if (sel && sel.length !== undefined) {
      for (var i = 0; i < sel.length; i++) { try { sel[i].setSelected(false, i === sel.length - 1); } catch (e1) {} }
      return;
    }
    var groups = [seq.videoTracks, seq.audioTracks];
    for (var g = 0; g < 2; g++) for (var t = 0; t < groups[g].numTracks; t++) {
      var cs = groups[g][t].clips;
      for (var c = 0; c < cs.numItems; c++) { try { if (cs[c].isSelected()) cs[c].setSelected(false, false); } catch (e) {} }
    }
  }

  var N = {};
  N.call = function (name, a) {
    try { return json(N[name](a || {})); }
    catch (e) { return json({ ok: false, error: String(e) + (e && e.line ? " (line " + e.line + ")" : "") }); }
  };

  // Playhead + change signature, polled a few times a second.
  N.poll = function () {
    var seq = seqNow();
    if (!seq) return { ok: true, none: true };
    return { ok: true, id: String(seq.sequenceID), pos: seq.getPlayerPosition().seconds, sig: sig(seq), sel: selSig(selection(seq)) };
  };

  // Everything the panel draws.
  N.snapshot = function () {
    var seqs = [], all = app.project.sequences;
    for (var i = 0; i < all.numSequences; i++) seqs.push({ id: String(all[i].sequenceID), name: String(all[i].name) });
    var seq = seqNow();
    if (!seq) return { ok: true, none: true, seqs: seqs };
    return { ok: true, id: String(seq.sequenceID), name: String(seq.name), fps: fps(seq), end: sec(seq.end), pos: seq.getPlayerPosition().seconds,
      sig: sig(seq), video: tracks(seq, "V"), audio: tracks(seq, "A"), seqs: seqs, sel: selection(seq) };
  };

  // Click: playhead to a time; with a clip, also make that clip the only selected one.
  N.go = function (a) {
    var seq = seqNow();
    if (!seq) return { ok: false, error: "No sequence open." };
    if (a.id && String(seq.sequenceID) !== String(a.id)) return { ok: false, error: "The sequence changed. Try again." };
    var t = Math.max(0, parseFloat(a.t) || 0), f = fps(seq);
    t = Math.floor(t * f + 0.001) / f; // the frame the time falls in
    if (a.kind && !isNaN(parseFloat(a.s))) t = Math.max(t, Math.ceil(parseFloat(a.s) * f - 0.001) / f); // never before the clicked clip
    seq.setPlayerPosition(String(Math.round(t * TPS)));
    var selected = false;
    if (a.kind) {
      var it = findItem(seq, a.kind, parseInt(a.track, 10), parseFloat(a.s));
      if (it) {
        deselectAll(seq);
        it.setSelected(true, true);
        try { selected = !!it.isSelected(); } catch (e) { selected = true; }
      }
    }
    return { ok: true, pos: seq.getPlayerPosition().seconds, selected: selected };
  };

  // Selection like the timeline. a.mode: "replace" (default), "add", "toggle"; a.items:
  // [{kind, track, s}]; a.all: every clip (a.kinds "V"/"A" limits it); a.none: deselect all;
  // a.from (seconds) with optional a.kind/a.track: every clip starting at or after it
  // (Select Track Forward), a.back for at or before it.
  N.select = function (a) {
    var seq = seqNow();
    if (!seq) return { ok: false, error: "No sequence open." };
    if (a.id && String(seq.sequenceID) !== String(a.id)) return { ok: false, error: "The sequence changed. Try again." };
    var mode = a.mode || "replace", list = [], i;
    if (a.none) { deselectAll(seq); return { ok: true, sel: selection(seq) }; }
    if (a.all || a.from !== undefined) {
      var from = parseFloat(a.from);
      eachClip(seq, function (it, k, t) {
        if (a.kinds && a.kinds.indexOf(k) < 0) return;
        if (a.kind && (a.kind !== k || parseInt(a.track, 10) !== t)) return;
        if (!isNaN(from)) {
          var st = sec(it.start.ticks), en = sec(it.end.ticks);
          if (a.back ? st > from + 0.0005 : en <= from + 0.0005) return;
        }
        list.push(it);
      });
    }
    var items = a.items || [];
    for (i = 0; i < items.length; i++) { var it2 = findItem(seq, items[i].kind, parseInt(items[i].track, 10), parseFloat(items[i].s)); if (it2) list.push(it2); }
    if (mode === "replace") deselectAll(seq);
    for (i = 0; i < list.length; i++) {
      var on = true;
      if (mode === "toggle") { try { on = !list[i].isSelected(); } catch (e) {} }
      list[i].setSelected(on, i === list.length - 1);
    }
    return { ok: true, sel: selection(seq), asked: list.length };
  };

  // Track targeting (the blue V1 / A1 boxes). a.tracks: [{kind, track, on}], or a.all with a.on.
  N.target = function (a) {
    var seq = seqNow();
    if (!seq) return { ok: false, error: "No sequence open." };
    var out = [], groups = [["V", seq.videoTracks], ["A", seq.audioTracks]], g, t, j;
    for (g = 0; g < 2; g++) for (t = 0; t < groups[g][1].numTracks; t++) {
      var want = null;
      if (a.all && (!a.kinds || a.kinds.indexOf(groups[g][0]) >= 0)) want = !!a.on;
      for (j = 0; a.tracks && j < a.tracks.length; j++) if (a.tracks[j].kind === groups[g][0] && parseInt(a.tracks[j].track, 10) === t) want = !!a.tracks[j].on;
      var tr = groups[g][1][t];
      if (want !== null) tr.setTargeted(want, true);
      var now = null;
      try { now = !!tr.isTargeted(); } catch (e) {}
      out.push({ k: groups[g][0], i: t, targeted: now });
    }
    return { ok: true, tracks: out };
  };

  N.open = function (a) {
    var all = app.project.sequences;
    for (var i = 0; i < all.numSequences; i++) {
      if (String(all[i].sequenceID) === String(a.id)) {
        app.project.openSequence(String(all[i].sequenceID));
        var now = seqNow();
        return { ok: !!now && String(now.sequenceID) === String(a.id) };
      }
    }
    return { ok: false, error: "Sequence not found." };
  };
  return N;
}());
"nav-ready";
