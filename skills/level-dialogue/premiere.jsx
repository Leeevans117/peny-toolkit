// Level Dialogue, Premiere side (ES3). Only ever changes a TOOLKIT COPY.
PenyToolkit.skills["level-dialogue"] = function (params) {
  var T = PenyToolkit, seq = T.activeSequence();
  var PREFIX = "Level Dialogue: ";
  // params.sequenceId (Lee, 12 Dec: renders in Media Encoder, so he can work in another
  // sequence meanwhile): every step after the scan acts on the TOOLKIT COPY the run started
  // on, found by its id, never on whatever sequence is in front.
  if (params.sequenceId && params.action !== "copy" && params.action !== "range") {
    seq = T.findSequenceById(params.sequenceId);
    if (!seq) return T.fail("The TOOLKIT COPY this run started on is no longer in the project; nothing more was changed.");
  }
  // Brings the locked sequence back to the front: QE (clip gain reads, Amplify) only sees the
  // sequence in front. -> true when it is in front.
  function front() {
    var a = T.activeSequence();
    if (a && String(a.sequenceID) === String(seq.sequenceID)) return true;
    try { app.project.openSequence(String(seq.sequenceID)); } catch (e) {}
    a = T.activeSequence();
    return !!(a && String(a.sequenceID) === String(seq.sequenceID));
  }
  if (params.action === "front") {
    if (!seq) return T.fail("No active sequence.");
    return front() ? T.ok("TOOLKIT COPY in front.", { name: String(seq.name), sequenceId: String(seq.sequenceID) })
      : T.fail("Could not bring " + seq.name + " back to the front. Open it and run again.");
  }

  if (params.action === "copy") {
    if (!seq) return T.fail("No active sequence.");
    if (T.isToolkitCopy(seq)) return T.ok("Already a TOOLKIT COPY.", { name: String(seq.name) });
    $.evalFile(new File(File($.fileName).parent.parent.fsName + "/make-safe-copy/premiere.jsx"));
    var r = T.skills["make-safe-copy"]({});
    if (r.ok && !r.details.copyIsActive) return T.fail("The copy was made but is not open. Open it and run again.", r.details);
    return r;
  }
  if (!seq) return T.fail("No active sequence.");
  // Read only: In/Out for "In to Out only", checked before the copy is made.
  if (params.action === "range") { var rg = T.inOut(seq); return T.ok(rg.set ? "In/Out marked." : "No In or Out marked.", rg); }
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
  // Adds an audio effect (Amplify, Hard Limiter) through QE, matched by track and start ticks (as Sound Pass).
  function addAmp(track, item) { return addFx(track, item, AMP); }
  // QE track numbers can differ from the DOM's (20 Dec 2026): T.qeAudioItem falls back to an
  // index of every QE audio track, built once per run. qeMoved notes where clips were found.
  var qeIndex = null, qeMoved = {};
  function qeFind(qs, track, item) {
    var r = T.qeAudioItem(qs, track, item, null);
    if (r.item) return r;
    if (!qeIndex) qeIndex = T.qeAudioIndex(qs, seq.audioTracks.numTracks);
    r = T.qeAudioItem(qs, track, item, qeIndex);
    if (r.item && r.moved) qeMoved["A" + (track + 1)] = "QE " + (r.track + 1);
    return r;
  }
  function movedNote() {
    var a = [];
    for (var k in qeMoved) if (qeMoved.hasOwnProperty(k)) a.push(k + " is " + qeMoved[k]);
    return a.length ? " QE track numbers differ: " + a.join(", ") + "." : "";
  }
  function addFx(track, item, name) {
    try { app.enableQE(); } catch (e) { return "QE not available"; }
    var qs = qe.project.getActiveSequence();
    if (!qs || String(qs.name) !== String(seq.name)) return "QE active sequence is not " + seq.name;
    var fx = qe.project.getAudioEffectByName(name);
    if (!fx) return "QE has no audio effect named " + name;
    var r = qeFind(qs, track, item);
    if (!r.item) return r.error;
    r.item.addAudioEffect(fx);
    return null;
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
  // Dialogue limiter (Lee, 14 Dec 2026): one Hard Limiter of ours on a clip whose loud words would
  // pass the ceiling once its speech is at the target. Input Boost 0, Maximum Amplitude at the
  // ceiling, so it only takes those words down. Values as Sound Pass / Master for YouTube measured
  // by render: Input Boost dB = (v - 2/3) x 150, Maximum Amplitude dB = (v - 1) x 100; property 0
  // is Bypass. Added with QE after the clip's other effects, so after our Amplify.
  var HL = "Hard Limiter";
  function hls(it) {
    var out = [];
    for (var i = 0; i < it.components.numItems; i++) if (String(it.components[i].displayName) === HL) out.push(it.components[i]);
    return out;
  }
  function hlProp(comp, name) {
    for (var i = 0; i < comp.properties.numItems; i++) if (String(comp.properties[i].displayName) === name) return comp.properties[i];
    return null;
  }
  function hlInfo(comp) {
    var mx = hlProp(comp, "Maximum Amplitude"), bo = hlProp(comp, "Input Boost");
    try {
      return { max: mx ? Math.round((Number(mx.getValue()) - 1) * 100 * 100) / 100 : null, boost: bo ? Math.round((Number(bo.getValue()) - 2 / 3) * 150 * 100) / 100 : null,
        bypass: comp.properties.numItems ? !!comp.properties[0].getValue() : null };
    } catch (e) { return { max: null, boost: null, bypass: null }; }
  }
  // Our limiter (index-th Hard Limiter on the clip, or a new one when index < 0) at maxDb.
  // -> {index, max, added, after: true when it comes after every Amplify} or {error}
  // boostDb: its Input Boost, the boost for clips too quiet for Volume's +15 dB (0 if none).
  function setLimiter(track, id, index, maxDb, boostDb) {
    var it = byNode(track, id);
    if (!it) return { error: "clip not found" };
    var list = hls(it), comp = index >= 0 && index < list.length ? list[index] : null, added = false;
    if (!comp) {
      var before = list.length, err = addFx(track, it, HL);
      it = byNode(track, id);
      list = it ? hls(it) : [];
      if (list.length !== before + 1) return { error: err || HL + " did not appear" };
      comp = list[list.length - 1]; index = list.length - 1; added = true;
    }
    var bo = hlProp(comp, "Input Boost"), mx = hlProp(comp, "Maximum Amplitude");
    if (!bo || !mx) return { error: HL + " has no Input Boost / Maximum Amplitude", index: index };
    var wantB = 2 / 3 + (boostDb || 0) / 150, wantM = 1 + maxDb / 100;
    if (bo.isTimeVarying()) bo.setTimeVarying(false);
    if (mx.isTimeVarying()) mx.setTimeVarying(false);
    bo.setValue(wantB, true); mx.setValue(wantM, true);
    try { comp.properties[0].setValue(false, true); } catch (e1) {}
    if (Math.abs(bo.getValue() - wantB) > 1e-3 || Math.abs(mx.getValue() - wantM) > 1e-3)
      return { error: HL + " did not read back (Input Boost " + hlInfo(comp).boost + " dB, Maximum Amplitude " + hlInfo(comp).max + " dB)", index: index };
    // Where it sits: after every Amplify on the clip, or a later Amplify would boost past it.
    // (Component objects are counted, not compared: Premiere may hand out a new one each read.)
    var last = -1, at = -1, seen = 0;
    it = byNode(track, id);
    for (var i = 0; i < it.components.numItems; i++) {
      var n = String(it.components[i].displayName);
      if (n === AMP) last = i;
      if (n === HL) { if (seen === index) at = i; seen++; }
    }
    var info = hlInfo(comp);
    return { index: index, max: info.max, boost: info.boost, added: added, after: at > last };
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
    // Clips QE does not show at their DOM track number: look them up across QE tracks.
    for (var m = 0; m < tracks.length; m++) {
      var tm = tracks[m];
      if (tm >= seq.audioTracks.numTracks) continue;
      var cl = seq.audioTracks[tm].clips;
      for (var j = 0; j < cl.numItems; j++) {
        var key = tm + ":" + cl[j].start.ticks;
        if (out[key] !== undefined) continue;
        try { var r = qeFind(qs, tm, cl[j]); if (r.item) out[key] = Number(r.item.staticClipGain); } catch (e3) {}
      }
    }
    return out;
  }

  if ((params.action === "scan" || params.action === "apply") && params.sequenceId && !front())
    return T.fail("Could not bring " + seq.name + " back to the front for this step (Premiere only edits effects on the sequence in front). Open it and run again.");

  if (params.action === "scan") {
    var clips = [], noGain = 0, muted = [], g = gains(params.tracks);
    for (var n = 0; n < params.tracks.length; n++) {
      var t = params.tracks[n];
      if (t >= seq.audioTracks.numTracks) continue;
      var tr = seq.audioTracks[t];
      // The combined button's one dialogue box can hold the NAT track (it drives the music dips):
      // it is not levelled (14 Dec 2026).
      if (params.skipNat && /NAT/.test(String(tr.name))) continue;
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
        var am = amps(it), ad = [], hl = hls(it), hd = [];
        for (var y = 0; y < am.length; y++) ad.push(ampDbOf(am[y]));
        for (var z = 0; z < hl.length; z++) hd.push(hlInfo(hl[z]));
        // Source media: pieces of one take (same source, side by side) are levelled together.
        var src = null;
        try { if (it.projectItem) src = String(it.projectItem.nodeId); } catch (e2) { src = null; }
        clips.push({ track: t, id: String(it.nodeId), ticks: String(it.start.ticks), a: it.start.seconds, b: it.end.seconds, maxv: max, keyed: keyed,
          gain: gk === undefined ? null : gk, amps: ad, hls: hd, src: src });
      }
    }
    return T.ok(clips.length + " clip(s)." + movedNote(), { clips: clips, noGain: noGain, muted: muted, name: String(seq.name), sequenceId: String(seq.sequenceID), tracks: seq.audioTracks.numTracks, qeMoved: qeMoved });
  }

  // Mutes every track not in params.tracks and marks In/Out for the render. -> {saved: {mutes,
  // oin, oout}, seconds: length to be rendered, err}
  function prepare() {
    var keep = {}, mutes = [], j, err = null;
    for (j = 0; j < params.tracks.length; j++) keep[params.tracks[j]] = true;
    for (j = 0; j < seq.audioTracks.numTracks; j++) {
      mutes.push(seq.audioTracks[j].isMuted() ? 1 : 0);
      seq.audioTracks[j].setMute(keep[j] ? 0 : 1);
    }
    // In/Out saved and put back in ticks (setInPoint takes ticks; the seconds getInPoint gives
    // put them back near 0 before 12 Dec).
    var saved = { mutes: mutes, oin: String(seq.getInPointAsTime().ticks), oout: String(seq.getOutPointAsTime().ticks) }, secs = 0;
    try {
      // params.range {a, b}: only In to Out is rendered (the wav starts at a).
      if (params.range) { seq.setInPoint(String(T.ticks(params.range.a))); seq.setOutPoint(String(T.ticks(params.range.b))); }
      else { seq.setInPoint("0"); seq.setOutPoint(String(seq.end)); }
      if (params.range && (Math.abs(T.sec(seq.getInPointAsTime().ticks) - params.range.a) > 0.05 || Math.abs(T.sec(seq.getOutPointAsTime().ticks) - params.range.b) > 0.05))
        err = "Premiere did not take In/Out " + params.range.a + "-" + params.range.b + " s for the render";
      secs = params.range ? params.range.b - params.range.a : T.sec(seq.end);
    } catch (e) { err = String(e); }
    return { saved: saved, seconds: secs, err: err };
  }
  // Puts the mutes and In/Out back. -> true when every mute reads back as it was.
  function restore(saved) {
    var ok = true, j;
    for (j = 0; j < seq.audioTracks.numTracks && j < saved.mutes.length; j++) {
      seq.audioTracks[j].setMute(saved.mutes[j]);
      if ((seq.audioTracks[j].isMuted() ? 1 : 0) !== saved.mutes[j]) ok = false;
    }
    try { seq.setInPoint(String(saved.oin)); seq.setOutPoint(String(saved.oout)); } catch (e2) {}
    return ok;
  }

  if (params.action === "render") {
    var pr = prepare(), err = pr.err;
    if (!err) { try { seq.exportAsMediaDirect(params.path, params.preset, 1); } catch (e) { err = String(e); } }
    if (!restore(pr.saved)) return T.fail("Track mutes were not restored; check the mute buttons.");
    if (err || !new File(params.path).exists) return T.fail("Render failed: " + err);
    return T.ok("Rendered.", { seconds: pr.seconds });
  }
  // Media Encoder: "queue" mutes, marks In/Out and queues In to Out (workArea 1); the mutes and
  // In/Out stay until the panel has the file and calls "restore" with details.saved.
  // details.queued false: Media Encoder would not take it and everything is already put back.
  if (params.action === "queue") {
    var pq = prepare();
    if (pq.err) { restore(pq.saved); return T.fail("Render not queued: " + pq.err, { queued: false }); }
    var q = T.queueRender(seq, params.path, params.preset, 1);
    if (!q.ok) { var back = restore(pq.saved); return T.fail(q.error + (back ? "" : " Track mutes were not restored; check the mute buttons."), { queued: false, restored: back }); }
    return T.ok("Queued in Media Encoder.", { queued: true, jobId: q.details.jobId, saved: pq.saved, seconds: pq.seconds });
  }
  if (params.action === "restore") {
    if (!params.saved || !params.saved.mutes) return T.fail("Nothing to restore.");
    return restore(params.saved) ? T.ok("Mutes and In/Out put back.") : T.fail("Track mutes were not restored; check the mute buttons.");
  }

  // clips: [{track, id, delta, keys: [[seconds into clip, dB]], hl?: {index, boost, max}, ampZero?}]
  // Existing keyframes all move by delta, so rides and fades keep their shape. hl sets our Hard
  // Limiter (index: which Hard Limiter on the clip is ours, -1 to add one): Input Boost = boost dB
  // (past Volume's +15 dB), Maximum Amplitude = max dBFS. ampZero: an old Amplify of ours, to 0 dB.
  // Volume baseline 0 dB (Lee, 14 Dec 2026 23:30: "the channel volume to have a nice baseline of
  // 0DB then alter from there"): each listed clip's Volume keys are cleared and its Level set to
  // 0 dB on the copy before it is measured. clips: [{track, id}] -> {done, bad}
  // What a clip holds now (Lee, 16 Dec 2026: a run's clips are read back at its end, so one whose
  // Volume or Hard Limiter is not what was set shows as a red marker). -> {states: [{track, id,
  // found, vol (dB: the value, or the highest key), keyed, hls: [{max, boost, bypass}]}]}
  if (params.action === "state") {
    var st = [];
    for (var sc = 0; sc < params.clips.length; sc++) {
      var sp = params.clips[sc], si = byNode(sp.track, sp.id), sl = si ? volume(si) : null, rec = { track: sp.track, id: sp.id, found: !!sl };
      if (sl) {
        var sk = sl.isTimeVarying() ? sl.getKeys() : null, sv = -999;
        rec.keyed = !!(sk && sk.length);
        if (rec.keyed) { for (var sx = 0; sx < sk.length; sx++) { var kv = sl.getValueAtKey(sk[sx]); if (kv > 0) sv = Math.max(sv, toDb(kv)); } }
        else if (sl.getValue() > 0) sv = toDb(sl.getValue());
        rec.vol = Math.round(sv * 100) / 100;
        var sh = hls(si); rec.hls = [];
        for (var sy = 0; sy < sh.length; sy++) rec.hls.push(hlInfo(sh[sy]));
      }
      st.push(rec);
    }
    return T.ok(st.length + " clip(s) read.", { states: st });
  }

  if (params.action === "flatten") {
    var fb = [], fd = 0, zero = Math.pow(10, -15 / 20);
    for (var fc = 0; fc < params.clips.length; fc++) {
      var fi = byNode(params.clips[fc].track, params.clips[fc].id), fl = fi ? volume(fi) : null;
      if (!fl) { fb.push(params.clips[fc].id + " not found"); continue; }
      if (fl.isTimeVarying()) fl.setTimeVarying(false);
      fl.setValue(zero, true);
      if (fl.isTimeVarying() || Math.abs(fl.getValue() - zero) > 1e-4) fb.push(params.clips[fc].id + " did not read back"); else fd++;
    }
    return fb.length ? T.fail(fb.length + " clip(s) kept their Volume.", { done: fd, bad: fb }) : T.ok(fd + " clip(s) at Volume 0 dB.", { done: fd });
  }

  if (params.action === "apply") {
    var bad = [], done = 0, zeros = [], limits = [];
    for (var c = 0; c < params.clips.length; c++) {
      var p = params.clips[c];
      if (typeof p.ampZero === "number" && p.ampZero >= 0) {
        var z = setBoost(p.track, p.id, p.ampZero, 0);
        z.id = p.id; z.track = p.track; zeros.push(z);
      }
      if (p.hl) {
        var li = setLimiter(p.track, p.id, p.hl.index, p.hl.max, p.hl.boost);
        li.id = p.id; li.track = p.track; limits.push(li);
        if (li.error) { bad.push(p.id + " Hard Limiter: " + li.error); continue; }
      }
      var item = byNode(p.track, p.id), level = item ? volume(item) : null;
      if (!level) { bad.push(p.id + " not found"); continue; }
      var f = Math.pow(10, p.delta / 20), ok = true, want, tm;
      if (p.range) { if (edge(item, level, p, f)) done++; else bad.push(p.id + " did not read back"); continue; }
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
    return bad.length ? T.fail(bad.length + " clip(s) did not take the change." + movedNote(), { bad: bad, zeros: zeros, limits: limits, qeMoved: qeMoved }) : T.ok(done + " clip(s) changed and read back." + movedNote(), { zeros: zeros, limits: limits, qeMoved: qeMoved });
  }

  // In to Out only, a clip crossing In or Out: p.range [a, b] in sequence seconds. Outside it
  // the Volume stays exactly as it is: keys there are kept, a key on each edge inside the clip
  // holds the level it has now, and inside the new level (p.keys, seconds into the clip, or the
  // old level x f) follows after a straight line of up to 0.5 s. -> true when all read back.
  function edge(item, level, p, f) {
    var start = item.start.seconds, inp = item.inPoint.seconds, m0 = inp + (p.range[0] - start), m1 = inp + (p.range[1] - start);
    var atLo = p.range[0] > start + 1e-3, atHi = p.range[1] < item.end.seconds - 0.05, B = Math.min(0.5, (m1 - m0) / 4), i;
    var tv = level.isTimeVarying() && level.getKeys() && level.getKeys().length > 0;
    function at(m) { var x = new Time(); x.seconds = m; return x; }
    function old(m) { return Number(tv ? level.getValueAtTime(at(m)) : level.getValue()); }
    var nk = [];
    if (p.keys && p.keys.length) for (i = 0; i < p.keys.length; i++) nk.push([inp + p.keys[i][0], Math.pow(10, (p.keys[i][1] - 15) / 20)]);
    function nv(m) {
      if (!nk.length) return Math.min(1, old(m) * f);
      if (m <= nk[0][0]) return nk[0][1];
      for (var j = 1; j < nk.length; j++) if (m <= nk[j][0]) {
        var d0 = toDb(nk[j - 1][1]), d1 = toDb(nk[j][1]);
        return Math.pow(10, (d0 + (d1 - d0) * (m - nk[j - 1][0]) / (nk[j][0] - nk[j - 1][0]) - 15) / 20);
      }
      return nk[nk.length - 1][1];
    }
    function same(a, b) { return Math.abs(toDb(a) - toDb(b)) < 0.05; }
    var pts = [], a2 = m0, b2 = m1;
    if (atLo) { pts.push([m0, old(m0)]); if (!same(old(m0), nv(m0))) { a2 = m0 + B; pts.push([a2, nv(a2)]); } } else pts.push([m0, nv(m0)]);
    if (atHi && !same(old(m1), nv(m1))) b2 = m1 - B;
    var mids = [];
    if (nk.length) { for (i = 0; i < nk.length; i++) mids.push(nk[i][0]); }
    else if (tv) { var ok0 = level.getKeys(); for (i = 0; i < ok0.length; i++) mids.push(ok0[i].seconds); }
    for (i = 0; i < mids.length; i++) if (mids[i] > a2 + 1e-3 && mids[i] < b2 - 1e-3) pts.push([mids[i], nv(mids[i])]);
    if (atHi) { if (b2 < m1) pts.push([b2, nv(b2)]); pts.push([m1, old(m1)]); } else pts.push([m1, nv(m1)]);
    // Everything is read from the old curve before any key moves.
    if (tv) {
      var ks = level.getKeys();
      for (i = 0; i < ks.length; i++) if (ks[i].seconds > m0 + 1e-4 && ks[i].seconds < m1 - 1e-4) level.removeKey(ks[i]);
    } else if (!level.isTimeVarying()) level.setTimeVarying(true);
    var good = true;
    for (i = 0; i < pts.length; i++) {
      var x = at(pts[i][0]);
      level.addKey(x); level.setValueAtKey(x, pts[i][1], true);
      if (Math.abs(level.getValueAtKey(x) - pts[i][1]) > 1e-4) good = false;
    }
    return good;
  }

  // Our markers only (name starts "Level Dialogue: "). remove: names to clear; add: [{t, kind, note}]
  if (params.action === "markers") {
    var mc = seq.markers, m = mc.getFirstMarker(), old = [], z;
    while (m) {
      // params.within [a, b]: In to Out only, our markers outside it stay.
      var inside = !params.within || (m.start.seconds >= params.within[0] - 1e-3 && m.start.seconds <= params.within[1] + 1e-3);
      for (z = 0; inside && z < params.remove.length; z++) if (String(m.name) === PREFIX + params.remove[z]) { old.push(m); break; }
      m = mc.getNextMarker(m);
    }
    for (z = 0; z < old.length; z++) mc.deleteMarker(old[z]);
    var wrong = 0;
    for (z = 0; z < params.add.length; z++) {
      var s = params.add[z], mk = mc.createMarker(s.t);
      mk.name = PREFIX + s.kind; mk.comments = s.note;
      try { mk.setColorByIndex(s.kind === "needs gain" || s.kind === "not as set" ? 1 : 4); } catch (e3) {}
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
