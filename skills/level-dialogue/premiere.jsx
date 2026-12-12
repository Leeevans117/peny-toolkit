// Level Dialogue, Premiere side (ES3). Only ever changes a TOOLKIT COPY.
PenyToolkit.skills["level-dialogue"] = function (params) {
  var T = PenyToolkit, seq = T.activeSequence();
  var PREFIX = "Level Dialogue: ";

  if (params.action === "copy") {
    if (!seq) return T.fail("No active sequence.");
    if (T.isToolkitCopy(seq)) return T.ok("Already a TOOLKIT COPY.", { name: String(seq.name) });
    $.evalFile(new File(File($.fileName).parent.parent.fsName + "/make-safe-copy/premiere.jsx"));
    var r = T.skills["make-safe-copy"]({});
    if (r.ok && !r.details.copyIsActive) return T.fail("The copy was made but is not open. Open it and run again.", r.details);
    return r;
  }
  if (!seq) return T.fail("No active sequence.");
  if (!T.isToolkitCopy(seq)) return T.fail("Level Dialogue only works on a TOOLKIT COPY.");

  function volume(it) {
    for (var i = 0; i < it.components.numItems; i++) {
      var c = it.components[i];
      if (String(c.displayName) !== "Volume") continue;
      for (var j = 0; j < c.properties.numItems; j++) if (String(c.properties[j].displayName) === "Level") return c.properties[j];
    }
    return null;
  }
  function toDb(v) { return 20 * Math.log(v) / Math.LN10 + 15; }
  // Boost for clips too quiet for Volume's +15 dB: an Amplify effect on the clip. Its Left /
  // Right sliders (stereo; Gain on mono): 0.6667 = 0 dB, 144 dB per unit (Sound Pass renders,
  // 4 Nov 2026). QE adds it at the end of the clip's effects; no script call reorders effects.
  var AMP = "Amplify";
  function ampValue(db) { return 2 / 3 + db / 144; }
  function ampDb(v) { return Math.round((Number(v) - 2 / 3) * 144 * 100) / 100; }
  function amps(it) {
    var out = [];
    for (var i = 0; i < it.components.numItems; i++) if (String(it.components[i].displayName) === AMP) out.push(it.components[i]);
    return out;
  }
  function ampProps(comp) {
    var out = [], names = ["Left", "Right", "Gain"];
    for (var i = 0; i < comp.properties.numItems; i++) {
      var n = String(comp.properties[i].displayName);
      for (var j = 0; j < names.length; j++) if (n === names[j]) out.push(comp.properties[i]);
    }
    return out;
  }
  function ampDbOf(comp) {
    var ps = ampProps(comp);
    if (!ps.length) return null;
    return ps[0].isTimeVarying() ? null : ampDb(ps[0].getValue());
  }
  // Adds an Amplify through QE, matched by track and start ticks (as Sound Pass).
  function addAmp(track, item) {
    try { app.enableQE(); } catch (e0) { return "QE not available"; }
    var qs = qe.project.getActiveSequence();
    if (!qs || String(qs.name) !== String(seq.name)) return "QE active sequence is not " + seq.name;
    var fx = qe.project.getAudioEffectByName(AMP);
    if (!fx) return "QE has no audio effect named " + AMP;
    var qt = qs.getAudioTrackAt(track), want = String(item.start.ticks);
    for (var i = 0; i < qt.numItems; i++) {
      var qi = qt.getItemAt(i);
      if (qi && String(qi.type) === "Clip" && String(qi.start.ticks) === want) { qi.addAudioEffect(fx); return null; }
    }
    return "QE item not found";
  }
  // Sets our Amplify (the index-th Amplify on the clip, or a new one when index < 0) to db and
  // reads it back. -> {index, db} or {error}
  function setBoost(track, id, index, db) {
    var it = byNode(track, id);
    if (!it) return { error: "clip not found" };
    var list = amps(it), comp = index >= 0 && index < list.length ? list[index] : null, added = false;
    if (!comp) {
      var before = list.length, err = addAmp(track, it);
      it = byNode(track, id);
      list = it ? amps(it) : [];
      if (list.length !== before + 1) return { error: err || AMP + " did not appear" };
      comp = list[list.length - 1]; index = list.length - 1; added = true;
    }
    var ps = ampProps(comp), want = ampValue(db);
    if (!ps.length) return { error: AMP + " has no Left/Right/Gain slider" };
    for (var k = 0; k < ps.length; k++) {
      if (ps[k].isTimeVarying()) ps[k].setTimeVarying(false);
      ps[k].setValue(want, true);
      if (Math.abs(ps[k].getValue() - want) > 1e-3) return { error: AMP + " did not read back (" + ampDb(ps[k].getValue()) + " dB)", index: index };
    }
    return { index: index, db: ampDb(ps[0].getValue()), added: added, last: index === amps(byNode(track, id)).length - 1 };
  }
  function byNode(track, id) {
    var c = seq.audioTracks[track].clips;
    for (var i = 0; i < c.numItems; i++) if (String(c[i].nodeId) === String(id)) return c[i];
    return null;
  }
  // Audio Gain per clip (read only, through QE). QE can throw on single items, so each is guarded.
  function gains(tracks) {
    var out = {}, qs = null;
    try { app.enableQE(); qs = qe.project.getActiveSequence(); } catch (e) {}
    if (!qs || String(qs.name) !== String(seq.name)) return out;
    for (var n = 0; n < tracks.length; n++) {
      var t = tracks[n], qt = null, count = 0;
      try { qt = qs.getAudioTrackAt(t); count = qt.numItems; } catch (e1) { continue; }
      for (var i = 0; i < count; i++) {
        try {
          var q = qt.getItemAt(i);
          if (q && String(q.type) === "Clip") out[t + ":" + q.start.ticks] = Number(q.staticClipGain);
        } catch (e2) {}
      }
    }
    return out;
  }

  if (params.action === "scan") {
    var clips = [], noGain = 0, muted = [], g = gains(params.tracks);
    for (var n = 0; n < params.tracks.length; n++) {
      var t = params.tracks[n];
      if (t >= seq.audioTracks.numTracks) continue;
      var tr = seq.audioTracks[t];
      if (tr.isMuted()) muted.push("A" + (t + 1)); // still levelled: mutes are often just for monitoring
      for (var i = 0; i < tr.clips.numItems; i++) {
        var it = tr.clips[i];
        if (it.disabled) continue;
        var lv = volume(it);
        if (!lv) continue;
        var max = -999, keyed = lv.isTimeVarying() ? true : false;
        var k = keyed ? lv.getKeys() : null;
        if (!k || !k.length) keyed = false; // Premiere can report keyframing on with no keyframes
        if (keyed) {
          for (var x = 0; x < k.length; x++) { var v = lv.getValueAtKey(k[x]); if (v > 0) max = Math.max(max, toDb(v)); }
        } else if (lv.getValue() > 0) max = toDb(lv.getValue());
        if (max < -900) continue;
        var gk = g[t + ":" + it.start.ticks];
        if (gk === undefined) noGain++;
        var am = amps(it), ad = [];
        for (var y = 0; y < am.length; y++) ad.push(ampDbOf(am[y]));
        clips.push({ track: t, id: String(it.nodeId), ticks: String(it.start.ticks), a: it.start.seconds, b: it.end.seconds, maxv: max, keyed: keyed,
          gain: gk === undefined ? null : gk, amps: ad });
      }
    }
    return T.ok(clips.length + " clip(s).", { clips: clips, noGain: noGain, muted: muted, name: String(seq.name), sequenceId: String(seq.sequenceID), tracks: seq.audioTracks.numTracks });
  }

  if (params.action === "render") {
    var keep = {}, saved = [], j;
    for (j = 0; j < params.tracks.length; j++) keep[params.tracks[j]] = true;
    for (j = 0; j < seq.audioTracks.numTracks; j++) {
      saved.push(seq.audioTracks[j].isMuted() ? 1 : 0);
      seq.audioTracks[j].setMute(keep[j] ? 0 : 1);
    }
    var oin = seq.getInPoint(), oout = seq.getOutPoint(), err = null;
    try {
      seq.setInPoint("0"); seq.setOutPoint(String(seq.end));
      seq.exportAsMediaDirect(params.path, params.preset, 1);
    } catch (e) { err = String(e); }
    var restored = true;
    for (j = 0; j < seq.audioTracks.numTracks; j++) {
      seq.audioTracks[j].setMute(saved[j]);
      if ((seq.audioTracks[j].isMuted() ? 1 : 0) !== saved[j]) restored = false;
    }
    try { seq.setInPoint(String(oin)); seq.setOutPoint(String(oout)); } catch (e2) {}
    if (!restored) return T.fail("Track mutes were not restored; check the mute buttons.");
    if (err || !new File(params.path).exists) return T.fail("Render failed: " + err);
    return T.ok("Rendered.");
  }

  // clips: [{track, id, delta, keys: [[seconds into clip, dB]], boost?: {db, index}}]
  // Existing keyframes all move by delta, so rides and fades keep their shape. boost sets our
  // Amplify (index: which Amplify on the clip is ours, -1 to add one) before the Volume change.
  if (params.action === "apply") {
    var bad = [], done = 0, boosts = [];
    for (var c = 0; c < params.clips.length; c++) {
      var p = params.clips[c];
      if (p.boost) {
        var bo = setBoost(p.track, p.id, p.boost.index, p.boost.db);
        bo.id = p.id; bo.track = p.track; boosts.push(bo);
        if (bo.error) { bad.push(p.id + " boost: " + bo.error); continue; }
      }
      var item = byNode(p.track, p.id), level = item ? volume(item) : null;
      if (!level) { bad.push(p.id + " not found"); continue; }
      var f = Math.pow(10, p.delta / 20), ok = true, want, tm;
      if (level.isTimeVarying()) {
        var have = level.getKeys();
        if (!have || !have.length) level.setTimeVarying(false);
      }
      if (p.keys && p.keys.length && !level.isTimeVarying()) {
        level.setTimeVarying(true);
        for (var q = 0; q < p.keys.length; q++) {
          tm = new Time(); tm.seconds = item.inPoint.seconds + p.keys[q][0];
          want = Math.pow(10, (p.keys[q][1] - 15) / 20);
          level.addKey(tm); level.setValueAtKey(tm, want, true);
          if (Math.abs(level.getValueAtKey(tm) - want) > 1e-4) ok = false;
        }
      } else if (level.isTimeVarying()) {
        var keys = level.getKeys(), vals = [], y;
        for (y = 0; y < keys.length; y++) vals.push(level.getValueAtKey(keys[y]));
        for (y = 0; y < keys.length; y++) {
          want = Math.min(1, vals[y] * f);
          level.setValueAtKey(keys[y], want, true);
          if (Math.abs(level.getValueAtKey(keys[y]) - want) > 1e-4) ok = false;
        }
        if (level.getKeys().length !== keys.length) ok = false;
      } else {
        want = Math.min(1, level.getValue() * f);
        level.setValue(want, true);
        if (Math.abs(level.getValue() - want) > 1e-4) ok = false;
      }
      if (ok) done++; else bad.push(p.id + " did not read back");
    }
    return bad.length ? T.fail(bad.length + " clip(s) did not take the change.", { bad: bad, boosts: boosts }) : T.ok(done + " clip(s) changed and read back.", { boosts: boosts });
  }

  // Our markers only (name starts "Level Dialogue: "). remove: names to clear; add: [{t, kind, note}]
  if (params.action === "markers") {
    var mc = seq.markers, m = mc.getFirstMarker(), old = [], z;
    while (m) {
      for (z = 0; z < params.remove.length; z++) if (String(m.name) === PREFIX + params.remove[z]) { old.push(m); break; }
      m = mc.getNextMarker(m);
    }
    for (z = 0; z < old.length; z++) mc.deleteMarker(old[z]);
    var wrong = 0;
    for (z = 0; z < params.add.length; z++) {
      var s = params.add[z], mk = mc.createMarker(s.t);
      mk.name = PREFIX + s.kind; mk.comments = s.note;
      try { mk.setColorByIndex(s.kind === "needs gain" ? 1 : 4); } catch (e3) {}
      if (String(mk.name) !== PREFIX + s.kind) wrong++;
    }
    return wrong ? T.fail(wrong + " marker(s) did not read back.") : T.ok(params.add.length + " marker(s).");
  }
  if (params.action === "marked") {
    var list = [], mm = seq.markers.getFirstMarker();
    while (mm) {
      if (String(mm.name) === PREFIX + "needs gain") list.push({ t: mm.start.seconds, note: String(mm.comments) });
      mm = seq.markers.getNextMarker(mm);
    }
    return T.ok(list.length + " marker(s).", { markers: list });
  }
  return T.fail("Unknown action " + params.action);
};
