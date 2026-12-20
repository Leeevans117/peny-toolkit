// A small fake Premiere for the Grade Navigator tests: one project with sequences, video and
// audio tracks, clips with project items (labels, media paths, nests, adjustment layers,
// graphics), the playhead, clip selection and openSequence. Works in Node and in a browser.
(function (root) {
  var TPS = 254016000000;
  function time(sec) { return { seconds: sec, ticks: String(Math.round(sec * TPS)) }; }
  function list(arr, key) { var o = arr.slice(); o[key] = arr.length; return o; }
  function make(spec) {
    var log = [], n = 1, seqs = [], allItems = [];
    function clip(c) {
      var it = { name: c.name, nodeId: "n" + (n++), start: time(c.start), end: time(c.end), disabled: !!c.disabled, _sel: false };
      if (c.kind !== "graphic") {
        it.projectItem = { name: c.name, _label: c.label === undefined ? 5 : c.label,
          getColorLabel: function () { return this._label; }, setColorLabel: function (v) { this._label = v; log.push("label " + this.name + " " + v); },
          isSequence: function () { return c.kind === "nest"; },
          getMediaPath: function () { return c.kind === "nest" || c.kind === "matte" ? "" : (c.path || "/media/" + c.name); } };
      }
      it.inPoint = time(c["in"] || 0);
      it.getSpeed = function () { return c.speed || 1; };
      it.isSpeedReversed = function () { return !!c.reversed; };
      it.components = list((c.fx || []).concat(["Opacity", "Motion"]).map(function (n) {
        var props = n === "Lumetri Color" ? [["Exposure", 0.5], ["Input LUT", "CANON LUT"]] : [["Scale", 100]];
        return { displayName: n, matchName: n === "Lumetri Color" ? "AE.ADBE Lumetri" : "AE.ADBE " + n,
          properties: list(props.map(function (pp) { return { displayName: pp[0], getValue: function () { return pp[1]; }, isTimeVarying: function () { return false; } }; }), "numItems") };
      }), "numItems");
      it._link = c.link || null;
      it.getLinkedItems = function () { var out = [it]; if (it._link) allItems.forEach(function (o) { if (o !== it && o._link === it._link) out.push(o); }); return list(out, "numItems"); };
      if (it.projectItem) {
        it.projectItem.nodeId = c.kind === "nest" ? "seqpi-" + c.nest : "pi-" + c.name;
        it.projectItem.isOffline = function () { return !!c.offline; };
        it.projectItem.hasProxy = function () { return !!c.proxy; };
        it.projectItem.getProxyPath = function () { return c.proxy || ""; };
      }
      allItems.push(it);
      it.isAdjustmentLayer = function () { return c.kind === "adjustment"; };
      it.isMGT = function () { return false; };
      it.isSelected = function () { return it._sel; };
      it.setSelected = function (v) { it._sel = !!v; log.push((v ? "select " : "deselect ") + it.name); };
      return it;
    }
    function track(t, i) {
      var tr = { name: t.name || "", _tgt: !!t.targeted, _mute: !!t.muted, clips: list((t.clips || []).map(clip), "numItems"),
        transitions: list((t.transitions || []).map(function (x) { return { start: time(x[0]), end: time(x[1]) }; }), "numItems") };
      tr.isMuted = function () { return tr._mute; };
      tr.setMute = function (v) { tr._mute = !!v; log.push("mute " + v); };
      tr.isTargeted = function () { return tr._tgt; };
      tr.setTargeted = function (v) { tr._tgt = !!v; log.push("target " + v); };
      return tr;
    }
    spec.sequences.forEach(function (s, i) {
      var end = 0;
      s.video.concat(s.audio).forEach(function (t) { (t.clips || []).forEach(function (c) { end = Math.max(end, c.end); }); });
      var q = { name: s.name, sequenceID: String(1000 + i), timebase: String(TPS / (s.fps || 25)), end: String(Math.round(end * TPS)), _pos: 0,
        videoTracks: list(s.video.map(track), "numTracks"), audioTracks: list(s.audio.map(track), "numTracks") };
      [["videoTracks", "Video"], ["audioTracks", "Audio"]].forEach(function (k) { for (var ti = 0; ti < q[k[0]].length; ti++) q[k[0]][ti].clips.forEach(function (c) { c.mediaType = k[1]; }); });
      q.projectItem = { nodeId: "seqpi-" + s.name };
      q._in = 0; q._out = 0; q._markers = [];
      q.getInPointAsTime = function () { return time(q._in); };
      q.getOutPointAsTime = function () { return time(q._out); };
      q.setInPoint = function (ticks) { q._in = parseFloat(ticks) / TPS; log.push("in " + q._in.toFixed(3)); };
      q.setOutPoint = function (ticks) { q._out = parseFloat(ticks) / TPS; log.push("out " + q._out.toFixed(3)); };
      q.markers = {
        get numMarkers() { return q._markers.length; },
        createMarker: function (sec) { var m = { start: time(sec), end: time(sec), name: "", comments: "", getColorByIndex: function () { return 0; } }; q._markers.push(m); q._markers.sort(function (a, b) { return a.start.seconds - b.start.seconds; }); log.push("marker " + sec); return m; },
        getFirstMarker: function () { return q._markers[0] || null; },
        getNextMarker: function (m) { var i = q._markers.indexOf(m); return q._markers[i + 1] || null; },
        deleteMarker: function (m) { q._markers.splice(q._markers.indexOf(m), 1); log.push("delete marker"); }
      };
      q.getPlayerPosition = function () { return time(q._pos); };
      q.setPlayerPosition = function (ticks) { q._pos = parseFloat(ticks) / TPS; log.push("playhead " + q._pos.toFixed(3)); };
      q.getSelection = function () {
        var out = [];
        [q.videoTracks, q.audioTracks].forEach(function (g) { for (var t = 0; t < g.numTracks; t++) for (var c = 0; c < g[t].clips.numItems; c++) if (g[t].clips[c]._sel) out.push(g[t].clips[c]); });
        return out;
      };
      seqs.push(q);
    });
    var played = [];
    var qe = { project: { getActiveSequence: function () { return { player: { play: function (v) { played.push(v); log.push("play " + v); } } }; } } };
    var sourceMonitor = { openProjectItem: function (pi) { log.push("source " + pi.name); } };
    var project = { sequences: list(seqs, "numSequences"), activeSequence: seqs[0],
      openSequence: function (id) { for (var i = 0; i < seqs.length; i++) if (seqs[i].sequenceID === String(id)) { project.activeSequence = seqs[i]; log.push("open " + seqs[i].name); } } };
    return { app: { project: project, sourceMonitor: sourceMonitor, enableQE: function () { return true; } }, qe: qe, played: played, log: log, seqs: seqs, TPS: TPS };
  }
  function demo() {
    return make({ sequences: [
      { name: "Episode 1 GRADE", fps: 25, video: [
        { clips: [ { name: "A001_C003.R3D", start: 0, end: 4, path: "/media/red/A001_C003.R3D", label: 7, fx: ["Lumetri Color"], link: "L1", proxy: "/media/red/Proxies/A001_C003_Proxy.mov" }, { name: "IMG_0101.MP4", start: 4, end: 9.5, path: "/media/canon/IMG_0101.MP4", label: 1, speed: 0.5, "in": 10, link: "L2" },
                   { name: "Still.jpg", start: 9.5, end: 12, path: "/media/still/Still.jpg", label: 10 }, { name: "Nest 1", start: 12, end: 20, kind: "nest", label: 8, nest: "Selects", "in": 1 } ], transitions: [[3.5, 4.5]] },
        { clips: [ { name: "Adjustment Layer", start: 2, end: 6, kind: "adjustment", label: 3 }, { name: "Title", start: 14, end: 17, kind: "graphic" } ] },
        { muted: true, clips: [ { name: "B-roll off", start: 6, end: 8, path: "/media/canon/IMG_0102.MP4", disabled: true, offline: true } ] } ],
        audio: [ { clips: [ { name: "A001_C003.R3D", start: 0, end: 4, path: "/media/red/A001_C003.R3D", link: "L1" }, { name: "IMG_0101.MP4", start: 4, end: 9.5, path: "/media/canon/IMG_0101.MP4", link: "L2" } ] },
                 { clips: [ { name: "Music.wav", start: 0, end: 20, path: "/media/music/Music.wav", label: 13 } ] } ] },
      { name: "Selects", fps: 25, video: [ { clips: [ { name: "S1.MP4", start: 0, end: 3 } ] } ], audio: [] }
    ] });
  }
  var api = { make: make, demo: demo };
  if (typeof module !== "undefined") module.exports = api; else root.FakePremiere = api;
}(this));
