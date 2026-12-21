/* Peny Grade Navigator, panel side. Lee, 17 Dec 2026 (after aescripts' Grade Navigator);
 * 18 Dec 2026: a like-for-like copy of Premiere's Timeline panel for selecting and moving
 * around (Lee chose no editing: no razor, trim, move or delete). Premiere 27's Color mode hides
 * the timeline; this panel docks under the Program Monitor. Shortcuts are Premiere's Mac
 * defaults (Adobe's shortcut list), except plus / minus, which Lee asked to zoom.
 *
 * Keys: + = / - zoom (around the playhead), \ zoom to sequence, Cmd+= / Cmd+- video track
 * height, Opt+= / Opt+- audio track height. Up/Down previous/next edit on targeted tracks,
 * Shift+Up/Down on any track, Left/Right a frame (Shift: five), Home/End, Shift+Home/End the
 * selected clip's start/end, Page Up/Down a screen. Cmd+A, Cmd+Shift+A, D select clip at
 * playhead, Cmd+Up/Down select previous/next clip, Shift+Cmd+E linked selection, S snap.
 * M add marker, Shift+M / Shift+Cmd+M next/previous marker, Opt+M clear marker. I, O, X mark
 * in / out / clip, Shift+I / Shift+O go to in / out, Opt+I / Opt+O / Opt+X clear. Cmd+0 / Cmd+9
 * toggle all video / audio targets. V selection, A / Shift+A track select forward/backward,
 * H hand, Z zoom tool. Space play/stop, J / K / L shuttle (QE player, not Adobe-documented),
 * Shift+T open the nest at the playhead.
 * Mouse: click a clip selects it (and its linked clips when Linked Selection is on, not with
 * Opt) and moves the playhead there; Shift/Cmd-click toggles; drag on empty space box-selects;
 * click empty deselects; double-click opens a nest at that frame or a clip in the Source
 * Monitor; right-click menus. Ruler: click/drag the playhead (snaps with Snap on or Shift),
 * click a marker to go to it. Zoom bar, Alt or Cmd + scroll, pinch. Track headers: eye /
 * M = Premiere's track output / mute, V1/A1 = targeting, drag the bottom edge or Alt+scroll for
 * height, double-click to expand/collapse, right-click to hide the track in the navigator.
 * Loaded by navigator/index.html with require and ROOT; exposes window.PenyNav {start, stop}. */
var fs = require("fs"), path = require("path"), os = require("os"), childProcess = require("child_process");
var camera = require(path.join(ROOT, "core", "camera.js"));
var media = require(path.join(ROOT, "navigator", "media.js"));
var CAMERA_CACHE = path.join(os.homedir(), ".peny-toolkit", "selects-cameras.json"); // shared with Selects Setup

var POLL_MS = 250, PLAY_POLL_MS = 60, FULL_MS = 10000, RULER = 40, MIN_H = 14, MAX_H = 200, SNAP_PX = 8;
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
// Marker colour index order (Green, Red, Purple, Orange, Yellow, White, Blue, Cyan), approximate.
var MARKER_COLOURS = ["#3fc25a", "#e5413b", "#a64fd8", "#f08a24", "#e9d23a", "#f2f2f2", "#3b7de9", "#35c9d6"];
var CAM_COLOURS = ["#4d7fd0", "#e0884a", "#3fb27f", "#d0569a", "#c9b33c", "#8f6fd6", "#2aa2c9", "#c75a4a", "#7fae3c", "#b07cc6"];
var BLUE = "#2d8ceb";

var $ = function (id) { return document.getElementById(id); };
var cv = $("cv"), ctx = cv.getContext("2d");
var state = {
  snap: null, pos: 0, sig: "", selSig: "", sel: {}, busy: false, lastFull: 0, fullMs: 0, cams: {}, camBusy: false,
  view: { start: 0, pps: 0 }, vScroll: 0, contentH: 0, fitted: false, layout: [], drag: null, tool: "select",
  speed: 0, lastPosAt: 0, anim: null, thumbs: {}, waves: {}, mediaBusy: 0
};
var prefs = (function () { try { return JSON.parse(localStorage.getItem("penyNav") || "{}"); } catch (e) { return {}; } }());
var DEFAULTS = { colour: "label", snap: true, linked: true, thumbs: true, waves: true, vnames: true, anames: false, markers: true,
  fxBadges: true, followSel: false, clickMoves: true, smooth: true, autoscroll: "page" };
Object.keys(DEFAULTS).forEach(function (k) { if (prefs[k] === undefined) prefs[k] = DEFAULTS[k]; });
prefs.hideTypes = prefs.hideTypes || {};
prefs.hideCams = prefs.hideCams || {};
// Lee, 18 Dec: no sound in Color mode. Audio tracks start hidden (once, also on Macs that
// already saved settings); the Audio button under Show brings them back.
if (!prefs.audioOffV1) { prefs.hideTypes.audio = true; prefs.audioOffV1 = true; }
prefs.hideTracks = prefs.hideTracks || {}; // per sequence id: { "V2": true }
prefs.heights = prefs.heights || {};       // { base: px, "V*": px, "V1": px }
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
    (function tryNow() { if (state.busy) return setTimeout(tryNow, 20); call(name, args).then(resolve); }());
  });
}
function failed(r) { if (!r || !r.ok) { msg(r ? r.error : "Premiere did not answer."); return true; } return false; }
function msg(t) { $("msg").textContent = t || ""; }
function selSig(ids) { return ids.length + ":" + (ids[0] || "") + ":" + (ids[ids.length - 1] || ""); }
function setSel(ids) { state.sel = {}; (ids || []).forEach(function (id) { state.sel[id] = 1; }); state.selSig = selSig(ids || []); }
function live() { return !!(state.snap && !state.snap.none); }

// ---- Reading the sequence ----
function full() {
  var t0 = Date.now();
  return call("snapshot", { fx: prefs.fxBadges }).then(function (r) {
    if (!r) return;
    state.fullMs = Date.now() - t0; state.lastFull = Date.now();
    if (!r.ok) { msg(r.error); return; }
    var changedSeq = !state.snap || state.snap.id !== r.id;
    state.snap = r; state.sig = r.sig; state.pos = r.pos || 0; setSel(r.sel);
    if (changedSeq) { state.fitted = false; state.vScroll = 0; }
    drawSeqList();
    readCameras(); // cameras are always detected (camera picker), cached per file
    drawCams(); draw();
  });
}
var lastPoll = 0;
function poll() {
  if (document.hidden) return;
  var now = Date.now();
  if (!state.speed && now - lastPoll < POLL_MS - 5) return; // fast polling only while playing
  lastPoll = now;
  call("poll").then(function (r) {
    if (!r || !r.ok) return;
    if (r.none) { if (live()) full(); return; }
    var stale = !state.snap || r.id !== state.snap.id || r.sig !== state.sig || r.sel !== state.selSig;
    if (!stale && !state.speed && state.fullMs < 1500 && Date.now() - state.lastFull > FULL_MS) stale = true; // trims, labels
    if (r.pos !== state.pos) {
      var moved = r.pos - state.pos;
      state.moves = Date.now() - state.lastPosAt < 700 ? (state.moves || 0) + 1 : 1;
      state.pos = r.pos; state.lastPosAt = Date.now();
      followPlay(moved);
      if (prefs.followSel && !state.speed) selectAtPlayhead(true);
    }
    if (stale) full(); else draw();
  });
}
function readCameras() {
  if (state.camBusy || !live()) return;
  var list = [], seen = {};
  state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { if (c.p && !seen[c.p] && state.cams[c.p] === undefined) { seen[c.p] = 1; list.push({ path: c.p }); } }); });
  if (!list.length) return;
  state.camBusy = true;
  camera.detect(list, { cacheFile: CAMERA_CACHE, status: msg }).then(function (done) {
    done.forEach(function (c) { state.cams[c.path] = c.camera || ""; });
    state.camBusy = false; msg(""); drawCams(); draw();
  }, function (e) { state.camBusy = false; msg("Cameras: " + e.message); });
}

// ---- Thumbnails and waveforms (media.js), only for what is on screen ----
function srcFile(c) { return c.px || c.p; }
function wantThumb(c) {
  var f = srcFile(c), k = f + "@" + (Math.round((c.i || 0) * 10) / 10);
  var have = state.thumbs[k];
  if (have) return have.img && have.img.complete && have.img.naturalWidth ? have.img : null;
  state.thumbs[k] = { loading: true };
  media.thumb(f, c.i || 0).then(function (file) {
    var img = new Image(); img.onload = function () { draw(); }; img.src = "file://" + encodeURI(file);
    state.thumbs[k] = { img: img };
  }, function () { state.thumbs[k] = { none: true }; });
  return null;
}
function wantWave(c) {
  var f = srcFile(c), have = state.waves[f];
  if (have) return have.peaks ? have : null;
  state.waves[f] = { loading: true }; state.mediaBusy++; msg("Reading waveforms…");
  media.wave(f).then(function (w) { state.waves[f] = w; done(); }, function () { state.waves[f] = { none: true }; done(); });
  function done() { state.mediaBusy--; if (!state.mediaBusy) msg(""); draw(); }
  return null;
}

// ---- Layout: tracks ----
function trackKey(tr) { return tr.k + (tr.i + 1); }
function hiddenTracks() { var id = state.snap && state.snap.id; return (id && prefs.hideTracks[id]) || {}; }
function shownTracks() {
  if (!live()) return [];
  var hid = hiddenTracks(), s = state.snap;
  var out = s.video.slice().reverse();
  if (!prefs.hideTypes.audio) out = out.concat(s.audio);
  return out.filter(function (tr) { return !hid[trackKey(tr)]; });
}
function baseHeight(rows) {
  if (prefs.heights.base) return prefs.heights.base;
  var avail = cv.clientHeight - RULER - 6;
  return Math.max(MIN_H + 6, Math.min(48, Math.floor(avail / Math.max(1, rows.length))));
}
function trackHeight(tr, base) { return prefs.heights[trackKey(tr)] || prefs.heights[tr.k + "*"] || base; }
function layout() {
  var rows = shownTracks(), base = baseHeight(rows), y = 0;
  var gap = state.snap && state.snap.audio.length && !prefs.hideTypes.audio ? 6 : 0, gapDone = false;
  state.layout = rows.map(function (tr) {
    if (tr.k === "A" && !gapDone) { y += gap; gapDone = true; }
    var h = trackHeight(tr, base), row = { tr: tr, top: y, h: h };
    y += h; return row;
  });
  state.contentH = y;
  var viewH = cv.clientHeight - RULER;
  state.vScroll = Math.max(0, Math.min(state.vScroll, state.contentH - viewH));
  state.layout.forEach(function (r) { r.y = RULER + r.top - state.vScroll; });
}
function setHeight(key, h) {
  h = Math.max(MIN_H, Math.min(MAX_H, Math.round(h)));
  if (key === "base") prefs.heights = { base: h };
  else prefs.heights[key] = h;
  savePrefs(); draw();
}
// Cmd+= / Cmd+- (video) and Opt+= / Opt+- (audio), as in Premiere.
function kindHeights(kind, dir) {
  var rows = shownTracks(), base = baseHeight(rows);
  var cur = prefs.heights[kind + "*"] || base;
  Object.keys(prefs.heights).forEach(function (k) { if (k.charAt(0) === kind && k !== kind + "*") delete prefs.heights[k]; });
  setHeight(kind + "*", cur * (dir > 0 ? 1.3 : 0.77));
}
function allHeights(h) { prefs.heights = { base: h }; savePrefs(); draw(); }

// ---- Layout: time ----
function x2t(x) { return state.view.start + x / state.view.pps; }
function t2x(t) { return (t - state.view.start) * state.view.pps; }
function fitPps() { return Math.max(0.0001, (cv.clientWidth - 8) / Math.max(1, state.snap.end)); }
function maxPps() { return (state.snap.fps || 25) * 60; } // one frame = 60 px
function clampView() {
  var vis = cv.clientWidth / state.view.pps;
  state.view.start = Math.max(0, Math.min(state.view.start, Math.max(0, state.snap.end - vis * 0.5)));
}
// Zoom changes ease over 0.14 s when Smooth Zoom is on.
function setView(start, pps, animate) {
  if (state.anim) { cancelAnimationFrame(state.anim.raf); state.anim = null; }
  pps = Math.max(fitPps() * 0.5, Math.min(maxPps(), pps));
  if (!animate || !prefs.smooth || !state.view.pps) { state.view.start = start; state.view.pps = pps; clampView(); state.fitted = true; draw(); return; }
  var a0 = state.view.start, p0 = state.view.pps, t0 = performance.now(), D = 140;
  var an = state.anim = { raf: 0 };
  (function frameStep(now) {
    var k = Math.min(1, Math.max(0, (now - t0) / D)), e = 1 - Math.pow(1 - k, 3);
    state.view.pps = Math.exp(Math.log(p0) + (Math.log(pps) - Math.log(p0)) * e);
    state.view.start = a0 + (start - a0) * e;
    if (k >= 1) { state.view.pps = pps; state.view.start = start; }
    clampView(); state.fitted = true; draw();
    if (k < 1 && state.anim === an) an.raf = requestAnimationFrame(frameStep); else if (state.anim === an) state.anim = null;
  }(t0));
}
function zoomAt(k, t, x, animate) {
  if (!live()) return;
  var pps = Math.max(fitPps() * 0.5, Math.min(maxPps(), state.view.pps * k));
  setView(Math.max(0, t - x / pps), pps, animate);
}
// + / - zoom around the playhead when it is on screen, else around the middle (as Premiere).
function zoomKey(k) {
  if (!live()) return;
  var w = cv.clientWidth, px = t2x(state.pos);
  if (px >= 0 && px <= w) zoomAt(k, state.pos, px, true); else zoomAt(k, x2t(w / 2), w / 2, true);
}
function fit(animate) { if (live()) setView(0, fitPps(), animate); }
function zoomRange(a, b) { if (live() && b > a) setView(Math.max(0, a), (cv.clientWidth - 8) / (b - a), true); }
function follow() {
  if (!live() || state.drag) return;
  var w = cv.clientWidth, x = t2x(state.pos);
  if (x < 0 || x > w) { state.view.start = Math.max(0, state.pos - (w * 0.1) / state.view.pps); clampView(); }
}
// While playing: Page Scroll (default) / Smooth Scroll / No Scroll, like the timeline preference.
function followPlay(moved) {
  if (!live() || state.drag) return;
  if (!state.speed) { follow(); return; }
  var w = cv.clientWidth, x = t2x(state.pos);
  if (prefs.autoscroll === "smooth") { state.view.start = Math.max(0, state.pos - (w / 2) / state.view.pps); clampView(); }
  else if (prefs.autoscroll === "page") {
    if (moved > 0 && x > w - 4) state.view.start = state.pos - 4 / state.view.pps;
    else if (moved < 0 && x < 4) state.view.start = Math.max(0, state.pos - (w - 4) / state.view.pps);
    else if (x < 0 || x > w) follow();
  }
}
function pageView(dir) { if (!live()) return; var vis = cv.clientWidth / state.view.pps; state.view.start = Math.max(0, state.view.start + dir * vis); clampView(); draw(); }

// ---- Clip helpers ----
function typeShown(c) { return !prefs.hideTypes[c.t] && camShown(c); }
// Camera picker (Lee, 20 Dec): cameras are read from the files; each can be shown or hidden.
// Video and stills whose file names no camera show as "Other". Not read yet = shown.
var OTHER_CAM = "Other";
function camOf(c) {
  if (c.t !== "video" && c.t !== "still") return null;
  var n = state.cams[c.p];
  return n === undefined ? null : (n || OTHER_CAM);
}
function camShown(c) { var n = camOf(c); return !n || !prefs.hideCams[n]; }
function camList() {
  var names = camerasInUse(), other = false;
  if (live()) state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { if (camOf(c) === OTHER_CAM) other = true; }); });
  return other ? names.concat([OTHER_CAM]) : names;
}
// Camera dropdown (Lee, 20 Dec: "Make it a drop down menu"): All cameras, or one camera =
// show only its clips and select them in Premiere.
function camCount(n) {
  var k = 0;
  if (live()) state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { if (camOf(c) === n) k++; }); });
  return k;
}
function soloCam() { var list = camList(), shown = list.filter(function (x) { return !prefs.hideCams[x]; }); return shown.length === 1 && list.length > 1 ? shown[0] : ""; }
function drawCams() {
  var el = $("cams"); if (!el) return;
  var list = camList();
  if (!list.length) { el.innerHTML = state.camBusy ? '<span class="lbl">Cameras…</span>' : ""; return; }
  var cur = soloCam(), esc = function (x) { return String(x).replace(/[&<"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", '"': "&quot;" }[ch]; }); };
  el.innerHTML = '<select id="camdd" title="Show one camera and select its clips in Premiere">' +
    '<option value="">All cameras</option>' + list.map(function (n) {
      return '<option value="' + esc(n) + '"' + (n === cur ? " selected" : "") + ">" + esc(n) + " (" + camCount(n) + ")</option>";
    }).join("") + "</select>" + camLabelTag();
}
// Next to the dropdown while a camera is picked: how to get its clips into the Clip Grid filter.
function camLabelTag() {
  if (!state.camPicked) return "";
  return '<span id="camlab" title="Scripts cannot label timeline clips or select in the Clip Grid">' +
    "Clips selected. Now Edit &gt; Label a colour, then filter the Clip Grid by it.</span>";
}
// Color mode's Clip Grid ignores script selections, and a timeline clip's own label (what the
// Grid shows and filters by) can't be read or set by scripts. V1.84 labelled project items
// instead; Lee proved on 20 Dec that timeline clips keep their old colour, so that was removed.
// Labels it changed are put back from CAM_LABELS. Picking a camera now selects its clips and
// tells Lee to label them himself (Edit > Label), which the Clip Grid then follows.
var CAM_LABELS = path.join(os.homedir(), ".peny-toolkit", "nav-camera-labels.json");
function readCamLabels() { try { return JSON.parse(fs.readFileSync(CAM_LABELS, "utf8")); } catch (e) { return {}; } }
function writeCamLabels(all) { try { fs.mkdirSync(path.dirname(CAM_LABELS), { recursive: true }); fs.writeFileSync(CAM_LABELS, JSON.stringify(all)); } catch (e) { msg("Labels: " + e.message); } }
function restoreCamLabels() {
  if (!live()) return Promise.resolve();
  var all = readCamLabels(), rec = all[state.snap.id];
  if (!rec || !rec.changed || !Object.keys(rec.changed).length) return Promise.resolve();
  return act("camLabel", { id: state.snap.id, restore: rec.changed }).then(function (r) {
    if (failed(r)) return;
    delete all[state.snap.id]; writeCamLabels(all);
    msg("Put back " + r.restored + " bin label" + (r.restored === 1 ? "" : "s") + " the navigator had changed.");
  });
}
function pickCam(n) {
  var list = camList();
  list.forEach(function (x) { prefs.hideCams[x] = n ? x !== n : false; });
  savePrefs(); state.camPicked = n || null; drawCams(); draw();
  return restoreCamLabels().then(function () { return n ? selectCameras([n]) : null; });
}
// Select the clips of some cameras in Premiere (shown video tracks only; linked sound comes too).
function selectCameras(names, add) {
  if (!live()) return;
  var items = [];
  state.snap.video.filter(trackShown).forEach(function (tr) {
    tr.clips.forEach(function (c) { var n = camOf(c); if (n && names.indexOf(n) >= 0 && !prefs.hideTypes[c.t] && !c.d) items.push(itemArg({ tr: tr, c: c })); });
  });
  if (!items.length) { msg("No clips from " + names.join(", ") + " on the shown tracks."); return; }
  msg(items.length + " clip" + (items.length > 1 ? "s" : "") + " from " + names.join(", "));
  return select({ items: items, mode: add ? "add" : "replace", linked: prefs.linked });
}
function colourOf(c) {
  if (c.off) return "#b8302a";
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
  if (!live()) return names;
  state.snap.video.forEach(function (tr) { tr.clips.forEach(function (c) { var n = state.cams[c.p]; if (n && names.indexOf(n) < 0) names.push(n); }); });
  return names.sort();
}
function allTracks() { return live() ? state.snap.video.concat(state.snap.audio) : []; }
function trackShown(tr) { return !hiddenTracks()[trackKey(tr)] && !(tr.k === "A" && prefs.hideTypes.audio); }
function targetedTracks() { return allTracks().filter(function (tr) { return tr.targeted; }); }
// Tracks the edit keys use: the targeted ones (as Premiere), or every shown one with Shift or none targeted.
function editTracks(any) { var t = any ? [] : targetedTracks().filter(trackShown); return t.length ? t : allTracks().filter(trackShown); }
function frame() { return 1 / ((state.snap && state.snap.fps) || 25); }
function topAt(t) {
  var best = null;
  state.snap.video.forEach(function (tr) {
    if (!trackShown(tr)) return;
    tr.clips.forEach(function (c) { if (typeShown(c) && !c.d && c.s <= t + 1e-6 && t < c.e - 1e-6 && (!best || tr.i > best.tr.i)) best = { tr: tr, c: c }; });
  });
  return best;
}
function editPoints(tracks) {
  var pts = [];
  tracks.forEach(function (tr) { tr.clips.forEach(function (c) { if (typeShown(c)) { pts.push(c.s); pts.push(c.e); } }); });
  return pts.sort(function (a, b) { return a - b; });
}
// Up/Down: previous/next edit point (Shift: on any track).
function step(dir, any) {
  if (!live()) return;
  var half = frame() / 2, pts = editPoints(editTracks(any)), t = null, i;
  if (dir > 0) { for (i = 0; i < pts.length; i++) if (pts[i] > state.pos + half) { t = pts[i]; break; } }
  else { for (i = pts.length - 1; i >= 0; i--) if (pts[i] < state.pos - half) { t = pts[i]; break; } }
  if (t === null) { msg(dir > 0 ? "Last edit." : "First edit."); return; }
  movePlayhead(Math.min(t, state.snap.end));
}
function nudge(frames) { if (live()) movePlayhead(Math.max(0, Math.min(state.snap.end, state.pos + frames * frame()))); }
function movePlayhead(t) {
  state.pos = t; follow(); draw();
  return act("go", { id: state.snap.id, t: t }).then(function (r) {
    if (failed(r)) return;
    state.pos = r.pos; draw();
    if (prefs.followSel) selectAtPlayhead(true);
  });
}
function clipsAt(t, tracks) {
  var out = [];
  tracks.forEach(function (tr) { tr.clips.forEach(function (c) { if (typeShown(c) && c.s <= t + 1e-6 && t < c.e - 1e-6) out.push({ tr: tr, c: c }); }); });
  return out;
}
// D (and Selection Follows Playhead): the clips under the playhead on the targeted tracks.
function selectAtPlayhead(quiet) {
  if (!live()) return;
  var hits = clipsAt(state.pos, editTracks(false));
  if (!hits.length) { if (!quiet) msg("No clip at the playhead."); return; }
  var ids = hits.map(function (h) { return h.c.id; }).sort().join();
  if (quiet && ids === Object.keys(state.sel).sort().join()) return;
  select({ items: hits.map(itemArg), linked: prefs.linked });
}
function selectedClips() {
  var out = [];
  allTracks().forEach(function (tr) { tr.clips.forEach(function (c) { if (state.sel[c.id]) out.push({ tr: tr, c: c }); }); });
  return out;
}
// Cmd+Up/Down: select the previous/next clip on the track of the selected (or current) clip.
function selectNextClip(dir) {
  if (!live()) return;
  var cur = selectedClips().filter(function (x) { return x.tr.k === "V"; })[0] || selectedClips()[0] || topAt(state.pos) || clipsAt(state.pos, editTracks(false))[0];
  if (!cur) return;
  var list = cur.tr.clips.filter(typeShown), i = list.indexOf(cur.c), nx = list[i + dir];
  if (!nx) { msg(dir > 0 ? "Last clip." : "First clip."); return; }
  goTo(nx.s, { tr: cur.tr, c: nx });
}
// Click on a clip with the selection tool: that clip (and its links) selected, playhead there.
function goTo(t, hit, unlinked) {
  if (!prefs.clickMoves && hit) return select({ items: [itemArg(hit)], linked: prefs.linked && !unlinked });
  var args = { id: state.snap.id, t: t };
  if (hit) { args.kind = hit.tr.k; args.track = hit.tr.i; args.s = hit.c.s; }
  state.pos = t; follow();
  if (hit) setSel([hit.c.id]);
  draw();
  return act("go", args).then(function (r) {
    if (failed(r)) return;
    state.pos = r.pos; msg(hit && !r.selected ? hit.c.n + " (Premiere did not select it)" : "");
    if (hit && prefs.linked && !unlinked) return select({ items: [itemArg(hit)], linked: true });
    if (hit) return refreshSel();
    draw();
  });
}
// Video tracks that are off: output off in Premiere (eye) or hidden in the navigator. Their
// clips are never selected (Color mode would use them as the Comparison View reference).
function offVideoTracks() {
  if (!live()) return [];
  var hid = hiddenTracks();
  return state.snap.video.filter(function (tr) { return tr.muted || hid[trackKey(tr)]; }).map(trackKey);
}
// Clear colour: first click counts the selected video clips' colour effects, a second click
// (same selection) removes them; the clips are read again in Premiere, so only real removals count.
var clearArm = null;
function clearButton(t) { $("clrcol").textContent = t || "Clear colour"; $("clrcol").classList.toggle("on", !!t); }
function clearColour() {
  if (!live()) return;
  if (clearArm !== null) {
    var expect = clearArm;
    clearArm = null; clearButton("Clearing...");
    return act("clearColour", { id: state.snap.id, expect: expect }).then(function (r) {
      clearButton();
      if (failed(r)) return;
      if (!r.graded) return msg("No colour effects on the selected clips.");
      var t = "Cleared colour from " + r.cleared + " of " + r.graded + " clip" + (r.graded === 1 ? "" : "s") + " (" + r.removed + " effect" + (r.removed === 1 ? "" : "s") + ")";
      if (r.failed && r.failed.length) t += ". Not cleared: " + r.failed.join("; ");
      msg(t + ".");
      full();
    });
  }
  return act("clearColour", { id: state.snap.id, dry: true }).then(function (r) {
    clearArm = null; clearButton();
    if (failed(r)) return;
    if (!r.clips) return msg("Select the clips to clear first (in the Clip Grid, the timeline or here).");
    if (!r.graded) return msg("No colour effects on the " + r.clips + " selected clip" + (r.clips === 1 ? "" : "s") + ".");
    clearArm = r.sig;
    clearButton("Clear " + r.graded + "?");
    msg(r.graded + " of " + r.clips + " selected clip" + (r.clips === 1 ? "" : "s") + " have colour (" + r.effects + " effect" + (r.effects === 1 ? "" : "s") + "). Click Clear again to remove it.");
  });
}
function select(args) {
  args.id = state.snap.id;
  if (!args.none) args.skip = offVideoTracks();
  return act("select", args).then(function (r) {
    if (failed(r)) return;
    setSel(r.sel); draw();
  });
}
function refreshSel() { return act("select", { id: state.snap.id, items: [], mode: "add" }).then(function (r) { if (r && r.ok) { setSel(r.sel); draw(); } }); }
function itemArg(x) { return { kind: x.tr.k, track: x.tr.i, s: x.c.s }; }
function target(args) {
  return act("target", args).then(function (r) {
    if (failed(r)) return;
    r.tracks.forEach(function (t) { var list = t.k === "V" ? state.snap.video : state.snap.audio; if (list[t.i]) list[t.i].targeted = t.targeted; });
    draw();
  });
}
function toggleTargets(kind) {
  var list = kind === "V" ? state.snap.video : state.snap.audio, anyOn = list.some(function (t) { return t.targeted; });
  return target({ all: true, kinds: [kind], on: !anyOn });
}
function output(tr) {
  return act("output", { id: state.snap.id, kind: tr.k, track: tr.i, off: !tr.muted }).then(function (r) { if (!failed(r)) { tr.muted = r.muted; draw(); } });
}
// Markers and In/Out
function markerAt(t) { var f = frame() / 2; return (state.snap.markers || []).filter(function (m) { return Math.abs(m.s - t) < f; })[0]; }
function addMarker() { return act("marker", { id: state.snap.id, t: state.pos }).then(function (r) { if (!failed(r)) { state.snap.markers = r.markers; draw(); } }); }
function clearMarker() {
  if (!markerAt(state.pos)) { msg("No marker at the playhead."); return Promise.resolve(); }
  return act("marker", { id: state.snap.id, t: state.pos, remove: true }).then(function (r) { if (!failed(r)) { state.snap.markers = r.markers; draw(); } });
}
function gotoMarker(dir) {
  var ms = (state.snap.markers || []).map(function (m) { return m.s; }), half = frame() / 2, t = null, i;
  if (dir > 0) { for (i = 0; i < ms.length; i++) if (ms[i] > state.pos + half) { t = ms[i]; break; } }
  else { for (i = ms.length - 1; i >= 0; i--) if (ms[i] < state.pos - half) { t = ms[i]; break; } }
  if (t === null) msg(ms.length ? (dir > 0 ? "Last marker." : "First marker.") : "No markers."); else movePlayhead(t);
}
function inout(args) { args.id = state.snap.id; return act("inout", args).then(function (r) { if (!failed(r)) { state.snap.io = r.io; draw(); } }); }
function markClip() {
  var hits = clipsAt(state.pos, editTracks(false));
  if (!hits.length) { msg("No clip at the playhead on the targeted tracks."); return; }
  var a = Math.min.apply(null, hits.map(function (h) { return h.c.s; })), b = Math.max.apply(null, hits.map(function (h) { return h.c.e; }));
  inout({ "in": a, out: b - frame() / 2 });
}
// Playback (QE player): Space toggles; L / J step the speed 1, 2, 4, 8 forward / back; K stops.
function play(speed) {
  return act("play", { speed: speed }).then(function (r) {
    if (!r || !r.ok) { msg("Premiere would not play from the navigator: " + (r ? r.error : "no answer")); return; }
    state.speed = speed; state.lastPosAt = Date.now(); draw();
  });
}
// Playback started in Premiere itself (its own Space) also counts: the playhead kept moving
// over the last polls without the navigator starting it, so Space pauses it.
function playingInPremiere() { return !state.speed && state.moves >= 2 && Date.now() - state.lastPosAt < 700; }
function shuttle(dir) {
  var s = state.speed;
  return play(dir > 0 ? (s > 0 ? Math.min(8, s * 2) : 1) : (s < 0 ? Math.max(-8, s * 2) : -1));
}
function openClip(hit, t) {
  return act("openClip", { id: state.snap.id, kind: hit.tr.k, track: hit.tr.i, s: hit.c.s, t: t }).then(function (r) {
    if (failed(r)) return;
    if (r.nest) full(); else msg(hit.c.n + " is in the Source Monitor.");
  });
}
function revealInFinder(c) { if (c.p) childProcess.execFile("open", ["-R", c.p], function (e) { if (e) msg("Finder: " + e.message); }); }
// Snap: playhead to edits, markers, In/Out within 8 px.
function snapTime(t, force) {
  if (!(prefs.snap || force) || !live()) return t;
  var pts = editPoints(allTracks().filter(trackShown)).concat((state.snap.markers || []).map(function (m) { return m.s; }));
  if (state.snap.io && state.snap.io.set) pts.push(state.snap.io.a, state.snap.io.b);
  var best = t, bd = SNAP_PX / state.view.pps;
  pts.forEach(function (p) { var d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } });
  return best;
}
// Timecode field: HH:MM:SS:FF, digits read right to left (1000 = 00:00:10:00), +N / -N frames.
function parseTimecode(text) {
  var f = Math.round((state.snap && state.snap.fps) || 25), s = String(text).trim(), m;
  if ((m = /^([+-])\s*(\d+)$/.exec(s))) return state.pos + (m[1] === "-" ? -1 : 1) * parseInt(m[2], 10) / f;
  var parts;
  if (/^[\d:;.,]+$/.test(s) && /[:;.,]/.test(s)) parts = s.split(/[:;.,]/).map(function (x) { return parseInt(x || "0", 10) || 0; });
  else if (/^\d+$/.test(s)) { var d = ("00000000" + s).slice(-8); parts = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6), d.slice(6, 8)].map(Number); }
  else return null;
  while (parts.length < 4) parts.unshift(0);
  return ((parts[0] * 60 + parts[1]) * 60 + parts[2]) + parts[3] / f;
}
function rowAt(y) {
  for (var i = 0; i < state.layout.length; i++) { var r = state.layout[i]; if (y >= r.y && y < r.y + r.h) return r; }
  return null;
}
function hitTest(x, y) {
  var row = rowAt(y), t = x2t(x);
  if (!row || y < RULER) return null;
  for (var j = 0; j < row.tr.clips.length; j++) {
    var c = row.tr.clips[j];
    if (typeShown(c) && c.s <= t && t < c.e) return { tr: row.tr, c: c };
  }
  return null;
}
function clipsInBox(x0, y0, x1, y1) {
  var a = x2t(Math.min(x0, x1)), b = x2t(Math.max(x0, x1)), top = Math.min(y0, y1), bot = Math.max(y0, y1), out = [];
  state.layout.forEach(function (row) {
    if (row.y + row.h <= top || row.y >= bot) return;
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
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
function mix(hex, k, to) {
  var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255, t = to === undefined ? 255 : to;
  return "rgb(" + Math.round(r + (t - r) * k) + "," + Math.round(g + (t - g) * k) + "," + Math.round(b + (t - b) * k) + ")";
}
function drawRuler(w, s) {
  ctx.fillStyle = "#232323"; ctx.fillRect(0, 0, w, RULER);
  if (s.io && s.io.set) { // In/Out band
    var ia = t2x(s.io.a), ib = t2x(s.io.b);
    ctx.fillStyle = "rgba(255,255,255,0.13)"; ctx.fillRect(ia, 0, ib - ia, RULER - 1);
    ctx.fillStyle = "#cfcfcf"; ctx.fillRect(ia, RULER - 6, 1, 5); ctx.fillRect(ia, RULER - 2, 5, 1); ctx.fillRect(ib - 1, RULER - 6, 1, 5); ctx.fillRect(ib - 5, RULER - 2, 5, 1);
  }
  ctx.fillStyle = "#111"; ctx.fillRect(0, RULER - 1, w, 1);
  var f = s.fps || 25, steps = [1 / f, 2 / f, 5 / f, 10 / f, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  var major = steps.filter(function (v) { return v * state.view.pps >= 90; })[0] || 3600;
  var minor = steps.filter(function (v) { return v * state.view.pps >= 9; })[0] || major;
  var t1 = x2t(w), t;
  ctx.fillStyle = "#555";
  for (t = Math.floor(x2t(0) / minor) * minor; t < t1; t += minor) ctx.fillRect(Math.round(t2x(t)) + 0.5, RULER - 5, 1, 4);
  ctx.font = "10px Menlo, monospace"; ctx.textBaseline = "top";
  for (t = Math.floor(x2t(0) / major) * major; t < t1; t += major) {
    var rx = Math.round(t2x(t)) + 0.5;
    ctx.fillStyle = "#777"; ctx.fillRect(rx, RULER - 12, 1, 11);
    ctx.fillStyle = "#9a9a9a"; ctx.fillText(tc(t, f), rx + 3, 4);
  }
  if (prefs.markers) (s.markers || []).forEach(function (m) { // sequence markers
    var mx = Math.round(t2x(m.s)) + 0.5, col = MARKER_COLOURS[m.c] || MARKER_COLOURS[0];
    if (mx < -20 || mx > w + 20) return;
    ctx.fillStyle = col;
    if (m.e > m.s + 0.001) { ctx.globalAlpha = 0.55; ctx.fillRect(mx, 18, Math.max(2, t2x(m.e) - mx), 5); ctx.globalAlpha = 1; }
    ctx.beginPath(); ctx.moveTo(mx - 5, 17); ctx.lineTo(mx + 5, 17); ctx.lineTo(mx + 5, 23); ctx.lineTo(mx, 28); ctx.lineTo(mx - 5, 23); ctx.closePath(); ctx.fill();
  });
}
function drawWave(c, row, cx, cw, col) {
  var w = wantWave(c); if (!w) return;
  var top = row.y + (prefs.anames ? 14 : 3), h = row.y + row.h - 4 - top; if (h < 6) return;
  var mid = top + h / 2, sp = c.sp || 1;
  ctx.fillStyle = mix(col, 0.55, 0);
  ctx.beginPath();
  var x0 = Math.max(cx, 0), x1 = Math.min(cx + cw, cv.clientWidth);
  for (var x = Math.floor(x0); x < x1; x++) {
    var tSrc = (c.i || 0) + (x2t(x) - c.s) * sp, tSrc2 = (c.i || 0) + (x2t(x + 1) - c.s) * sp;
    var a = Math.floor(Math.min(tSrc, tSrc2) * w.rate), b = Math.max(a + 1, Math.ceil(Math.max(tSrc, tSrc2) * w.rate)), pk = 0;
    for (var i = Math.max(0, a); i < b && i < w.peaks.length; i++) if (w.peaks[i] > pk) pk = w.peaks[i];
    var hh = pk / 255 * h / 2;
    if (hh > 0.3) ctx.rect(x, mid - hh, 1, hh * 2);
  }
  ctx.fill();
}
function draw() {
  var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#1d1d1d"; ctx.fillRect(0, 0, w, h);
  var s = state.snap;
  if (!live()) {
    ctx.fillStyle = "#6c6c6c"; ctx.font = "12px -apple-system, sans-serif"; ctx.textBaseline = "alphabetic";
    ctx.fillText(s ? "No sequence open." : "Reading Premiere…", 10, 60); state.layout = []; drawHeads(); drawZoom(); drawTopButtons(); return;
  }
  if (!state.fitted || !state.view.pps) { state.view.pps = fitPps(); state.view.start = 0; state.fitted = true; }
  layout(); drawHeads();
  ctx.save(); ctx.beginPath(); ctx.rect(0, RULER, w, h - RULER); ctx.clip();
  if (s.io && s.io.set) { ctx.fillStyle = "rgba(255,255,255,0.035)"; ctx.fillRect(t2x(s.io.a), RULER, t2x(s.io.b) - t2x(s.io.a), h); }
  state.layout.forEach(function (row) {
    if (row.y + row.h < RULER || row.y > h) return;
    ctx.fillStyle = row.tr.targeted ? (row.tr.k === "V" ? "#232528" : "#1f2123") : (row.tr.k === "V" ? "#1f1f1f" : "#1b1b1b");
    ctx.fillRect(0, row.y, w, row.h);
    ctx.fillStyle = "#151515"; ctx.fillRect(0, row.y + row.h - 1, w, 1);
    var dimTrack = row.tr.muted, isA = row.tr.k === "A";
    row.tr.clips.forEach(function (c) {
      if (!typeShown(c)) return;
      var x0 = t2x(c.s), x1 = t2x(c.e);
      if (x1 < 0 || x0 > w) return;
      var cx = Math.max(-4, x0), cw = Math.min(w + 4, x1) - cx, sel = !!state.sel[c.id], col = colourOf(c), ch = row.h - 4;
      ctx.globalAlpha = c.d || dimTrack ? 0.4 : 1;
      rr(cx + 0.5, row.y + 1.5, Math.max(1, cw - 1), ch, 2);
      ctx.fillStyle = sel ? mix(col, 0.45) : col; ctx.fill();
      ctx.save(); ctx.clip();
      // thumbnail at the head (video tracks tall enough), waveform on audio
      if (!isA && prefs.thumbs && ch >= 30 && c.t !== "graphic" && c.t !== "adjustment" && c.t !== "nest" && !c.off) {
        var img = wantThumb(c);
        if (img) { var th = ch - (prefs.vnames ? 13 : 0), tw = th * img.naturalWidth / img.naturalHeight; if (cw > tw + 6) ctx.drawImage(img, x0 + 1, row.y + 1.5 + ch - th, tw, th); }
      }
      if (isA && prefs.waves && ch >= 16 && !c.off) drawWave(c, row, cx, cw, col);
      ctx.restore();
      rr(cx + 0.5, row.y + 1.5, Math.max(1, cw - 1), ch, 2);
      ctx.strokeStyle = sel ? "#fff" : "rgba(0,0,0,0.6)"; ctx.lineWidth = 1; ctx.stroke();
      ctx.globalAlpha = 1;
      var showName = isA ? prefs.anames : prefs.vnames, tx = Math.max(cx, 0) + 4;
      if (row.h >= 14 && cw > 18) {
        ctx.save(); ctx.beginPath(); ctx.rect(cx + 2, row.y, cw - 4, row.h); ctx.clip();
        ctx.font = "10px -apple-system, sans-serif"; ctx.textBaseline = "top";
        if (prefs.fxBadges && c.fx && c.fx.length) {
          rr(tx, row.y + 4, 13, 10, 2); ctx.fillStyle = "#b07cf0"; ctx.fill();
          ctx.fillStyle = "#111"; ctx.font = "bold 8px -apple-system, sans-serif"; ctx.fillText("fx", tx + 2.5, row.y + 5.5); tx += 16;
          ctx.font = "10px -apple-system, sans-serif";
        }
        if (showName || c.off) {
          var name = c.off ? "Media Offline  " + c.n : (c.t === "nest" ? "⧉ " : "") + c.n;
          if (c.sp || c.rev) name += " [" + (c.rev ? "-" : "") + Math.round((c.sp || 1) * 100) + "%]";
          ctx.fillStyle = c.off ? "#fff" : (sel ? "#111" : "rgba(0,0,0,0.85)");
          if (!isA && prefs.thumbs && ch >= 30) { ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.fillRect(cx, row.y + 1.5, cw, 13); ctx.fillStyle = "#fff"; }
          ctx.fillText(name, tx, row.y + 4);
        }
        ctx.restore();
      }
    });
    (row.tr.tr || []).forEach(function (x) { // transitions
      var a = t2x(x[0]), b = t2x(x[1]); if (b < 0 || a > w) return;
      var ty = row.y + 3, thh = Math.min(14, row.h - 8); if (thh < 5) return;
      rr(a, ty, Math.max(3, b - a), thh, 2); ctx.fillStyle = "#c7b7e8"; ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.5)"; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(a, ty + thh); ctx.lineTo(b, ty); ctx.stroke();
    });
  });
  if (state.drag && state.drag.box) {
    var d = state.drag;
    ctx.fillStyle = d.zoomBox ? "rgba(255,255,255,0.08)" : "rgba(45,140,235,0.15)"; ctx.strokeStyle = d.zoomBox ? "#ddd" : BLUE; ctx.lineWidth = 1;
    ctx.fillRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    ctx.strokeRect(Math.min(d.x0, d.x1) + 0.5, Math.min(d.y0, d.y1) + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
  }
  ctx.restore();
  drawRuler(w, s);
  if (state.drag && state.drag.snapped !== undefined && state.drag.snapped !== null) { // snap line
    var sx = Math.round(t2x(state.drag.snapped)) + 0.5; ctx.fillStyle = "#fff"; ctx.fillRect(sx, RULER, 1, h);
  }
  var px = Math.round(t2x(state.pos)) + 0.5; // playhead: blue line with the head on the ruler
  if (px > -8 && px < w + 8) {
    ctx.fillStyle = BLUE; ctx.fillRect(px - 0.5, RULER - 4, 1, h);
    ctx.beginPath(); ctx.moveTo(px - 6, RULER - 16); ctx.lineTo(px + 6, RULER - 16); ctx.lineTo(px + 6, RULER - 9); ctx.lineTo(px, RULER - 3); ctx.lineTo(px - 6, RULER - 9); ctx.closePath(); ctx.fill();
  }
  if (document.activeElement !== $("tc")) $("tc").value = tc(state.pos, s.fps);
  var cur = topAt(state.pos); $("tc").title = (cur ? cur.c.n + " · " : "") + "click and type a timecode, or +/- frames";
  var vb = $("vbar"), viewH = h - RULER; // vertical scrollbar when the tracks do not fit
  if (state.contentH > viewH + 1) { vb.style.display = "block"; vb.style.top = (RULER + state.vScroll / state.contentH * viewH) + "px"; vb.style.height = Math.max(16, viewH * viewH / state.contentH) + "px"; }
  else vb.style.display = "none";
  drawZoom(); drawLegend(); drawTopButtons();
}
var EYE = '<svg width="13" height="9" viewBox="0 0 13 9" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 4.5C2.6 1.8 4.4.8 6.5.8s3.9 1 5.5 3.7C10.4 7.2 8.6 8.2 6.5 8.2S2.6 7.2 1 4.5z"/><circle cx="6.5" cy="4.5" r="1.6"/></svg>';
var EYE_OFF = '<svg width="13" height="9" viewBox="0 0 13 9" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1 4.5C2.6 1.8 4.4.8 6.5.8s3.9 1 5.5 3.7C10.4 7.2 8.6 8.2 6.5 8.2S2.6 7.2 1 4.5z"/><path d="M1.5 8.3l10-7.6"/></svg>';
function drawHeads() {
  var el = $("heads"), html = "";
  state.layout.forEach(function (row) {
    var k = trackKey(row.tr), y = row.y - RULER, a = row.tr.k === "A";
    var cls = "th" + (a ? " a" : "") + (row.tr.muted ? " muted" : "") + (row.h < 22 ? " small" : "") + (row.h < 14 ? " tiny" : "");
    var tgt = row.tr.targeted ? ' style="background:' + BLUE + ';border-color:' + BLUE + ';color:#fff"' : "";
    var out = a ? '<span class="eye ms" data-act="output" title="Mute Track (Premiere)" style="' + (row.tr.muted ? "background:#3fae5a;color:#111;" : "") + 'font:bold 9px/15px -apple-system,sans-serif">M</span>'
      : '<span class="eye" data-act="output" title="Toggle Track Output (Premiere)">' + (row.tr.muted ? EYE_OFF : EYE) + "</span>";
    html += '<div class="' + cls + '" data-k="' + k + '" style="top:' + y + "px;height:" + row.h + 'px">' +
      '<span class="nm" data-act="target"' + tgt + ' title="Track targeting (Premiere): click to toggle ' + k + '">' + k + "</span>" + out +
      '<span class="tn">' + (row.tr.name !== k ? row.tr.name.replace(/[<&]/g, "") : "") + "</span>" +
      '<div class="grip" data-act="grip" title="Drag to change the height of ' + k + '"></div></div>';
  });
  if (el.innerHTML !== html) el.innerHTML = html;
}
function drawZoom() {
  var s = state.snap, th = $("zthumb"), trk = $("ztrack");
  if (!live() || !state.view.pps) { th.style.left = "0px"; th.style.width = "100%"; return; }
  var W = trk.clientWidth, vis = cv.clientWidth / state.view.pps, total = Math.max(s.end, state.view.start + vis);
  th.style.left = (state.view.start / total * W) + "px";
  th.style.width = Math.max(22, Math.min(W, vis / total * W)) + "px";
}
function drawTopButtons() { $("b-snap").classList.toggle("on", !!prefs.snap); $("b-link").classList.toggle("on", !!prefs.linked); }
function drawLegend() {
  var items = [];
  if (prefs.colour === "type") items = TYPES.filter(function (t) { return !prefs.hideTypes[t.id]; }).map(function (t) { return [t.label, t.c]; });
  else if (prefs.colour === "camera") items = camerasInUse().map(function (n, i) { return [n, CAM_COLOURS[i % CAM_COLOURS.length]]; });
  else {
    var used = {};
    allTracks().forEach(function (tr) { tr.clips.forEach(function (c) { if (c.l >= 0) used[c.l] = 1; }); });
    items = LABELS.filter(function (l, i) { return used[i]; });
  }
  var hid = Object.keys(hiddenTracks());
  var html = items.map(function (it) { return '<span style="--c:' + it[1] + '">' + it[0].replace(/[<&]/g, "") + "</span>"; }).join("") +
    (hid.length ? '<em style="color:#c9a13b">Hidden in navigator: ' + hid.sort().join(", ") + "</em>" : "");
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
var TOOLS = [["select", "V", "Selection Tool (V)", "default"], ["forward", "A", "Track Select Forward Tool (A): clips from the click on; Shift-click = that track only", "e-resize"],
  ["backward", "⇧A", "Track Select Backward Tool (Shift+A): clips up to the click; Shift-click = that track only", "w-resize"],
  ["hand", "H", "Hand Tool (H): drag to move along", "grab"], ["zoom", "Z", "Zoom Tool (Z): click to zoom in, Opt-click out, drag a box to zoom to it", "zoom-in"]];
function drawButtons() {
  Array.prototype.forEach.call(document.querySelectorAll("[data-colour]"), function (b) { b.classList.toggle("on", b.getAttribute("data-colour") === prefs.colour); });
  $("types").innerHTML = '<span class="lbl">Show</span>' + TYPES.map(function (t) {
    return '<button data-type="' + t.id + '" class="' + (prefs.hideTypes[t.id] ? "off" : "") + '" title="Show or hide ' + t.label.toLowerCase() + ' clips">' + t.label + "</button>";
  }).join("");
  $("tools").innerHTML = TOOLS.map(function (t) { return '<button data-tool="' + t[0] + '" class="' + (state.tool === t[0] ? "on" : "") + '" title="' + t[2] + '">' + t[1] + "</button>"; }).join("");
  TOOLS.forEach(function (t) { if (t[0] === state.tool) cv.style.cursor = t[3]; });
  drawTopButtons();
}
function setTool(t) { state.tool = t; drawButtons(); }

// ---- Menus (right-click, wrench) ----
function showMenu(x, y, items) {
  var m = $("menu");
  m.innerHTML = items.map(function (it, i) {
    if (it === "-") return '<div class="sep"></div>';
    return '<div class="mi' + (it.check ? " chk" : "") + (it.disabled ? " dis" : "") + '" data-i="' + i + '">' + it.label.replace(/[<&]/g, "") + (it.key ? "<kbd>" + it.key + "</kbd>" : "") + "</div>";
  }).join("");
  m.style.display = "block";
  m.style.left = Math.max(0, Math.min(x, window.innerWidth - m.offsetWidth - 4)) + "px";
  m.style.top = Math.max(0, Math.min(y, window.innerHeight - m.offsetHeight - 4)) + "px";
  m._items = items;
}
function hideMenu() { $("menu").style.display = "none"; }
function togglePref(k) { return function () { prefs[k] = !prefs[k]; savePrefs(); if (k === "fxBadges") full(); drawButtons(); draw(); }; }
function wrenchMenu(x, y) {
  showMenu(x, y, [
    { label: "Show Video Thumbnails", check: prefs.thumbs, run: togglePref("thumbs") },
    { label: "Show Video Names", check: prefs.vnames, run: togglePref("vnames") },
    { label: "Show Audio Waveforms", check: prefs.waves, run: togglePref("waves") },
    { label: "Show Audio Names", check: prefs.anames, run: togglePref("anames") },
    { label: "Show Markers", check: prefs.markers, run: togglePref("markers") },
    { label: "Show FX Badges", check: prefs.fxBadges, run: togglePref("fxBadges") }, "-",
    { label: "Minimize All Tracks", run: function () { allHeights(MIN_H + 4); } },
    { label: "Expand All Tracks", run: function () { allHeights(60); } },
    { label: "Fit All Tracks", run: function () { prefs.heights = {}; savePrefs(); draw(); } }, "-",
    { label: "Selection Follows Playhead", check: prefs.followSel, run: togglePref("followSel") },
    { label: "Click Moves Playhead", check: prefs.clickMoves, run: togglePref("clickMoves") },
    { label: "Smooth Zoom", check: prefs.smooth, run: togglePref("smooth") }, "-",
    { label: "Playback: Page Scroll", check: prefs.autoscroll === "page", run: function () { prefs.autoscroll = "page"; savePrefs(); } },
    { label: "Playback: Smooth Scroll", check: prefs.autoscroll === "smooth", run: function () { prefs.autoscroll = "smooth"; savePrefs(); } },
    { label: "Playback: No Scroll", check: prefs.autoscroll === "none", run: function () { prefs.autoscroll = "none"; savePrefs(); } }
  ]);
}
function clipMenu(x, y, hit, t) {
  var c = hit.c, selCount = Object.keys(state.sel).length;
  showMenu(x, y, [
    { label: "Select Clip", run: function () { goTo(t, hit); } },
    { label: "Add to Selection", key: "Shift-click", run: function () { select({ items: [itemArg(hit)], mode: "add", linked: prefs.linked }); } },
    { label: "Deselect All", key: "⇧⌘A", disabled: !selCount, run: function () { select({ none: true }); } }, "-",
    { label: c.t === "nest" ? "Open Nested Sequence" : "Open in Source Monitor", key: c.t === "nest" ? "⇧T" : "dbl-click", disabled: c.t === "graphic" || c.t === "adjustment", run: function () { openClip(hit, t); } },
    { label: "Reveal in Finder", disabled: !c.p, run: function () { revealInFinder(c); } }, "-",
    { label: "Mark Clip (In/Out)", key: "X", run: function () { inout({ "in": c.s, out: c.e - frame() / 2 }); } },
    { label: "Zoom to Clip", run: function () { zoomRange(c.s - (c.e - c.s) * 0.05, c.e + (c.e - c.s) * 0.05); } },
    { label: "Go to Clip Start", key: "⇧Home", run: function () { movePlayhead(c.s); } },
    { label: "Go to Clip End", key: "⇧End", run: function () { movePlayhead(Math.max(c.s, c.e - frame())); } }, "-",
    { label: c.n + (c.fx && c.fx.length ? "  ·  fx: " + c.fx.join(", ") : ""), disabled: true }
  ]);
}
function headMenu(x, y, row) {
  var k = trackKey(row.tr);
  showMenu(x, y, [
    { label: "Hide " + k + " in the Navigator", run: function () { var id = state.snap.id; prefs.hideTracks[id] = prefs.hideTracks[id] || {}; prefs.hideTracks[id][k] = true; savePrefs(); draw(); } },
    { label: "Show All Tracks in the Navigator", disabled: !Object.keys(hiddenTracks()).length, run: function () { delete prefs.hideTracks[state.snap.id]; savePrefs(); draw(); } }, "-",
    { label: (row.tr.targeted ? "Untarget " : "Target ") + k, run: function () { target({ tracks: [{ kind: row.tr.k, track: row.tr.i, on: !row.tr.targeted }] }); } },
    { label: "Toggle All " + (row.tr.k === "V" ? "Video" : "Audio") + " Targets", key: row.tr.k === "V" ? "⌘0" : "⌘9", run: function () { toggleTargets(row.tr.k); } },
    { label: row.tr.k === "V" ? "Toggle Track Output" : "Mute Track", run: function () { output(row.tr); } }, "-",
    { label: "Select All Clips on " + k, run: function () { select({ from: 0, kind: row.tr.k, track: row.tr.i, linked: false }); } },
    { label: "Expand Track", run: function () { setHeight(k, Math.max(row.h * 2, 60)); } },
    { label: "Minimize Track", run: function () { setHeight(k, MIN_H); } }
  ]);
}
function rulerMenu(x, y, t) {
  var hasIO = !!(state.snap.io && state.snap.io.set), mk = markerAt(snapTime(t, true));
  showMenu(x, y, [
    { label: "Add Marker Here", key: "M", run: function () { movePlayhead(snapTime(t)).then(addMarker); } },
    { label: "Clear Marker", key: "⌥M", disabled: !mk, run: function () { movePlayhead(mk.s).then(clearMarker); } },
    { label: "Go to Next Marker", key: "⇧M", run: function () { gotoMarker(1); } },
    { label: "Go to Previous Marker", key: "⇧⌘M", run: function () { gotoMarker(-1); } }, "-",
    { label: "Mark In Here", key: "I", run: function () { inout({ "in": snapTime(t) }); } },
    { label: "Mark Out Here", key: "O", run: function () { inout({ out: snapTime(t) }); } },
    { label: "Clear In and Out", key: "⌥X", disabled: !hasIO, run: function () { inout({ clearIn: true, clearOut: true }); } },
    { label: "Zoom to In/Out", disabled: !hasIO, run: function () { zoomRange(state.snap.io.a, state.snap.io.b); } }, "-",
    { label: "Zoom to Sequence", key: "\\", run: function () { fit(true); } },
    { label: "Snap in Timeline", key: "S", check: prefs.snap, run: togglePref("snap") }
  ]);
}

// ---- Input ----
function canvasXY(e) { var r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function rowOfHead(d) { var k = d.getAttribute("data-k"); return state.layout.filter(function (r) { return trackKey(r.tr) === k; })[0]; }
var lastClick = { t: 0, x: 0, y: 0 };
function wire() {
  on($("prev"), "click", function () { step(-1); });
  on($("next"), "click", function () { step(1); });
  on($("zin"), "click", function () { zoomKey(1.6); });
  on($("zout"), "click", function () { zoomKey(1 / 1.6); });
  on($("zfit"), "click", function () { fit(true); });
  on($("refresh"), "click", function () { state.cams = {}; state.thumbs = {}; state.waves = {}; full(); });
  on($("selall"), "click", function () { select({ all: true }); });
  on($("selnone"), "click", function () { select({ none: true }); });
  // A soft reload re-runs nav.js but keeps the old index.html, so make the button if it is missing.
  if (!$("clrcol")) { var b = document.createElement("button"); b.id = "clrcol"; b.textContent = "Clear colour"; b.title = "Remove every colour effect from the selected video clips (click twice)"; $("selnone").parentNode.appendChild(b); }
  on($("clrcol"), "click", clearColour);
  on($("tgtall"), "click", function () { target({ all: true, on: true }); });
  on($("tgtnone"), "click", function () { target({ all: true, on: false }); });
  on($("b-snap"), "click", function () { togglePref("snap")(); });
  on($("b-link"), "click", function () { togglePref("linked")(); });
  on($("b-marker"), "click", function () { if (live()) addMarker(); });
  on($("b-wrench"), "click", function (e) { e.stopPropagation(); var r = $("b-wrench").getBoundingClientRect(); wrenchMenu(r.left, r.bottom + 2); });
  on($("menu"), "mousedown", function (e) {
    var mi = e.target.closest(".mi"); if (!mi) return;
    var it = $("menu")._items[parseInt(mi.getAttribute("data-i"), 10)]; hideMenu();
    if (it && it.run && !it.disabled) it.run();
    e.stopPropagation();
  });
  on(window, "mousedown", function (e) { if (!e.target.closest("#menu")) hideMenu(); }, true);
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
  on($("cams"), "change", function (e) { if (e.target.id === "camdd") pickCam(e.target.value); });
  // Timecode field
  // Select the whole timecode on focus; the first mouseup would otherwise drop that selection.
  var tcFresh = false;
  on($("tc"), "focus", function () { $("tc").select(); tcFresh = true; });
  on($("tc"), "mouseup", function (e) { if (tcFresh) { e.preventDefault(); tcFresh = false; } });
  on($("tc"), "keydown", function (e) {
    e.stopPropagation();
    if (e.key === "Enter") { var t = live() ? parseTimecode($("tc").value) : null; $("tc").blur(); if (t !== null && !isNaN(t)) movePlayhead(Math.max(0, Math.min(state.snap.end, t))); else draw(); }
    else if (e.key === "Escape") { $("tc").blur(); draw(); }
  });
  // Track headers
  on($("heads"), "mousedown", function (e) {
    var d = e.target.closest(".th"); if (!d || !live() || e.button !== 0) return;
    var a = e.target.closest("[data-act]"), what = a && a.getAttribute("data-act"), row = rowOfHead(d);
    if (what === "grip") { state.drag = { grip: trackKey(row.tr), y0: e.clientY, h0: row.h }; e.preventDefault(); return; }
    if (what === "output") { output(row.tr); return; }
    if (what === "target") target({ tracks: [{ kind: row.tr.k, track: row.tr.i, on: !row.tr.targeted }] });
  });
  on($("heads"), "dblclick", function (e) {
    var d = e.target.closest(".th"); if (!d || e.target.closest("[data-act]")) return;
    var row = rowOfHead(d), k = trackKey(row.tr);
    if (prefs.heights[k] && prefs.heights[k] >= 60) { delete prefs.heights[k]; savePrefs(); draw(); } else setHeight(k, Math.max(80, row.h * 2.5));
  });
  on($("heads"), "contextmenu", function (e) { var d = e.target.closest(".th"); e.preventDefault(); if (d) headMenu(e.clientX, e.clientY, rowOfHead(d)); });
  on($("heads"), "wheel", function (e) {
    var d = e.target.closest(".th"); e.preventDefault();
    if (d && e.altKey) { var row = rowOfHead(d); setHeight(trackKey(row.tr), row.h * (e.deltaY < 0 ? 1.15 : 0.87)); }
    else { state.vScroll += e.deltaY; draw(); }
  }, { passive: false });
  on(cv, "contextmenu", function (e) {
    e.preventDefault(); if (!live()) return;
    var p = canvasXY(e), t = x2t(p.x);
    if (p.y < RULER) { rulerMenu(e.clientX, e.clientY, t); return; }
    var hit = hitTest(p.x, p.y);
    if (hit) clipMenu(e.clientX, e.clientY, hit, t); else rulerMenu(e.clientX, e.clientY, t);
  });
  on(cv, "mousedown", function (e) {
    if (!live() || e.button !== 0) return;
    var p = canvasXY(e), t = Math.max(0, Math.min(state.snap.end, x2t(p.x)));
    var mod = e.shiftKey || e.metaKey || e.ctrlKey || e.altKey;
    var dbl = !mod && !lastClick.mod && Date.now() - lastClick.t < 350 && Math.abs(p.x - lastClick.x) < 4 && Math.abs(p.y - lastClick.y) < 4;
    lastClick = { t: Date.now(), x: p.x, y: p.y, mod: mod };
    if (p.y < RULER) {
      var mk = prefs.markers ? (state.snap.markers || []).filter(function (m) { return Math.abs(t2x(m.s) - p.x) < 6 && p.y >= 15 && p.y <= 29; })[0] : null;
      if (mk) { movePlayhead(mk.s); return; }
      state.drag = { ruler: true, snapped: null }; scrubTo(p.x, e.shiftKey); return;
    }
    if (state.tool === "hand") { state.drag = { hand: true, x0: e.clientX, y0: e.clientY, s0: state.view.start, v0: state.vScroll }; cv.style.cursor = "grabbing"; return; }
    if (state.tool === "zoom") { state.drag = { box: true, zoomBox: true, out: e.altKey, x0: p.x, y0: p.y, x1: p.x, y1: p.y }; return; }
    var hit = hitTest(p.x, p.y);
    if (state.tool === "forward" || state.tool === "backward") {
      var args = { from: t, back: state.tool === "backward", mode: "replace", linked: false }, row = rowAt(p.y);
      if (e.shiftKey && row) { args.kind = row.tr.k; args.track = row.tr.i; }
      select(args); return;
    }
    if (hit) {
      if (dbl) { openClip(hit, t); return; }
      if (e.shiftKey || e.metaKey) { select({ items: [itemArg(hit)], mode: "toggle", linked: prefs.linked && !e.altKey }); return; }
      goTo(t, hit, e.altKey); return;
    }
    state.drag = { box: true, x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey };
  });
  on(window, "mousemove", function (e) {
    var d = state.drag;
    if (d && d.grip) { setHeight(d.grip, d.h0 + e.clientY - d.y0); return; }
    if (d && d.zoom) { zoomDrag(e); return; }
    if (d && d.hand) { state.view.start = d.s0 - (e.clientX - d.x0) / state.view.pps; state.vScroll = d.v0 - (e.clientY - d.y0); clampView(); draw(); return; }
    if (d && d.vbar) { state.vScroll = d.v0 + (e.clientY - d.y0) * state.contentH / (cv.clientHeight - RULER); draw(); return; }
    var p = canvasXY(e);
    if (d && d.ruler) { scrubTo(p.x, e.shiftKey); return; }
    if (d && d.box) { d.x1 = p.x; d.y1 = p.y; draw(); return; }
    var tip = $("tip"), r = cv.getBoundingClientRect(), text = null;
    if ($("menu").style.display === "block") { tip.style.display = "none"; return; }
    if (live() && p.x >= 0 && p.x < r.width && p.y >= 0 && p.y < r.height) {
      if (p.y < RULER) {
        var mk = prefs.markers ? (state.snap.markers || []).filter(function (m) { return Math.abs(t2x(m.s) - p.x) < 6 && p.y >= 15 && p.y <= 29; })[0] : null;
        if (mk) text = "Marker " + tc(mk.s, state.snap.fps) + (mk.n ? "  " + mk.n : "") + (mk.cm ? "  " + mk.cm : "");
      } else {
        var hit = hitTest(p.x, p.y);
        if (hit) {
          var c = hit.c, extra = prefs.colour === "camera" && state.cams[c.p] ? " · " + state.cams[c.p] : LABELS[c.l] ? " · " + LABELS[c.l][0] : "";
          text = trackKey(hit.tr) + "  " + c.n + extra + "  " + tc(c.s, state.snap.fps) + " – " + tc(c.e, state.snap.fps) +
            (c.sp ? "  speed " + Math.round(c.sp * 100) + "%" : "") + (c.fx && c.fx.length ? "  fx: " + c.fx.join(", ") : "") + (c.d ? "  (disabled)" : "") + (c.off ? "  (media offline)" : "");
        }
      }
    }
    if (!text) { tip.style.display = "none"; return; }
    tip.textContent = text; tip.style.display = "block";
    tip.style.left = Math.min(e.clientX + 12, window.innerWidth - 370) + "px"; tip.style.top = Math.min(e.clientY + 14, window.innerHeight - 30) + "px";
  });
  on(window, "mouseup", function (e) {
    var d = state.drag; if (!d) return;
    state.drag = null;
    if (d.hand) { cv.style.cursor = "grab"; return; }
    if (d.ruler) { movePlayhead(state.pos); return; }
    if (d.box && d.zoomBox) {
      if (Math.abs(d.x1 - d.x0) < 4) zoomAt(d.out || e.altKey ? 1 / 1.6 : 1.6, x2t(d.x0), d.x0, true);
      else zoomRange(x2t(Math.min(d.x0, d.x1)), x2t(Math.max(d.x0, d.x1)));
      draw(); return;
    }
    if (d.box) {
      if (Math.abs(d.x1 - d.x0) < 3 && Math.abs(d.y1 - d.y0) < 3) { if (!d.add) select({ none: true }); draw(); return; }
      var items = clipsInBox(d.x0, d.y0, d.x1, d.y1).map(itemArg);
      draw();
      if (items.length || !d.add) select({ items: items, mode: d.add ? "add" : "replace", linked: prefs.linked });
    }
  });
  on($("vbar"), "mousedown", function (e) { state.drag = { vbar: true, y0: e.clientY, v0: state.vScroll }; e.preventDefault(); });
  on(cv, "wheel", function (e) {
    e.preventDefault(); if (!live()) return;
    var p = canvasXY(e);
    if (e.ctrlKey || e.metaKey || e.altKey) { zoomAt(Math.exp(-e.deltaY * 0.01), x2t(p.x), p.x, false); return; }
    var overflow = state.contentH > cv.clientHeight - RULER;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey || !overflow || p.y < RULER) {
      var dd = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      state.view.start += dd / state.view.pps; clampView();
    } else state.vScroll += e.deltaY;
    state.fitted = true; draw();
  }, { passive: false });
  // Zoom bar: drag the bar to scroll, its round ends to zoom; double-click to zoom to sequence.
  on($("zthumb"), "mousedown", function (e) {
    if (!live()) return;
    var h = e.target.classList.contains("h") ? (e.target.classList.contains("l") ? "l" : "r") : "m";
    var vis = cv.clientWidth / state.view.pps;
    state.drag = { zoom: h, x0: e.clientX, start0: state.view.start, end0: state.view.start + vis, total: Math.max(state.snap.end, state.view.start + vis) };
    e.preventDefault(); e.stopPropagation();
  });
  on($("ztrack"), "dblclick", function () { fit(true); });
  on(window, "keydown", function (e) {
    if (e.target && /^(SELECT|INPUT)$/.test(e.target.tagName)) return;
    if (!live()) return;
    var cmd = e.metaKey || e.ctrlKey, k = e.key, code = e.code, sh = e.shiftKey, alt = e.altKey, done = true;
    hideMenu();
    if (cmd && plus(e)) kindHeights("V", 1);
    else if (cmd && minus(e)) kindHeights("V", -1);
    else if (alt && plus(e)) kindHeights("A", 1);
    else if (alt && minus(e)) kindHeights("A", -1);
    else if (plus(e)) zoomKey(1.6);
    else if (minus(e)) zoomKey(1 / 1.6);
    else if (cmd && code === "KeyA") select(sh ? { none: true } : { all: true });
    else if (cmd && sh && code === "KeyE") togglePref("linked")();
    else if (cmd && sh && code === "KeyM") gotoMarker(-1);
    else if (cmd && code === "Digit0") toggleTargets("V");
    else if (cmd && code === "Digit9") toggleTargets("A");
    else if (cmd && k === "ArrowDown") selectNextClip(1);
    else if (cmd && k === "ArrowUp") selectNextClip(-1);
    else if (cmd) done = false;
    else if (alt && code === "KeyM") clearMarker();
    else if (alt && code === "KeyI") inout({ clearIn: true });
    else if (alt && code === "KeyO") inout({ clearOut: true });
    else if (alt && code === "KeyX") inout({ clearIn: true, clearOut: true });
    else if (alt) done = false;
    else if (k === "ArrowDown") step(1, sh);
    else if (k === "ArrowUp") step(-1, sh);
    else if (k === "ArrowRight") nudge(sh ? 5 : 1);
    else if (k === "ArrowLeft") nudge(sh ? -5 : -1);
    else if (k === "Home") { var s0 = selectedClips()[0]; movePlayhead(sh && s0 ? s0.c.s : 0); }
    else if (k === "End") { var s1 = selectedClips()[0]; movePlayhead(sh && s1 ? Math.max(s1.c.s, s1.c.e - frame()) : state.snap.end); }
    else if (k === "PageDown") pageView(1);
    else if (k === "PageUp") pageView(-1);
    else if (k === "\\") fit(true);
    else if (code === "KeyM") { if (sh) gotoMarker(1); else addMarker(); }
    else if (code === "KeyI") { if (sh) movePlayhead(state.snap.io ? state.snap.io.a : 0); else inout({ "in": state.pos }); }
    else if (code === "KeyO") { if (sh) movePlayhead(state.snap.io ? state.snap.io.b : state.snap.end); else inout({ out: state.pos }); }
    else if (code === "KeyX") markClip();
    else if (code === "KeyD") selectAtPlayhead(false);
    else if (code === "KeyS") togglePref("snap")();
    else if (code === "KeyV") setTool("select");
    else if (code === "KeyA") setTool(sh ? "backward" : "forward");
    else if (code === "KeyH") setTool("hand");
    else if (code === "KeyZ") setTool("zoom");
    else if (code === "Space") play(state.speed || playingInPremiere() ? 0 : 1);
    else if (code === "KeyK") play(0);
    else if (code === "KeyL") shuttle(1);
    else if (code === "KeyJ") shuttle(-1);
    else if (sh && code === "KeyT") { var top = topAt(state.pos); if (top && top.c.t === "nest") openClip(top, state.pos); else msg("No nest at the playhead."); }
    else if (k === "Escape") setTool("select");
    else done = false;
    if (done) e.preventDefault();
  });
  on(window, "resize", function () { if (state.view.pps && live() && Math.abs(state.view.pps - fitPps()) / fitPps() < 0.05) { state.view.pps = fitPps(); state.view.start = 0; } draw(); });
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
function scrubTo(x, forceSnap) {
  var raw = Math.max(0, Math.min(state.snap.end, x2t(x))), t = snapTime(raw, forceSnap);
  state.pos = t; if (state.drag) state.drag.snapped = t !== raw ? t : null;
  draw();
  if (scrubPending) return;
  scrubPending = true;
  act("go", { id: state.snap.id, t: state.pos }).then(function () { scrubPending = false; });
}

// Premiere takes keys like + - \ and Cmd+A for its own shortcuts before a panel sees them.
// CEP lets a panel claim keys while it has focus (CSInterface registerKeyEventsInterest, CEP
// 6.1+): a JSON string of Mac virtual key codes, each with its exact modifiers.
var MAC_KEYS = { A: 0x00, S: 0x01, D: 0x02, F: 0x03, H: 0x04, Z: 0x06, X: 0x07, V: 0x09, E: 0x0E, T: 0x11,
  Nine: 0x19, Equal: 0x18, Minus: 0x1B, Zero: 0x1D, O: 0x1F, I: 0x22, L: 0x25, J: 0x26, K: 0x28,
  Return: 0x24, Backslash: 0x2A, M: 0x2E, Space: 0x31, Escape: 0x35, KeypadPlus: 0x45, KeypadMinus: 0x4E,
  Home: 0x73, PageUp: 0x74, End: 0x77, PageDown: 0x79, Left: 0x7B, Right: 0x7C, Down: 0x7D, Up: 0x7E };
function keyInterest() {
  var out = [];
  Object.keys(MAC_KEYS).forEach(function (k) {
    for (var m = 0; m < 8; m++) {
      var o = { keyCode: MAC_KEYS[k] };
      if (m & 1) o.shiftKey = true; if (m & 2) o.altKey = true; if (m & 4) o.metaKey = true;
      out.push(o);
    }
  });
  return JSON.stringify(out);
}
function claimKeys(on) {
  try { var c = window.__adobe_cep__; if (c && c.registerKeyEventsInterest) c.registerKeyEventsInterest(on ? keyInterest() : ""); } catch (e) {}
}

window.PenyNav = {
  start: function () {
    drawButtons(); wire(); full(); claimKeys(true);
    timers.push(setInterval(poll, PLAY_POLL_MS));
    // playback ended in Premiere (no movement for a while) -> back to normal polling
    timers.push(setInterval(function () { if (state.speed && Date.now() - state.lastPosAt > 1500) { state.speed = 0; draw(); } }, 500));
  },
  stop: function () {
    timers.forEach(clearInterval); timers = [];
    listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); }); listeners = [];
    if (state.anim) cancelAnimationFrame(state.anim.raf);
    claimKeys(false);
  },
  _state: state, _parseTimecode: function (s) { return parseTimecode(s); }, _keyInterest: keyInterest // tests
};
