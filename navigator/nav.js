/* Peny Grade Navigator, panel side. Lee, 17 Dec 2026 (after aescripts' Grade Navigator);
 * 18 Dec 2026: laid out and driven like Premiere's own Timeline panel (Lee: "replicate the
 * timeline controls and UI", "select all ... everything you can do in a normal timeline",
 * select and navigate only, no editing).
 * Premiere 27's Color mode hides the timeline; this panel docks under the Program Monitor.
 * - Selection tool (V): click a clip = select it and move the playhead there; Shift-click
 *   adds/removes; drag on empty space = box select (Shift adds); click empty = deselect.
 *   Track Select Forward (A) / Backward (Shift+A): every clip from the click on; Shift-click
 *   with them = that track only. Cmd+A select all, Cmd+Shift+A deselect all.
 * - Ruler: click or drag to move the playhead. Up/Down previous/next edit, Left/Right one
 *   frame (Shift: five), Home/End.
 * - Zoom: = / - (around the playhead), \ fit, Alt or Cmd + scroll, zoom bar with handles.
 *   + / - (with or without Shift, keypad too) zoom as well. Track height: drag a track's
 *   bottom edge, Alt+scroll on its header, Alt + plus / minus for all tracks. Scroll moves along (or up/down when the tracks do not fit).
 * - Track header: eye = hide the track in the navigator only; V1/A1 box = Premiere's track
 *   targeting (blue when targeted).
 * - Show buttons hide clip types; colour by label (as Premiere), type or camera; sequence list.
 * Loaded by navigator/index.html with require and ROOT; exposes window.PenyNav {start, stop}. */
var fs = require("fs"), path = require("path"), os = require("os");
var camera = require(path.join(ROOT, "core", "camera.js"));
var CAMERA_CACHE = path.join(os.homedir(), ".peny-toolkit", "selects-cameras.json"); // shared with Selects Setup

var POLL_MS = 250, FULL_MS = 10000, RULER = 22, MIN_H = 18, MAX_H = 160;
var TYPES = [
  { id: "video", label: "Video", c: "#4d7fd0" }, { id: "still", label: "Stills", c: "#2aa29e" },
  { id: "graphic", label: "Graphics", c: "#d0569a" }, { id: "adjustment", label: "Adjust", c: "#8f6fd6" },
  { id: "nest", label: "Nests", c: "#d98a35" }, { id: "audio", label: "Audio", c: "#3f9a5a" }
];
// Premiere's default label names in Preferences > Labels order (getColorLabel index);
// colours approximate the defaults (Lee's own label colours are not readable by script).
var LABELS = [["Violet", "#a38ad3"], ["Iris", "#6a7ee6"], ["Caribbean", "#29d0a7"], ["Lavender", "#e48ee8"], ["Cerulean", "#2a9cd6"],
  ["Forest", "#4f9a3c"], ["Rose", "#e64f83"], ["Mango", "#f3a93a"], ["Purple", "#8c4bc6"], ["Blue", "#2f5fe0"], ["Teal", "#2aa29e"],
  ["Magenta", "#e03ccb"], ["Tan", "#c4a27a"], ["Green", "#4fc24a"], ["Brown", "#8a5a2f"], ["Yellow", "#e7d23a"]];
var CAM_COLOURS = ["#4d7fd0", "#e0884a", "#3fb27f", "#d0569a", "#c9b33c", "#8f6fd6", "#2aa2c9", "#c75a4a", "#7fae3c", "#b07cc6"];
var BLUE = "#2d8ceb";

var $ = function (id) { return document.getElementById(id); };
var cv = $("cv"), ctx = cv.getContext("2d");
var state = {
  snap: null, pos: 0, sig: "", selSig: "", sel: {}, busy: false, lastFull: 0, fullMs: 0, cams: {}, camBusy: false,
  view: { start: 0, pps: 0 }, vScroll: 0, contentH: 0, fitted: false, layout: [], drag: null, tool: "select"
};
var prefs = (function () { try { return JSON.parse(localStorage.getItem("penyNav") || "{}"); } catch (e) { return {}; } }());
prefs.colour = prefs.colour || "label";
prefs.hideTypes = prefs.hideTypes || {};
prefs.hideTracks = prefs.hideTracks || {}; // per sequence id: { "V2": true }
prefs.heights = prefs.heights || {};       // { base: px, "V1": px }
function savePrefs() { try { localStorage.setItem("penyNav", JSON.stringify(prefs)); } catch (e) {} }

var listeners = [], timers = [];
function on(el, ev, fn, opt) { el.addEventListener(ev, fn, opt); listeners.push([el, ev, fn, opt]); }

// ---- Premiere calls (one at a time) ----
function host(name, args) {
  var s = "(function(){var N=$.global.PenyToolkit&&$.global.PenyToolkit.nav;if(!N)return '{\"ok\":false,\"error\":\"nav.jsx not loaded\"}';return N.call(" +
    JSON.stringify(name) + "," + JSON.stringify(args || {}).replace(/</g, "\\u003c") + ");}())";
  return new Promise(function (resolve) {
    window.__adobe_cep__.evalScript(s, function (r) {
      try { resolve(JSON.parse(r)); } catch (e) { resolve({ ok: false, error: String(r) }); }
    });
  });
}
function call(name, args) {
  if (state.busy) return Promise.resolve(null);
  state.busy = true;
  return host(name, args).then(function (r) { state.busy = false; return r; }, function () { state.busy = false; return null; });
}
// User actions wait for a running poll instead of being dropped.
function act(name, args) {
  return new Promise(function (resolve) {
    (function tryNow() { if (state.busy) return setTimeout(tryNow, 30); call(name, args).then(resolve); }());
  });
}
function msg(t) { $("msg").textContent = t || ""; }
function selSig(ids) { return ids.length + ":" + (ids[0] || "") + ":" + (ids[ids.length - 1] || ""); }
function setSel(ids) { state.sel = {}; (ids || []).forEach(function (id) { state.sel[id] = 1; }); state.selSig = selSig(ids || []); }

// ---- Reading the sequence ----
function full() {
  var t0 = Date.now();
  return call("snapshot").then(function (r) {
    if (!r) return;
    state.fullMs = Date.now() - t0; state.lastFull = Date.now();
    if (!r.ok) { msg(r.error); return; }
    var changedSeq = !state.snap || state.snap.id !== r.id;
    state.snap = r; state.sig = r.sig; state.pos = r.pos || 0; setSel(r.sel);
    if (changedSeq) { state.fitted = false; state.vScroll = 0; }
    drawSeqList();
    if (prefs.colour === "camera") readCameras();
    draw();
  });
}
function poll() {
  if (document.hidden) return;
  call("poll").then(function (r) {
    if (!r || !r.ok) return;
    if (r.none) { if (state.snap && !state.snap.none) full(); return; }
    var stale = !state.snap || r.id !== state.snap.id || r.sig !== state.sig || r.sel !== state.selSig;
    if (!stale && state.fullMs < 1500 && Date.now() - state.lastFull > FULL_MS) stale = true; // trims, labels
    if (r.pos !== state.pos) { state.pos = r.pos; follow(); }
    if (stale) full(); else draw();
  });
}
function readCameras() {
  if (state.camBusy || !state.snap || state.snap.none) return;
  var list = [], seen = {};
  state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { if (c.p && !seen[c.p] && state.cams[c.p] === undefined) { seen[c.p] = 1; list.push({ path: c.p }); } }); });
  if (!list.length) return;
  state.camBusy = true;
  camera.detect(list, { cacheFile: CAMERA_CACHE, status: msg }).then(function (done) {
    done.forEach(function (c) { state.cams[c.path] = c.camera || ""; });
    state.camBusy = false; msg(""); draw();
  }, function (e) { state.camBusy = false; msg("Cameras: " + e.message); });
}

// ---- Layout: tracks ----
function trackKey(tr) { return tr.k + (tr.i + 1); }
function hiddenTracks() { var id = state.snap && state.snap.id; return (id && prefs.hideTracks[id]) || {}; }
function shownTracks() {
  var s = state.snap; if (!s || s.none) return [];
  var out = s.video.slice().reverse();
  if (!prefs.hideTypes.audio) out = out.concat(s.audio);
  return out;
}
function baseHeight(rows) {
  if (prefs.heights.base) return prefs.heights.base;
  var avail = cv.clientHeight - RULER - 6;
  return Math.max(MIN_H + 4, Math.min(48, Math.floor(avail / Math.max(1, rows.length))));
}
function trackHeight(tr, base) { return prefs.heights[trackKey(tr)] || base; }
function layout() {
  var rows = shownTracks(), base = baseHeight(rows), y = 0;
  var gap = state.snap && state.snap.audio.length && !prefs.hideTypes.audio ? 6 : 0;
  state.layout = rows.map(function (tr) {
    if (tr.k === "A" && tr.i === 0) y += gap;
    var h = trackHeight(tr, base), row = { tr: tr, top: y, h: h, hidden: !!hiddenTracks()[trackKey(tr)] };
    y += h; return row;
  });
  state.contentH = y;
  var viewH = cv.clientHeight - RULER;
  state.vScroll = Math.max(0, Math.min(state.vScroll, state.contentH - viewH));
  state.layout.forEach(function (r) { r.y = RULER + r.top - state.vScroll; });
}
function setHeight(key, h) {
  h = Math.max(MIN_H, Math.min(MAX_H, Math.round(h)));
  if (key === "base") { prefs.heights = { base: h }; } else prefs.heights[key] = h;
  savePrefs(); draw();
}
function allHeights(dir) {
  var rows = shownTracks(), base = baseHeight(rows);
  setHeight("base", base * (dir > 0 ? 1.25 : 0.8));
}

// ---- Layout: time ----
function x2t(x) { return state.view.start + x / state.view.pps; }
function t2x(t) { return (t - state.view.start) * state.view.pps; }
function fitPps() { return Math.max(0.0001, (cv.clientWidth - 8) / Math.max(1, state.snap.end)); }
function maxPps() { return (state.snap.fps || 25) * 60; } // one frame = 60 px
function fit() {
  var s = state.snap; if (!s || s.none) return;
  state.view.pps = fitPps(); state.view.start = 0; state.fitted = true;
}
function clampView() {
  var s = state.snap, vis = cv.clientWidth / state.view.pps;
  state.view.start = Math.max(0, Math.min(state.view.start, Math.max(0, s.end - vis * 0.5)));
}
function zoomAt(k, t, x) {
  var s = state.snap; if (!s || s.none) return;
  state.view.pps = Math.max(fitPps() * 0.5, Math.min(maxPps(), state.view.pps * k));
  state.view.start = Math.max(0, t - x / state.view.pps);
  clampView(); state.fitted = true; draw();
}
// = / - zoom around the playhead when it is on screen, else around the middle (as Premiere).
function zoomKey(k) {
  var w = cv.clientWidth, px = t2x(state.pos);
  if (px >= 0 && px <= w) zoomAt(k, state.pos, px); else zoomAt(k, x2t(w / 2), w / 2);
}
function follow() {
  if (!state.snap || state.drag) return;
  var w = cv.clientWidth, x = t2x(state.pos);
  if (x < 0 || x > w) { state.view.start = Math.max(0, state.pos - (w * 0.1) / state.view.pps); clampView(); }
}

// ---- Clip helpers ----
function typeShown(c) { return !prefs.hideTypes[c.t]; }
function colourOf(c) {
  if (prefs.colour === "label") return c.l >= 0 && LABELS[c.l] ? LABELS[c.l][1] : "#6a6a6a";
  if (prefs.colour === "camera" && c.t !== "audio") {
    var cam = state.cams[c.p];
    if (!cam) return "#6a6a6a";
    return CAM_COLOURS[camerasInUse().indexOf(cam) % CAM_COLOURS.length];
  }
  for (var i = 0; i < TYPES.length; i++) if (TYPES[i].id === c.t) return TYPES[i].c;
  return "#6a6a6a";
}
function camerasInUse() {
  var names = [];
  if (!state.snap || state.snap.none) return names;
  state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { var n = state.cams[c.p]; if (n && names.indexOf(n) < 0) names.push(n); }); });
  return names.sort();
}
// Video clips the navigator steps through: shown tracks, shown types.
function stepClips() {
  var hid = hiddenTracks(), out = [];
  if (!state.snap || state.snap.none) return out;
  state.snap.video.forEach(function (tr) {
    if (hid[trackKey(tr)]) return;
    tr.clips.forEach(function (c) { if (typeShown(c)) out.push({ tr: tr, c: c }); });
  });
  return out;
}
function topAt(t) {
  var best = null;
  stepClips().forEach(function (x) { if (x.c.s <= t + 1e-6 && t < x.c.e - 1e-6 && !x.c.d && (!best || x.tr.i > best.tr.i)) best = x; });
  return best;
}
function frame() { return 1 / ((state.snap && state.snap.fps) || 25); }
// Up/Down: previous/next edit point (clip starts and ends) on the shown video tracks.
function step(dir) {
  var s = state.snap; if (!s || s.none) return;
  var half = frame() / 2, pts = [];
  stepClips().forEach(function (x) { if (!x.c.d) { pts.push(x.c.s); pts.push(x.c.e); } });
  pts.sort(function (a, b) { return a - b; });
  var t = null, i;
  if (dir > 0) { for (i = 0; i < pts.length; i++) if (pts[i] > state.pos + half && pts[i] < s.end - half) { t = pts[i]; break; } }
  else { for (i = pts.length - 1; i >= 0; i--) if (pts[i] < state.pos - half) { t = pts[i]; break; } }
  if (t === null) { msg(dir > 0 ? "Last edit." : "First edit."); return; }
  goTo(t, topAt(t));
}
function nudge(frames) { if (!state.snap || state.snap.none) return; movePlayhead(Math.max(0, Math.min(state.snap.end, state.pos + frames * frame()))); }
function movePlayhead(t) {
  state.pos = t; follow(); draw();
  return act("go", { id: state.snap.id, t: t }).then(function (r) { if (r && r.ok) { state.pos = r.pos; draw(); } else if (r) msg(r.error); });
}
// Click on a clip with the selection tool: playhead there, that clip the only one selected.
function goTo(t, hit) {
  var args = { id: state.snap.id, t: t };
  if (hit) { args.kind = hit.tr.k; args.track = hit.tr.i; args.s = hit.c.s; }
  state.pos = t; follow();
  if (hit) setSel([hit.c.id]);
  draw();
  return act("go", args).then(function (r) {
    if (!r || !r.ok) { msg(r ? r.error : "Premiere did not answer."); return; }
    state.pos = r.pos; msg(hit && !r.selected ? hit.c.n + " (Premiere did not select it)" : "");
    if (hit) refreshSel();
    draw();
  });
}
function select(args) {
  args.id = state.snap.id;
  return act("select", args).then(function (r) {
    if (!r || !r.ok) { msg(r ? r.error : "Premiere did not answer."); return; }
    setSel(r.sel); msg(r.sel.length ? r.sel.length + " selected" : ""); draw();
  });
}
function refreshSel() { return act("select", { id: state.snap.id, items: [], mode: "add" }).then(function (r) { if (r && r.ok) { setSel(r.sel); draw(); } }); }
function itemArg(x) { return { kind: x.tr.k, track: x.tr.i, s: x.c.s }; }
function target(args) {
  return act("target", args).then(function (r) {
    if (!r || !r.ok) { msg(r ? r.error : "Premiere did not answer."); return; }
    r.tracks.forEach(function (t) {
      var list = t.k === "V" ? state.snap.video : state.snap.audio;
      if (list[t.i]) list[t.i].targeted = t.targeted;
    });
    draw();
  });
}
function rowAt(y) {
  for (var i = 0; i < state.layout.length; i++) { var r = state.layout[i]; if (y >= r.y && y < r.y + r.h) return r; }
  return null;
}
function hitTest(x, y) {
  var row = rowAt(y), t = x2t(x);
  if (!row || row.hidden) return null;
  for (var j = 0; j < row.tr.clips.length; j++) {
    var c = row.tr.clips[j];
    if (typeShown(c) && c.s <= t && t < c.e) return { tr: row.tr, c: c };
  }
  return null;
}
function clipsInBox(x0, y0, x1, y1) {
  var a = x2t(Math.min(x0, x1)), b = x2t(Math.max(x0, x1)), top = Math.min(y0, y1), bot = Math.max(y0, y1), out = [];
  state.layout.forEach(function (row) {
    if (row.hidden || row.y + row.h <= top || row.y >= bot) return;
    row.tr.clips.forEach(function (c) { if (typeShown(c) && c.e > a && c.s < b) out.push({ tr: row.tr, c: c }); });
  });
  return out;
}

// ---- Drawing ----
function tc(t, f) {
  f = Math.round(f || 25);
  var fr = Math.round(t * f), ff = fr % f, s = Math.floor(fr / f);
  function p(n) { return (n < 10 ? "0" : "") + n; }
  return p(Math.floor(s / 3600)) + ":" + p(Math.floor(s / 60) % 60) + ":" + p(s % 60) + ":" + p(ff);
}
function rr(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
function lighten(hex, k) {
  var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  r = Math.round(r + (255 - r) * k); g = Math.round(g + (255 - g) * k); b = Math.round(b + (255 - b) * k);
  return "rgb(" + r + "," + g + "," + b + ")";
}
function drawRuler(w, s) {
  ctx.fillStyle = "#232323"; ctx.fillRect(0, 0, w, RULER);
  ctx.fillStyle = "#111"; ctx.fillRect(0, RULER - 1, w, 1);
  var f = s.fps || 25, steps = [1 / f, 2 / f, 5 / f, 10 / f, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  var major = steps.filter(function (v) { return v * state.view.pps >= 90; })[0] || 3600;
  var minor = steps.filter(function (v) { return v * state.view.pps >= 9; })[0] || major;
  var t0 = Math.floor(x2t(0) / minor) * minor, t1 = x2t(w);
  ctx.fillStyle = "#555";
  for (var t = t0; t < t1; t += minor) ctx.fillRect(Math.round(t2x(t)) + 0.5, RULER - 5, 1, 4);
  ctx.font = "10px Menlo, monospace"; ctx.textBaseline = "top";
  for (t = Math.floor(x2t(0) / major) * major; t < t1; t += major) {
    var rx = Math.round(t2x(t)) + 0.5;
    ctx.fillStyle = "#777"; ctx.fillRect(rx, RULER - 10, 1, 9);
    ctx.fillStyle = "#9a9a9a"; ctx.fillText(tc(t, f), rx + 3, 3);
  }
}
function draw() {
  var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#1d1d1d"; ctx.fillRect(0, 0, w, h);
  var s = state.snap;
  if (!s || s.none) {
    ctx.fillStyle = "#6c6c6c"; ctx.font = "12px -apple-system, sans-serif"; ctx.textBaseline = "alphabetic";
    ctx.fillText(s ? "No sequence open." : "Reading Premiere…", 10, 40); state.layout = []; drawHeads(); drawZoom(); return;
  }
  if (!state.fitted || !state.view.pps) fit();
  layout(); drawHeads();
  ctx.save(); ctx.beginPath(); ctx.rect(0, RULER, w, h - RULER); ctx.clip();
  state.layout.forEach(function (row) {
    if (row.y + row.h < RULER || row.y > h) return;
    ctx.fillStyle = row.tr.k === "V" ? "#1f1f1f" : "#1b1b1b";
    ctx.fillRect(0, row.y, w, row.h);
    ctx.fillStyle = "#151515"; ctx.fillRect(0, row.y + row.h - 1, w, 1);
    if (row.hidden) return;
    var dimTrack = row.tr.muted;
    row.tr.clips.forEach(function (c) {
      if (!typeShown(c)) return;
      var x0 = t2x(c.s), x1 = t2x(c.e);
      if (x1 < 0 || x0 > w) return;
      var cx = Math.max(-4, x0), cw = Math.min(w + 4, x1) - cx, sel = !!state.sel[c.id], col = colourOf(c);
      ctx.globalAlpha = c.d || dimTrack ? 0.4 : 1;
      rr(cx + 0.5, row.y + 1.5, Math.max(1, cw - 1), row.h - 4, 2);
      ctx.fillStyle = sel ? lighten(col, 0.45) : col; ctx.fill();
      ctx.strokeStyle = sel ? "#fff" : "rgba(0,0,0,0.6)"; ctx.lineWidth = 1; ctx.stroke();
      ctx.globalAlpha = 1;
      if (cw > 30 && row.h >= 16) {
        ctx.save(); ctx.beginPath(); ctx.rect(cx + 3, row.y, cw - 6, row.h); ctx.clip();
        ctx.font = "10px -apple-system, sans-serif"; ctx.textBaseline = "top";
        ctx.fillStyle = sel ? "#111" : "rgba(0,0,0,0.85)";
        ctx.fillText((c.t === "nest" ? "⧉ " : "") + c.n, Math.max(cx, 0) + 4, row.y + 4);
        ctx.restore();
      }
    });
  });
  if (state.drag && state.drag.box) {
    var d = state.drag;
    ctx.fillStyle = "rgba(45,140,235,0.15)"; ctx.strokeStyle = BLUE; ctx.lineWidth = 1;
    ctx.fillRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    ctx.strokeRect(Math.min(d.x0, d.x1) + 0.5, Math.min(d.y0, d.y1) + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
  }
  ctx.restore();
  drawRuler(w, s);
  // playhead: blue line with the head on the ruler
  var px = Math.round(t2x(state.pos)) + 0.5;
  if (px > -8 && px < w + 8) {
    ctx.fillStyle = BLUE; ctx.fillRect(px - 0.5, RULER - 2, 1, h);
    ctx.beginPath(); ctx.moveTo(px - 6, 4); ctx.lineTo(px + 6, 4); ctx.lineTo(px + 6, 12); ctx.lineTo(px, RULER - 2); ctx.lineTo(px - 6, 12); ctx.closePath(); ctx.fill();
  }
  var cur = topAt(state.pos);
  $("tc").textContent = tc(state.pos, s.fps);
  $("tc").title = cur ? cur.c.n : "";
  drawZoom(); drawLegend();
}
var EYE = '<svg width="13" height="9" viewBox="0 0 13 9" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 4.5C2.6 1.8 4.4.8 6.5.8s3.9 1 5.5 3.7C10.4 7.2 8.6 8.2 6.5 8.2S2.6 7.2 1 4.5z"/><circle cx="6.5" cy="4.5" r="1.6"/></svg>';
var EYE_OFF = '<svg width="13" height="9" viewBox="0 0 13 9" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 4.5C2.6 1.8 4.4.8 6.5.8s3.9 1 5.5 3.7C10.4 7.2 8.6 8.2 6.5 8.2S2.6 7.2 1 4.5z"/><path d="M1.5 8.3l10-7.6"/></svg>';
var SPK = '<svg width="11" height="10" viewBox="0 0 11 10" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 3.5h2l3-2.5v8l-3-2.5H1z"/><path d="M8 3c.8.6.8 3.4 0 4M9.5 1.8c1.6 1.4 1.6 5 0 6.4"/></svg>';
var SPK_OFF = '<svg width="11" height="10" viewBox="0 0 11 10" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 3.5h2l3-2.5v8l-3-2.5H1z"/><path d="M7.5 3l3 4M10.5 3l-3 4"/></svg>';
function drawHeads() {
  var el = $("heads"), html = "";
  state.layout.forEach(function (row) {
    var k = trackKey(row.tr), y = row.y - RULER, a = row.tr.k === "A";
    var cls = "th" + (a ? " a" : "") + (row.hidden ? " hid" : "") + (row.tr.muted ? " muted" : "") + (row.h < 22 ? " small" : "") + (row.h < 14 ? " tiny" : "");
    var tgt = row.tr.targeted ? ' style="background:' + BLUE + ';border-color:' + BLUE + ';color:#fff"' : "";
    html += '<div class="' + cls + '" data-k="' + k + '" style="top:' + y + "px;height:" + row.h + 'px">' +
      '<span class="eye" data-act="hide" title="' + (row.hidden ? "Show " : "Hide ") + k + ' in the navigator (Premiere is not changed)">' + (a ? (row.hidden ? SPK_OFF : SPK) : (row.hidden ? EYE_OFF : EYE)) + "</span>" +
      '<span class="nm" data-act="target"' + tgt + ' title="Track targeting: click to toggle ' + k + ' in Premiere' + (row.tr.muted ? " (track output is off in Premiere)" : "") + '">' + k + "</span>" +
      '<span class="tn">' + (row.tr.name !== k ? row.tr.name.replace(/[<&]/g, "") : "") + "</span>" +
      '<div class="grip" data-act="grip" title="Drag to change the height of ' + k + '"></div></div>';
  });
  if (el.innerHTML !== html) el.innerHTML = html;
}
function drawZoom() {
  var s = state.snap, th = $("zthumb"), trk = $("ztrack");
  if (!s || s.none || !state.view.pps) { th.style.left = "0px"; th.style.width = "100%"; return; }
  var W = trk.clientWidth, vis = cv.clientWidth / state.view.pps, total = Math.max(s.end, state.view.start + vis);
  th.style.left = (state.view.start / total * W) + "px";
  th.style.width = Math.max(22, Math.min(W, vis / total * W)) + "px";
}
function drawLegend() {
  var items = [];
  if (prefs.colour === "type") items = TYPES.filter(function (t) { return !prefs.hideTypes[t.id]; }).map(function (t) { return [t.label, t.c]; });
  else if (prefs.colour === "camera") items = camerasInUse().map(function (n, i) { return [n, CAM_COLOURS[i % CAM_COLOURS.length]]; });
  else {
    var used = {};
    if (state.snap && !state.snap.none) state.snap.video.concat(state.snap.audio).forEach(function (tr) { tr.clips.forEach(function (c) { if (c.l >= 0) used[c.l] = 1; }); });
    items = LABELS.filter(function (l, i) { return used[i]; });
  }
  var html = items.map(function (it) { return '<span style="--c:' + it[1] + '">' + it[0].replace(/[<&]/g, "") + "</span>"; }).join("");
  if ($("legend").innerHTML !== html) $("legend").innerHTML = html;
}
function drawSeqList() {
  var s = state.snap, sel = $("seq"), html = "";
  (s.seqs || []).forEach(function (q) {
    html += '<option value="' + q.id + '"' + (q.id === s.id ? " selected" : "") + ">" + q.name.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</option>";
  });
  if (s.none) html = '<option value="">(no sequence open)</option>' + html;
  if (sel.getAttribute("data-html") !== html) { sel.innerHTML = html; sel.setAttribute("data-html", html); }
  sel.value = s.none ? "" : s.id;
}
var TOOLS = [["select", "V", "Selection tool (V)"], ["forward", "A", "Track Select Forward (A): clips from the click on; Shift-click = that track only"],
  ["backward", "⇧A", "Track Select Backward (Shift+A): clips up to the click; Shift-click = that track only"]];
function drawButtons() {
  Array.prototype.forEach.call(document.querySelectorAll("[data-colour]"), function (b) { b.classList.toggle("on", b.getAttribute("data-colour") === prefs.colour); });
  $("types").innerHTML = '<span class="lbl">Show</span>' + TYPES.map(function (t) {
    return '<button data-type="' + t.id + '" class="' + (prefs.hideTypes[t.id] ? "off" : "") + '" title="Show or hide ' + t.label.toLowerCase() + ' clips">' + t.label + "</button>";
  }).join("");
  $("tools").innerHTML = TOOLS.map(function (t) { return '<button data-tool="' + t[0] + '" class="' + (state.tool === t[0] ? "on" : "") + '" title="' + t[2] + '">' + t[1] + "</button>"; }).join("");
  cv.style.cursor = state.tool === "select" ? "default" : "e-resize";
}
function setTool(t) { state.tool = t; drawButtons(); }

// ---- Input ----
function canvasXY(e) { var r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function wire() {
  on($("prev"), "click", function () { step(-1); });
  on($("next"), "click", function () { step(1); });
  on($("zin"), "click", function () { zoomKey(1.6); });
  on($("zout"), "click", function () { zoomKey(1 / 1.6); });
  on($("zfit"), "click", function () { fit(); draw(); });
  on($("refresh"), "click", function () { state.cams = {}; full(); });
  on($("selall"), "click", function () { select({ all: true }); });
  on($("selnone"), "click", function () { select({ none: true }); });
  on($("tgtall"), "click", function () { target({ all: true, on: true }); });
  on($("tgtnone"), "click", function () { target({ all: true, on: false }); });
  on($("seq"), "change", function (e) {
    var id = e.target.value; if (!id) return;
    msg("Opening…");
    act("open", { id: id }).then(function (r) { msg(r && r.ok ? "" : (r && r.error) || "Premiere did not open it."); full(); });
  });
  on($("bar"), "click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    if (b.hasAttribute("data-colour")) { prefs.colour = b.getAttribute("data-colour"); savePrefs(); drawButtons(); if (prefs.colour === "camera") readCameras(); draw(); }
    if (b.hasAttribute("data-type")) { var t = b.getAttribute("data-type"); prefs.hideTypes[t] = !prefs.hideTypes[t]; savePrefs(); drawButtons(); draw(); }
    if (b.hasAttribute("data-tool")) setTool(b.getAttribute("data-tool"));
  });
  // Track headers: eye (navigator only), targeting box, height grip, Alt+scroll height.
  on($("heads"), "mousedown", function (e) {
    var d = e.target.closest(".th"); if (!d || !state.snap) return;
    var k = d.getAttribute("data-k"), a = e.target.closest("[data-act]"), what = a && a.getAttribute("data-act");
    var row = state.layout.filter(function (r) { return trackKey(r.tr) === k; })[0];
    if (what === "grip") { state.drag = { grip: k, y0: e.clientY, h0: row.h }; e.preventDefault(); return; }
    if (what === "hide") {
      var id = state.snap.id;
      prefs.hideTracks[id] = prefs.hideTracks[id] || {};
      if (prefs.hideTracks[id][k]) delete prefs.hideTracks[id][k]; else prefs.hideTracks[id][k] = true;
      savePrefs(); draw(); return;
    }
    if (what === "target") target({ tracks: [{ kind: row.tr.k, track: row.tr.i, on: !row.tr.targeted }] });
  });
  on($("heads"), "wheel", function (e) {
    var d = e.target.closest(".th"); if (!d) return;
    e.preventDefault();
    if (e.altKey) { var k = d.getAttribute("data-k"), row = state.layout.filter(function (r) { return trackKey(r.tr) === k; })[0]; setHeight(k, row.h * (e.deltaY < 0 ? 1.15 : 0.87)); }
    else { state.vScroll += e.deltaY; draw(); }
  }, { passive: false });
  on(cv, "mousedown", function (e) {
    if (!state.snap || state.snap.none) return;
    var p = canvasXY(e);
    if (p.y < RULER) { state.drag = { ruler: true }; scrubTo(p.x); return; }
    var hit = hitTest(p.x, p.y), t = Math.max(0, Math.min(state.snap.end, x2t(p.x)));
    if (state.tool !== "select") {
      var args = { from: t, back: state.tool === "backward", mode: e.shiftKey && !hit ? "add" : "replace" };
      var row = rowAt(p.y);
      if (e.shiftKey && row) { args.kind = row.tr.k; args.track = row.tr.i; args.mode = "replace"; }
      select(args); return;
    }
    if (hit) {
      if (e.shiftKey || e.metaKey) { select({ items: [itemArg(hit)], mode: "toggle" }); return; }
      goTo(t, hit); return;
    }
    state.drag = { box: true, x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey };
  });
  on(window, "mousemove", function (e) {
    var d = state.drag;
    if (d && d.grip) { setHeight(d.grip, d.h0 + e.clientY - d.y0); return; }
    if (d && d.zoom) { zoomDrag(e); return; }
    var p = canvasXY(e);
    if (d && d.ruler) { scrubTo(p.x); return; }
    if (d && d.box) { d.x1 = p.x; d.y1 = p.y; draw(); return; }
    var tip = $("tip"), r = cv.getBoundingClientRect();
    var hit = p.x >= 0 && p.y >= RULER && p.x < r.width && p.y < r.height ? hitTest(p.x, p.y) : null;
    if (!hit) { tip.style.display = "none"; return; }
    var c = hit.c, extra = prefs.colour === "camera" && state.cams[c.p] ? " · " + state.cams[c.p] : LABELS[c.l] ? " · " + LABELS[c.l][0] : "";
    tip.textContent = trackKey(hit.tr) + "  " + c.n + extra + "  " + tc(c.s, state.snap.fps) + " – " + tc(c.e, state.snap.fps) + (c.d ? "  (disabled)" : "");
    tip.style.display = "block"; tip.style.left = Math.min(e.clientX + 12, window.innerWidth - 370) + "px"; tip.style.top = (e.clientY + 14) + "px";
  });
  on(window, "mouseup", function () {
    var d = state.drag; if (!d) return;
    state.drag = null;
    if (d.ruler) { movePlayhead(state.pos); return; }
    if (d.box) {
      if (Math.abs(d.x1 - d.x0) < 3 && Math.abs(d.y1 - d.y0) < 3) { if (!d.add) select({ none: true }); draw(); return; }
      var items = clipsInBox(d.x0, d.y0, d.x1, d.y1).map(itemArg);
      draw();
      if (items.length || !d.add) select({ items: items, mode: d.add ? "add" : "replace" });
    }
  });
  on(cv, "wheel", function (e) {
    e.preventDefault();
    var p = canvasXY(e);
    if (e.ctrlKey || e.metaKey || e.altKey) { zoomAt(Math.exp(-e.deltaY * 0.01), x2t(p.x), p.x); return; }
    var overflow = state.contentH > cv.clientHeight - RULER;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey || !overflow) {
      var dd = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      state.view.start += dd / state.view.pps; clampView();
    } else state.vScroll += e.deltaY;
    state.fitted = true; draw();
  }, { passive: false });
  // Zoom bar: drag the bar to scroll, its round ends to zoom (like Premiere's).
  on($("zthumb"), "mousedown", function (e) {
    if (!state.snap || state.snap.none) return;
    var h = e.target.classList.contains("h") ? (e.target.classList.contains("l") ? "l" : "r") : "m";
    var vis = cv.clientWidth / state.view.pps;
    state.drag = { zoom: h, x0: e.clientX, start0: state.view.start, end0: state.view.start + vis, total: Math.max(state.snap.end, state.view.start + vis) };
    e.preventDefault(); e.stopPropagation();
  });
  on(window, "keydown", function (e) {
    if (e.target && /^(SELECT|INPUT)$/.test(e.target.tagName)) return;
    var cmd = e.metaKey || e.ctrlKey, k = e.key, done = true;
    if (cmd && (k === "a" || k === "A")) select(e.shiftKey ? { none: true } : { all: true });
    else if (cmd) done = false;
    else if (k === "ArrowDown") step(1);
    else if (k === "ArrowUp") step(-1);
    else if (k === "ArrowRight") nudge(e.shiftKey ? 5 : 1);
    else if (k === "ArrowLeft") nudge(e.shiftKey ? -5 : -1);
    else if (k === "Home") movePlayhead(0);
    else if (k === "End") movePlayhead(state.snap ? state.snap.end : 0);
    // + / - zoom (Lee, 18 Dec 2026): = and Shift+= (+), - and Shift+- (_), keypad + and -.
    // With Alt (Option) they change every track's height instead; e.code, as Alt changes e.key on a Mac.
    else if (plus(e)) { if (e.altKey) allHeights(1); else zoomKey(1.6); }
    else if (minus(e)) { if (e.altKey) allHeights(-1); else zoomKey(1 / 1.6); }
    else if (k === "\\") { fit(); draw(); }
    else if (k === "v" || k === "V") setTool("select");
    else if (k === "a" || k === "A") setTool(e.shiftKey ? "backward" : "forward");
    else if (k === "Escape") { setTool("select"); }
    else done = false;
    if (done) e.preventDefault();
  });
  on(window, "resize", function () { if (state.view.pps && state.snap && !state.snap.none && Math.abs(state.view.pps - fitPps()) / fitPps() < 0.05) fit(); draw(); });
}
function plus(e) { return e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+" || e.key === "="; }
function minus(e) { return e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-" || e.key === "_"; }
function zoomDrag(e) {
  var d = state.drag, W = $("ztrack").clientWidth, dt = (e.clientX - d.x0) / W * d.total, a = d.start0, b = d.end0, minDur = cv.clientWidth / maxPps();
  if (d.zoom === "m") { a += dt; b += dt; if (a < 0) { b -= a; a = 0; } }
  else if (d.zoom === "l") a = Math.max(0, Math.min(b - minDur, a + dt));
  else b = Math.max(a + minDur, b + dt);
  state.view.start = a; state.view.pps = cv.clientWidth / (b - a); state.fitted = true;
  clampView(); draw();
}
var scrubPending = false;
function scrubTo(x) {
  state.pos = Math.max(0, Math.min(state.snap.end, x2t(x))); draw();
  if (scrubPending) return;
  scrubPending = true;
  act("go", { id: state.snap.id, t: state.pos }).then(function () { scrubPending = false; });
}

window.PenyNav = {
  start: function () {
    drawButtons(); wire(); full();
    timers.push(setInterval(poll, POLL_MS));
  },
  stop: function () {
    timers.forEach(clearInterval); timers = [];
    listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); }); listeners = [];
  },
  _state: state // tests
};
