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

  // Effects beyond the fixed ones every clip has (what Premiere's fx badge shows).
  var FIXED = { "Motion": 1, "Opacity": 1, "Time Remapping": 1, "Volume": 1, "Channel Volume": 1, "Panner": 1 };
  function effects(it) {
    var out = [];
    try { var cs = it.components; for (var i = 0; i < cs.numItems; i++) { var n = String(cs[i].displayName); if (!FIXED[n]) out.push(n); } } catch (e) {}
    return out;
  }
  // Nest clips -> the sequence they hold (by the sequence's project item).
  function nestMap() {
    var m = {}, all = app.project.sequences;
    for (var i = 0; i < all.numSequences; i++) { try { m[String(all[i].projectItem.nodeId)] = String(all[i].sequenceID); } catch (e) {} }
    return m;
  }
  var nests = {}, opts = {};
  function markers(seq) {
    var out = [], m = null, n = 0;
    try { m = seq.markers.getFirstMarker(); } catch (e) {}
    while (m && n < 5000) {
      var o = { s: m.start.seconds, e: m.end.seconds, n: String(m.name || ""), c: 0, cm: "" };
      try { o.c = parseInt(m.getColorByIndex(), 10) || 0; } catch (e1) {}
      try { o.cm = String(m.comments || ""); } catch (e2) {}
      out.push(o); n++;
      m = seq.markers.getNextMarker(m);
    }
    return out;
  }
  function transitions(tr) {
    var out = [];
    try { for (var x = 0; x < tr.transitions.numItems; x++) out.push([tr.transitions[x].start.seconds, tr.transitions[x].end.seconds]); } catch (e) {}
    return out;
  }
  function inOut(seq) {
    var end = sec(seq.end), a = -1, b = -1;
    try { a = sec(seq.getInPointAsTime().ticks); } catch (e) { try { a = parseFloat(seq.getInPoint()); } catch (e1) {} }
    try { b = sec(seq.getOutPointAsTime().ticks); } catch (e2) { try { b = parseFloat(seq.getOutPoint()); } catch (e3) {} }
    if (isNaN(a) || a < 0.001) a = 0;
    if (isNaN(b) || b <= 0.001 || b > end - 0.001) b = end;
    return { a: a, b: b, set: a > 0 || b < end };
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
        var c0 = { s: sec(it.start.ticks), e: sec(it.end.ticks), n: String(it.name), t: clipType(it, kind), l: label, p: path, d: dis, id: String(it.nodeId) };
        try { c0.i = it.inPoint.seconds; } catch (e5) {}
        try { var sp = it.getSpeed(); if (sp && Math.abs(sp - 1) > 0.0001) c0.sp = sp; if (it.isSpeedReversed && it.isSpeedReversed()) c0.rev = true; } catch (e6) {}
        if (pi) {
          try { if (pi.isOffline()) c0.off = true; } catch (e7) {}
          try { if (pi.hasProxy && pi.hasProxy()) c0.px = String(pi.getProxyPath() || ""); } catch (e8) {}
          try { if (c0.t === "nest" && nests[String(pi.nodeId)]) c0.nest = nests[String(pi.nodeId)]; } catch (e9) {}
        }
        if (opts.fx) c0.fx = effects(it);
        clips.push(c0);
      }
      out.push({ k: kind, i: t, name: trackName(tr, kind, t), muted: muted, targeted: targeted, clips: clips, tr: transitions(tr) });
    }
    return out;
  }

  // Cheap change check, polled with the playhead: clip counts per track and the end.
  function sig(seq) { return baseSig(seq) + ",m" + (function () { try { return seq.markers.numMarkers; } catch (e) { return 0; } }()) + ",io" + inOut(seq).a.toFixed(3) + "-" + inOut(seq).b.toFixed(3); }
  function baseSig(seq) {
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
  N.snapshot = function (a) {
    opts = { fx: !a || a.fx !== false };
    nests = nestMap();
    var seqs = [], all = app.project.sequences;
    for (var i = 0; i < all.numSequences; i++) seqs.push({ id: String(all[i].sequenceID), name: String(all[i].name) });
    var seq = seqNow();
    if (!seq) return { ok: true, none: true, seqs: seqs };
    return { ok: true, id: String(seq.sequenceID), name: String(seq.name), fps: fps(seq), end: sec(seq.end), pos: seq.getPlayerPosition().seconds,
      sig: sig(seq), video: tracks(seq, "V"), audio: tracks(seq, "A"), seqs: seqs, sel: selection(seq), markers: markers(seq), io: inOut(seq) };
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
    if (a.linked) { // Linked Selection on: the clips linked to each one come too (getLinkedItems includes the clip)
      var seen = {}, more = [];
      for (i = 0; i < list.length; i++) seen[String(list[i].nodeId)] = 1;
      for (i = 0; i < list.length; i++) {
        var li = null;
        try { li = list[i].getLinkedItems(); } catch (eL) {}
        for (var j = 0; li && j < li.numItems; j++) {
          var id = String(li[j].nodeId);
          // Only linked sound comes along: a linked video clip (another camera angle synced and
          // linked under this one) would join Color mode's Clip Grid selection and show as the
          // Comparison View reference on half of the monitor.
          var vid = false; try { vid = String(li[j].mediaType) === "Video"; } catch (eT) {}
          if (!seen[id] && !vid) { seen[id] = 1; more.push(li[j]); }
        }
      }
      list = list.concat(more);
    }
    // Clips on video tracks that are off (track output off, or hidden in the navigator) are never
    // selected, even when linked: in Color mode every selected clip joins the Clip Grid selection
    // and the first extra one becomes the Comparison View reference (left half of the monitor).
    if (a.skip && a.skip.length) {
      var skipT = {}, where = {};
      for (i = 0; i < a.skip.length; i++) skipT[a.skip[i]] = 1;
      eachClip(seq, function (it, k, t) { where[String(it.nodeId)] = k + (t + 1); });
      var keep = [];
      for (i = 0; i < list.length; i++) if (!skipT[where[String(list[i].nodeId)]]) keep.push(list[i]);
      list = keep;
    }
    if (mode === "replace") deselectAll(seq);
    // Toggle follows the clicked clip, so its linked partners go on or off with it.
    var first = true;
    if (mode === "toggle" && list.length) { try { first = !list[0].isSelected(); } catch (e0) {} }
    for (i = 0; i < list.length; i++) {
      var on = mode === "toggle" ? first : true;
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

  function needSeq(a) {
    var seq = seqNow();
    if (!seq) throw new Error("No sequence open.");
    if (a.id && String(seq.sequenceID) !== String(a.id)) throw new Error("The sequence changed. Try again.");
    return seq;
  }
  function ticksAt(seq, t) { var f = fps(seq); return String(Math.round(Math.floor(t * f + 0.001) / f * TPS)); }

  // Track output (the eye on video tracks, mute on audio tracks), as in the timeline.
  N.output = function (a) {
    var seq = needSeq(a), tr = (a.kind === "V" ? seq.videoTracks : seq.audioTracks)[parseInt(a.track, 10)];
    tr.setMute(a.off ? 1 : 0);
    return { ok: true, muted: !!tr.isMuted() };
  };

  // Markers: add at a time (M), remove the one at a time (Opt+M).
  N.marker = function (a) {
    var seq = needSeq(a), t = parseFloat(a.t), f = fps(seq);
    if (a.remove) {
      var m = seq.markers.getFirstMarker(), n = 0;
      while (m) { var nx = seq.markers.getNextMarker(m); if (Math.abs(m.start.seconds - t) < 0.5 / f) { seq.markers.deleteMarker(m); n++; } m = nx; }
      return { ok: true, removed: n, markers: markers(seq) };
    }
    var mk = seq.markers.createMarker(Math.round(t * f) / f);
    return { ok: !!mk, markers: markers(seq) };
  };

  // In / Out (I, O, X, Opt+I/O/X): a.in / a.out in seconds, a.clearIn / a.clearOut.
  N.inout = function (a) {
    var seq = needSeq(a);
    if (a.clearIn) seq.setInPoint("0");
    if (a.clearOut) seq.setOutPoint(String(seq.end));
    if (a["in"] !== undefined) seq.setInPoint(ticksAt(seq, parseFloat(a["in"])));
    if (a.out !== undefined) seq.setOutPoint(ticksAt(seq, parseFloat(a.out)));
    return { ok: true, io: inOut(seq) };
  };

  // Double-click like the timeline: a nest opens at the matching frame, a clip goes to the Source Monitor.
  N.openClip = function (a) {
    var seq = needSeq(a), it = findItem(seq, a.kind, parseInt(a.track, 10), parseFloat(a.s));
    if (!it) return { ok: false, error: "Clip not found." };
    var pi = it.projectItem, t = parseFloat(a.t);
    if (pi && pi.isSequence()) {
      var m = nestMap(), id = m[String(pi.nodeId)];
      if (!id) return { ok: false, error: "Nested sequence not found." };
      var inner = it.inPoint.seconds + (isNaN(t) ? 0 : t - it.start.seconds);
      app.project.openSequence(id);
      var now = seqNow();
      if (now && String(now.sequenceID) === id) now.setPlayerPosition(ticksAt(now, Math.max(0, inner)));
      return { ok: !!now && String(now.sequenceID) === id, nest: true };
    }
    if (!pi) return { ok: false, error: "This clip has no source." };
    app.sourceMonitor.openProjectItem(pi);
    return { ok: true, source: true };
  };

  // Playback (Space, J, K, L) through the QE player: not in Adobe's documented API (used by
  // other panels, see docs/skills.md); speed 1 = play, 0 = stop, negative = reverse.
  N.play = function (a) {
    app.enableQE();
    var q = qe.project.getActiveSequence();
    q.player.play(parseFloat(a.speed) || 0);
    return { ok: true };
  };

  // Read-only probe: what scripting can see of a clip's grade (every effect with every
  // property value, plus the source clip's colour settings). For the selected clips, or all
  // video clips with a.all. Changes nothing. Used to learn how Color mode stores a grade.
  function val(p) {
    var v;
    try { v = p.getValue(); } catch (e) { return "ERR " + e; }
    var s;
    try { s = (v instanceof Array) ? "[" + v.join(",") + "]" : String(v); } catch (e2) { s = "?"; }
    return s.length > 160 ? s.substring(0, 160) + "...(" + s.length + ")" : s;
  }
  N.gradeProbe = function (a) {
    var seq = seqNow();
    if (!seq) return { ok: false, error: "No sequence open." };
    var list = [], t, j;
    if (a && a.all) { for (t = 0; t < seq.videoTracks.numTracks; t++) for (j = 0; j < seq.videoTracks[t].clips.numItems; j++) list.push([t, seq.videoTracks[t].clips[j]]); }
    else { var sel = seq.getSelection(); for (j = 0; j < sel.length; j++) if (String(sel[j].mediaType) === "Video") list.push([-1, sel[j]]); }
    var out = [];
    for (var i = 0; i < list.length && i < 40; i++) {
      var it = list[i][1], c = { name: String(it.name), s: it.start.seconds, fx: [], src: {} };
      try {
        var cs = it.components;
        for (var k = 0; k < cs.numItems; k++) {
          var cm = cs[k], f = { name: String(cm.displayName), match: "", props: [] };
          try { f.match = String(cm.matchName); } catch (eM) {}
          for (var q = 0; q < cm.properties.numItems; q++) {
            var p = cm.properties[q], keyed = false;
            try { keyed = p.isTimeVarying(); } catch (eK) {}
            f.props.push([q, String(p.displayName), val(p), keyed ? 1 : 0]);
          }
          c.fx.push(f);
        }
      } catch (eC) { c.err = String(eC); }
      var pi = it.projectItem, fns = ["getColorSpace", "getOriginalColorSpace", "getEmbeddedLUTID", "getInputLUTID"];
      for (var n = 0; pi && n < fns.length; n++) {
        try {
          var r = pi[fns[n]]();
          if (r && typeof r === "object") { var o = {}; for (var kk in r) { try { o[kk] = String(r[kk]); } catch (eR) {} } r = o; }
          c.src[fns[n]] = r;
        } catch (eF) { c.src[fns[n]] = "n/a"; }
      }
      out.push(c);
    }
    return { ok: true, clips: out, more: list.length > 40 };
  };

  // Camera labels for Color mode's Clip Grid (scripts cannot select there; its label filter
  // can show one label). a.paths: media paths to give label a.label; a.restore: {projectItem
  // nodeId: old label} to put back. Labels are the project item's (ProjectItem.setColorLabel,
  // the only label call in the scripting API). Returns {changed: {nodeId: label before}}.
  N.camLabel = function (a) {
    var seq = seqNow();
    if (!seq) return { ok: false, error: "No sequence open." };
    var want = {}, i, changed = {}, done = {}, n = 0, back = 0;
    for (i = 0; a.paths && i < a.paths.length; i++) want[a.paths[i]] = 1;
    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var cs = seq.videoTracks[t].clips;
      for (var c = 0; c < cs.numItems; c++) {
        var pi = cs[c].projectItem; if (!pi) continue;
        var id = String(pi.nodeId); if (done[id]) continue;
        if (a.restore && a.restore[id] !== undefined) { pi.setColorLabel(parseInt(a.restore[id], 10)); done[id] = 1; back++; continue; }
        var path = ""; try { path = String(pi.getMediaPath()); } catch (eP) {}
        if (path && want[path]) {
          var old = -1; try { old = parseInt(pi.getColorLabel(), 10); } catch (eL) {}
          changed[id] = old; pi.setColorLabel(parseInt(a.label, 10)); done[id] = 1; n++;
        }
      }
    }
    return { ok: true, changed: changed, labelled: n, restored: back };
  };

  // Clear colour (Lee, 21 Dec 2026): take every colour effect off the selected video clips:
  // Color mode's clip grade (it shows to scripts as "Color Mode Effect", AE.ADBE CompoundComponent,
  // read on the Mac Studio 27.0.1), Lumetri Color, and the old colour correctors. Motion, Opacity and
  // other effects stay. Scripting has no documented call to remove one effect, so each one tries
  // the DOM component's remove(), then the QE component's remove() (undocumented), and the clip
  // is read again after: only what is really gone counts. a.dry: count only, change nothing.
  var COLOUR_MATCH = { "AE.ADBE CompoundComponent": 1, "AE.ADBE Lumetri": 1 };
  var COLOUR_NAMES = { "Color Mode Effect": 1, "Lumetri Color": 1, "Fast Color Corrector": 1, "Three-Way Color Corrector": 1,
    "RGB Curves": 1, "Luma Curve": 1, "RGB Color Corrector": 1, "Luma Corrector": 1, "Color Balance": 1, "Color Balance (HLS)": 1,
    "Brightness & Contrast": 1, "Tint": 1, "Leave Color": 1, "Change Color": 1, "Change to Color": 1, "Channel Mixer": 1, "Video Limiter": 1 };
  function isColour(cm) {
    var mn = "", dn = "";
    try { mn = String(cm.matchName); } catch (e) {}
    try { dn = String(cm.displayName); } catch (e1) {}
    return !!(COLOUR_MATCH[mn] || COLOUR_NAMES[dn]);
  }
  function colourNames(it) {
    var out = [];
    try { var cs = it.components; for (var i = 0; i < cs.numItems; i++) if (isColour(cs[i])) out.push(String(cs[i].displayName)); } catch (e) {}
    return out;
  }
  function methods(o) {
    var out = [];
    try { var m = o.reflect.methods; for (var i = 0; i < m.length; i++) out.push(String(m[i].name)); } catch (e) {}
    return out.join(",");
  }
  // The QE clip for a DOM clip: same video track first, then any video track, by start + name (unique only).
  function qeItem(qs, ti, it) {
    var want = String(it.start.ticks), nm = String(it.name), hits = [], t, i;
    function scan(tr) {
      if (!tr) return;
      for (i = 0; i < tr.numItems; i++) { var x = tr.getItemAt(i); if (x && String(x.type) === "Clip" && String(x.start.ticks) === want && String(x.name) === nm) hits.push(x); }
    }
    try { scan(qs.getVideoTrackAt(ti)); } catch (e) {}
    if (hits.length === 1) return hits[0];
    hits = [];
    for (t = 0; t < qs.numVideoTracks; t++) { try { scan(qs.getVideoTrackAt(t)); } catch (e1) {} }
    return hits.length === 1 ? hits[0] : null;
  }
  N.clearColour = function (a) {
    var seq = needSeq(a), sel = null, list = [], i, j;
    try { sel = seq.getSelection(); } catch (e) {}
    var where = {};
    for (var t = 0; t < seq.videoTracks.numTracks; t++) { var cs = seq.videoTracks[t].clips; for (j = 0; j < cs.numItems; j++) where[String(cs[j].nodeId)] = t; }
    for (i = 0; sel && i < sel.length; i++) {
      var ti = where[String(sel[i].nodeId)];
      if (ti === undefined) continue; // audio
      var names = colourNames(sel[i]);
      list.push({ it: sel[i], t: ti, names: names });
    }
    var withFx = 0, fxCount = 0;
    for (i = 0; i < list.length; i++) if (list[i].names.length) { withFx++; fxCount += list[i].names.length; }
    var nowSig = selSig(selection(seq));
    if (a.dry) return { ok: true, clips: list.length, graded: withFx, effects: fxCount, sig: nowSig };
    if (a.expect !== undefined && a.expect !== nowSig) return { ok: false, error: "The selection changed. Click Clear colour again." };
    var qs = null, done = 0, gone = 0, failedClips = [], how = {};
    for (i = 0; i < list.length; i++) {
      var c = list[i]; if (!c.names.length) continue;
      var before = c.names.length;
      // 1. DOM remove() where Premiere has it (bottom up, so indexes stay right)
      try {
        var comps = c.it.components;
        for (j = comps.numItems - 1; j >= 0; j--) if (isColour(comps[j]) && typeof comps[j].remove === "function") { comps[j].remove(); how.dom = 1; }
      } catch (eD) {}
      // 2. QE remove() for what is left
      var left = colourNames(c.it), note = "";
      if (left.length) {
        try {
          if (!qs) { app.enableQE(); qs = qe.project.getActiveSequence(); }
          var qi = qeItem(qs, c.t, c.it);
          if (!qi) note = "QE clip not found";
          else {
            var want = {}, seen = [], hit = 0; for (j = 0; j < left.length; j++) want[left[j]] = 1;
            for (j = qi.numComponents - 1; j >= 0; j--) {
              var qc = qi.getComponentAt(j), qn = "";
              try { qn = String(qc.name); } catch (eN) {}
              seen.push(qn);
              if (!want[qn]) continue;
              hit++;
              if (typeof qc.remove === "function") { qc.remove(); how.qe = 1; }
              else if (!note) note = "no remove() on QE effect (has: " + methods(qc) + ")";
            }
            if (!hit) note = "QE effects are named " + seen.join(", ");
          }
        } catch (eQ) { note = String(eQ); }
        left = colourNames(c.it);
      }
      gone += before - left.length;
      if (!left.length) done++;
      else failedClips.push(String(c.it.name) + ": " + left.join(", ") + " still on" + (note ? " (" + note + ")" : ""));
    }
    return { ok: done > 0 || withFx === 0, clips: list.length, graded: withFx, cleared: done, removed: gone, failed: failedClips, how: how,
      error: done ? "" : (failedClips.length ? "Nothing removed: " + failedClips[0] : "") };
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
