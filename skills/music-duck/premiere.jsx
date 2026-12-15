// Duck music under dialogue, Premiere side. The panel (panel.js) calls this with params.action:
//   "copy"   - Make safe copy unless the active sequence already is a TOOLKIT COPY (as Sound Pass).
//   "range"  - read only: the active sequence's In/Out (T.inOut) for "In to Out only".
//   "tracks" - read only: every audio track's index, name and mute.
//   "scan"   - read only: every audio clip (track, key = "track:startTicks", nodeId, name,
//              start/end, in point, speed, enabled, media file, clip gain from QE). For the
//              tracks in params.detail (the NAT track) also its Volume > Level in sequence time
//              and the media pieces it plays; params.volumes: tracks whose clips' Volume curve is read too (a nested sequence: the clips inside it, one level).
//   "gain"   - on a TOOLKIT COPY: tries to set clip gain to params.target dB through QE
//              staticClipGain on the first clip, reads it back, and only if that took does the
//              same for the rest. Returns every clip's gain before and after and the path used:
//              "gain" (clip gain is now the target) or "volume" (left as it was; the panel puts
//              the difference in Volume). Sound Pass found these writes ignored (23 Oct 2026).
//   "keys"   - on a TOOLKIT COPY: params.clips [{track, nodeId, static: dB | keys: [{t, db}]}]:
//              clears the clip's Volume > Level keyframes, then sets one value or the keys
//              (t in sequence seconds; key time = in point + (t - start) x speed) and reads
//              every one back.
//              With c.range [a, b] (In to Out only) the keys outside it stay as they are and
//              only those strictly inside go; keys marked hold take the clip's value there now.
//   "render" / "queue" / "restore" - on a TOOLKIT COPY (by params.sequenceId when given): the
//              NAT tracks (params.tracks) rendered from params.range {a, b} with every other
//              track muted, so speech is read from what Premiere plays when a source file can't
//              be read (RED .R3D sound, 15 Dec 2026). "render": in Premiere (exportAsMediaDirect),
//              mutes and In/Out put back at once. "queue": Media Encoder; the mutes and In/Out
//              stay until the panel has the file and calls "restore" with details.saved.
//   "probe"  - read only: one clip's Volume > Level keys (test hook, params.track, params.nodeId).
// Volume > Level: value 0.17783 = 0 dB, dB = 20 log10(v) + 15 (Sound Pass, checked by render).
(function () {
  var T = PenyToolkit;

  T.skills["music-duck"] = function (params) {
    var action = params.action || "scan";
    if (action === "copy") return copy();
    var seq = params.sequenceId ? T.findSequenceById(params.sequenceId) : T.activeSequence();
    if (!seq) return T.fail(params.sequenceId ? "The TOOLKIT COPY this run started on is no longer in the project; nothing more was changed." : "No active sequence. Open the sequence first.");
    if (action === "render" || action === "queue" || action === "restore") return natRender(seq, params, action);
    // gain and keys work on the copy in front (QE only sees the active sequence): after a Media
    // Encoder render Lee may be in another sequence, so the run's copy comes back first.
    if (params.sequenceId && (action === "gain" || action === "keys")) {
      var act = T.activeSequence();
      if (!act || String(act.sequenceID) !== String(seq.sequenceID)) { try { app.project.openSequence(String(seq.sequenceID)); } catch (eO) {} }
      act = T.activeSequence();
      if (!act || String(act.sequenceID) !== String(seq.sequenceID)) return T.fail("Could not bring \"" + seq.name + "\" back to the front to change its music. Open it and run again.");
    }
    if (action === "range") { var rg = T.inOut(seq); return T.ok(rg.set ? "In " + T.fmt(rg.a) + ", Out " + T.fmt(rg.b) + "." : "No In or Out marked.", rg); }
    if (action === "tracks") return tracks(seq);
    if (action === "scan") return scan(seq, params);
    if (action === "gain") return gain(seq, params);
    if (action === "keys") return keys(seq, params);
    if (action === "probe") return probe(seq, params);
    return T.fail("Unknown action: " + action);
  };

  // NAT render for speech (see the header). Same mute / In-Out handling as Level Dialogue's.
  function natRender(seq, params, action) {
    if (!T.isToolkitCopy(seq)) return T.fail("Duck music only changes a TOOLKIT COPY; \"" + seq.name + "\" is not one.");
    function prepare() {
      var keep = {}, mutes = [], j, err = null;
      for (j = 0; j < params.tracks.length; j++) keep[params.tracks[j]] = true;
      // Every mute and In/Out read before anything changes, so a failure part way can put them back.
      for (j = 0; j < seq.audioTracks.numTracks; j++) mutes.push(seq.audioTracks[j].isMuted() ? 1 : 0);
      var saved = { mutes: mutes, oin: String(seq.getInPointAsTime().ticks), oout: String(seq.getOutPointAsTime().ticks) };
      try {
        for (j = 0; j < seq.audioTracks.numTracks; j++) seq.audioTracks[j].setMute(keep[j] ? 0 : 1);
      } catch (e0) { err = "could not set track mutes: " + String(e0); }
      if (err) return { saved: saved, seconds: params.range.b - params.range.a, err: err };
      try {
        seq.setInPoint(String(T.ticks(params.range.a))); seq.setOutPoint(String(T.ticks(params.range.b)));
        if (Math.abs(T.sec(seq.getInPointAsTime().ticks) - params.range.a) > 0.05 || Math.abs(T.sec(seq.getOutPointAsTime().ticks) - params.range.b) > 0.05)
          err = "Premiere did not take In/Out " + params.range.a + "-" + params.range.b + " s for the render";
      } catch (e) { err = String(e); }
      return { saved: saved, seconds: params.range.b - params.range.a, err: err };
    }
    function restore(saved) {
      var ok = true, j;
      for (j = 0; j < seq.audioTracks.numTracks && j < saved.mutes.length; j++) {
        seq.audioTracks[j].setMute(saved.mutes[j]);
        if ((seq.audioTracks[j].isMuted() ? 1 : 0) !== saved.mutes[j]) ok = false;
      }
      try { seq.setInPoint(String(saved.oin)); seq.setOutPoint(String(saved.oout)); } catch (e2) {}
      return ok;
    }
    if (action === "restore") {
      if (!params.saved || !params.saved.mutes) return T.fail("Nothing to restore.");
      return restore(params.saved) ? T.ok("Mutes and In/Out put back.") : T.fail("Track mutes were not restored; check the mute buttons.");
    }
    var pr = prepare();
    if (action === "queue") {
      if (pr.err) { restore(pr.saved); return T.fail("Render not queued: " + pr.err, { queued: false, restored: true }); }
      var q = T.queueRender(seq, params.path, params.preset, 1);
      if (!q.ok) { var back = restore(pr.saved); return T.fail(q.error + (back ? "" : " Track mutes were not restored; check the mute buttons."), { queued: false, restored: back }); }
      return T.ok("Queued in Media Encoder.", { queued: true, jobId: q.details.jobId, saved: pr.saved, seconds: pr.seconds });
    }
    var err = pr.err;
    if (!err) { try { seq.exportAsMediaDirect(params.path, params.preset, 1); } catch (e) { err = String(e); } }
    if (!restore(pr.saved)) return T.fail("Track mutes were not restored; check the mute buttons.", { restored: false });
    if (err || !new File(params.path).exists) return T.fail("Render failed: " + (err || "no file"));
    return T.ok("Rendered.", { seconds: pr.seconds });
  }

  function copy() {
    var seq = T.activeSequence();
    if (!seq) return T.fail("No active sequence.");
    if (T.isToolkitCopy(seq)) return T.ok("\"" + seq.name + "\" is already a TOOLKIT COPY; the music is ducked on it.", { copyName: String(seq.name), copyId: String(seq.sequenceID), made: false });
    var file = new File(File($.fileName).parent.parent.fsName + "/make-safe-copy/premiere.jsx");
    if (!file.exists) return T.fail("Make safe copy skill not found at " + file.fsName);
    $.evalFile(file);
    var r = T.skills["make-safe-copy"]({});
    if (!r.ok) return r;
    if (!r.details.copyIsActive) return T.fail("The copy \"" + r.details.copyName + "\" was made but is not the active sequence. Open it and run again.", r.details);
    r.details.made = true;
    return r;
  }

  function tracks(seq) {
    var out = [];
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
      var muted = false;
      try { muted = !!seq.audioTracks[t].isMuted(); } catch (e) {}
      out.push({ index: t, name: String(seq.audioTracks[t].name), muted: muted, clips: seq.audioTracks[t].clips.numItems });
    }
    return T.ok(out.length + " audio track(s).", { sequence: String(seq.name), sequenceId: String(seq.sequenceID), isCopy: T.isToolkitCopy(seq), tracks: out });
  }

  function sequenceForItem(projectItem) {
    if (!projectItem) return null;
    try { if (!projectItem.isSequence()) return null; } catch (e) { return null; }
    var list = T.sequenceList(), id = String(projectItem.nodeId);
    for (var i = 0; i < list.length; i++) {
      try { if (list[i].projectItem && String(list[i].projectItem.nodeId) === id) return list[i]; } catch (e2) {}
    }
    return null;
  }
  function mediaPath(it) {
    try { return it.projectItem ? String(it.projectItem.getMediaPath()) : ""; } catch (e) { return ""; }
  }
  function speedOf(it) {
    var s = 1;
    try { s = Number(it.getSpeed()); } catch (e) {}
    return s > 0 ? s : 1;
  }
  function reversed(it) { try { return !!it.isSpeedReversed(); } catch (e) { return false; } }
  function findComponent(it, name) {
    for (var c = 0; c < it.components.numItems; c++) if (String(it.components[c].displayName) === name) return it.components[c];
    return null;
  }
  function levelParam(it) {
    var v = findComponent(it, "Volume");
    if (!v) return null;
    for (var p = 0; p < v.properties.numItems; p++) if (String(v.properties[p].displayName) === "Level") return v.properties[p];
    return null;
  }
  function toDb(x) { x = Number(x); return x > 0 ? Math.round((20 * Math.log(x) / Math.LN10 + 15) * 1000) / 1000 : -120; }
  function toRaw(db) { return Math.pow(10, (db - 15) / 20); }
  // Volume > Level as [[sequence seconds, dB], ...] (one pair when it is not keyframed).
  function volumeCurve(it) {
    var lv = levelParam(it), start = it.start.seconds, inp = it.inPoint.seconds, sp = speedOf(it);
    if (!lv) return [[start, 0]];
    if (!lv.isTimeVarying()) return [[start, toDb(lv.getValue())]];
    var ks = lv.getKeys(), out = [];
    for (var k = 0; ks && k < ks.length; k++) out.push([start + (ks[k].seconds - inp) / sp, toDb(lv.getValueAtKey(ks[k]))]);
    return out.length ? out : [[start, toDb(lv.getValue())]];
  }
  // Clip gain (dB) through QE, keyed "track:startTicks". Readable; writes are tested in gain().
  function qeItems(seq) {
    var out = {};
    try {
      app.enableQE();
      var qs = qe.project.getActiveSequence();
      if (!qs || String(qs.name) !== String(seq.name)) return out;
      for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var qt = qs.getAudioTrackAt(t);
        for (var i = 0; i < qt.numItems; i++) {
          var qi = qt.getItemAt(i);
          if (qi && String(qi.type) === "Clip") out[t + ":" + qi.start.ticks] = qi;
        }
      }
    } catch (e) {}
    return out;
  }
  function gainOf(qi) {
    if (!qi) return null;
    try { var g = Number(qi.staticClipGain); return isNaN(g) ? null : g; } catch (e) { return null; }
  }
  // What a nested-sequence clip plays: one piece per enabled clip on an unmuted track inside,
  // in outer sequence time (one level; deeper nests and the inner clips' levels are left out).
  function nestedPieces(n, it, notes) {
    var start = it.start.seconds, sp = speedOf(it), w0 = it.inPoint.seconds, w1 = w0 + (it.end.seconds - start) * sp, out = [];
    for (var t = 0; t < n.audioTracks.numTracks; t++) {
      var muted = false;
      try { muted = !!n.audioTracks[t].isMuted(); } catch (e) {}
      if (muted) continue;
      var cl = n.audioTracks[t].clips;
      for (var c = 0; c < cl.numItems; c++) {
        var c2 = cl[c], dis = false;
        try { dis = !!c2.disabled; } catch (e2) {}
        if (dis || c2.end.seconds <= w0 || c2.start.seconds >= w1) continue;
        if (sequenceForItem(c2.projectItem)) { notes.push("nest in a nest left out: " + c2.name); continue; }
        var o0 = Math.max(w0, c2.start.seconds), o1 = Math.min(w1, c2.end.seconds), sp2 = speedOf(c2);
        out.push({ media: mediaPath(c2), "in": c2.inPoint.seconds + (o0 - c2.start.seconds) * sp2, start: start + (o0 - w0) / sp, end: start + (o1 - w0) / sp, speed: sp * sp2 });
      }
    }
    return out;
  }

  function scan(seq, params) {
    var detail = {}, d, items = qeItems(seq), clips = [], notes = [];
    for (d = 0; d < (params.detail || []).length; d++) detail[params.detail[d]] = true;
    var curves = {};
    for (d = 0; d < (params.volumes || []).length; d++) curves[params.volumes[d]] = true;
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
      var cl = seq.audioTracks[t].clips;
      for (var c = 0; c < cl.numItems; c++) {
        var it = cl[c], dis = false, key = t + ":" + it.start.ticks;
        try { dis = !!it.disabled; } catch (e) {}
        var nest = sequenceForItem(it.projectItem), rec = { track: t, key: key, nodeId: String(it.nodeId), name: String(it.name),
          start: it.start.seconds, end: it.end.seconds, inPoint: it.inPoint.seconds, speed: speedOf(it), reversed: reversed(it),
          disabled: dis, media: nest ? "" : mediaPath(it), nested: !!nest, gainDb: gainOf(items[key]) };
        var lv = levelParam(it);
        rec.keyframed = !!(lv && lv.isTimeVarying());
        if (curves[t] && !detail[t]) rec.volume = volumeCurve(it);
        if (detail[t]) {
          rec.volume = volumeCurve(it);
          var n0 = notes.length;
          rec.pieces = nest ? nestedPieces(nest, it, notes)
            : [{ media: rec.media, "in": rec.inPoint, start: rec.start, end: rec.end, speed: rec.speed }];
          // A nest with parts it could not follow (a nest in a nest): its files don't tell the
          // whole story, so the panel renders it from Premiere instead (15 Dec 2026).
          if (nest && notes.length > n0) rec.partial = true;
        }
        clips.push(rec);
      }
    }
    return T.ok(clips.length + " audio clip(s).", { sequence: String(seq.name), sequenceId: String(seq.sequenceID), isCopy: T.isToolkitCopy(seq),
      fps: T.sequenceFps(seq), end: T.sec(seq.end), clips: clips, notes: notes });
  }

  function gain(seq, params) {
    if (!T.isToolkitCopy(seq)) return T.fail("Duck music only changes a TOOLKIT COPY; \"" + seq.name + "\" is not one.");
    var list = params.clips || [], target = Number(params.target), out = [], works = null, test = null;
    for (var i = 0; i < list.length; i++) {
      var key = list[i].key, before = gainOf(qeItems(seq)[key]), rec = { key: key, before: before, after: before, path: "volume" };
      if (before === null) { rec.note = "clip gain unreadable"; out.push(rec); continue; }
      if (Math.abs(before - target) < 0.05) { rec.path = "gain"; rec.note = "already " + target + " dB"; out.push(rec); continue; }
      if (works !== false) {
        var err = null;
        try { qeItems(seq)[key].staticClipGain = target; } catch (e) { err = String(e); }
        var after = gainOf(qeItems(seq)[key]);
        rec.after = after;
        if (after !== null && Math.abs(after - target) < 0.05) { rec.path = "gain"; works = true; }
        else {
          // Not taken. If it moved to something else (other units), put it back.
          if (after !== null && Math.abs(after - before) > 0.05) {
            try { qeItems(seq)[key].staticClipGain = before; } catch (e3) {}
            rec.after = gainOf(qeItems(seq)[key]);
            rec.note = "write moved gain to " + after + " (not " + target + "); put back to " + rec.after;
          } else rec.note = err ? "write refused: " + err : "write ignored (read back " + after + ")";
          if (works === null) { works = false; test = { key: key, before: before, wrote: target, readBack: after, error: err }; }
        }
      }
      out.push(rec);
    }
    return T.ok(works ? "Clip gain set through QE." : "Clip gain left as it is (QE write did not take).", { clips: out, gainWrites: works === true, test: test });
  }

  function itemByNode(seq, track, nodeId) {
    var clips = seq.audioTracks[track].clips;
    for (var c = 0; c < clips.numItems; c++) if (String(clips[c].nodeId) === String(nodeId)) return clips[c];
    return null;
  }

  function keys(seq, params) {
    if (!T.isToolkitCopy(seq)) return T.fail("Duck music only changes a TOOLKIT COPY; \"" + seq.name + "\" is not one.");
    var list = params.clips || [], out = [], failed = 0;
    for (var i = 0; i < list.length; i++) {
      var c = list[i], it = itemByNode(seq, c.track, c.nodeId), rec = { nodeId: c.nodeId, set: 0, bad: [] };
      if (!it) { rec.error = "clip not found"; out.push(rec); failed++; continue; }
      var lv = levelParam(it);
      if (!lv) { rec.error = "no Volume > Level"; out.push(rec); failed++; continue; }
      rec.hadKeys = lv.isTimeVarying();
      var start = it.start.seconds, inp = it.inPoint.seconds, sp = speedOf(it);
      if (c.range) {
        // In to Out only: keys outside c.range (sequence seconds) stay exactly as they are; the
        // ones inside it go, and the plan's keys (which hold the old level on the range's
        // edges) take their place.
        var m0 = inp + (c.range[0] - start) * sp + 1e-4, m1 = inp + (c.range[1] - start) * sp - 1e-4, kept = 0;
        // Edge keys (hold) take the exact value the clip has there now, not the plan's rounded one.
        for (var kh = 0; c.keys && kh < c.keys.length; kh++) if (c.keys[kh].hold) {
          var th = new Time(); th.seconds = inp + (c.keys[kh].t - start) * sp;
          c.keys[kh].raw = Number(lv.isTimeVarying() ? lv.getValueAtTime(th) : lv.getValue());
        }
        if (lv.isTimeVarying()) {
          var old = lv.getKeys();
          for (var ko = 0; old && ko < old.length; ko++) {
            if (old[ko].seconds > m0 && old[ko].seconds < m1) lv.removeKey(old[ko]); else kept++;
          }
        } else lv.setTimeVarying(true);
        rec.kept = kept;
      } else if (lv.isTimeVarying()) lv.setTimeVarying(false);
      if (c.keys && c.keys.length) {
        if (!lv.isTimeVarying()) lv.setTimeVarying(true);
        for (var k = 0; k < c.keys.length; k++) {
          var tm = new Time(); tm.seconds = inp + (c.keys[k].t - start) * sp;
          var v = c.keys[k].raw !== undefined ? c.keys[k].raw : toRaw(c.keys[k].db);
          lv.addKey(tm);
          lv.setValueAtKey(tm, v, true);
          var got = Number(lv.getValueAtKey(tm));
          if (Math.abs(got - v) > 1e-4) rec.bad.push({ t: c.keys[k].t, want: c.keys[k].db, got: toDb(got) }); else rec.set++;
        }
        var all = lv.getKeys();
        rec.keysNow = all ? all.length : 0;
      } else {
        var sv = toRaw(Number(c["static"]));
        lv.setValue(sv, true);
        var g2 = Number(lv.getValue());
        if (lv.isTimeVarying() || Math.abs(g2 - sv) > 1e-4) rec.bad.push({ want: c["static"], got: toDb(g2), keyframed: lv.isTimeVarying() }); else rec.set = 1;
        rec.keysNow = 0;
      }
      if (rec.bad.length) failed++;
      out.push(rec);
    }
    var r = failed ? T.fail(failed + " clip(s) did not take their Volume.", { clips: out }) : T.ok(list.length + " clip(s) set and read back.", { clips: out });
    return r;
  }

  function probe(seq, params) {
    var it = itemByNode(seq, Number(params.track), params.nodeId);
    if (!it) return T.fail("Clip not found.");
    return T.ok("Volume of " + it.name, { volume: volumeCurve(it), keyframed: !!(levelParam(it) && levelParam(it).isTimeVarying()) });
  }
})();
