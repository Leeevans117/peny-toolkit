// Slider inputs (Lee, 15 Dec 2026): renders the panel in jsdom and checks the sliders on the
// dialogue and music apps.  JSDOM=/path/to/node_modules/jsdom node tools/panel-test/sliders.test.js
var fs = require("fs"), path=require("path");
var { JSDOM } = require(process.env.JSDOM || "jsdom");
var EXT = process.env.EXT || require("path").join(__dirname, "..", "..");
var html = fs.readFileSync(EXT + "/index.html", "utf-8").replace(/<script[^>]*><\/script>/g, "");
var dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
var w = dom.window, bad = 0;
w.localStorage.setItem("penytoolkit.dialogue-and-music.dipDb", "-14db");
w.localStorage.setItem("penytoolkit.dialogue-and-music.tracks", "A5-A18");
w.localStorage.setItem("penytoolkit.dialogue-and-music.musicTracks", "A1-A3");
w.localStorage.setItem("penytoolkit.dialogue-and-music.target", "-14");
w.localStorage.setItem("penytoolkit.dialogue-and-music.peakMax", "");
w.require = require;
w.__adobe_cep__ = { getSystemPath: function () { return "file://" + EXT; }, getHostEnvironment: function () { return JSON.stringify({ appVersion: "26.3.2" }); },
  evalScript: function (s, cb) { setTimeout(function () { cb('{"ok":true,"summary":"x"}'); }, 5); }, addEventListener: function () {}, dispatchEvent: function () {} };
w.eval(fs.readFileSync(EXT + "/main.js", "utf-8"));
function ck(n, ok, x) { console.log((ok ? "ok - " : "NOT OK - ") + n + (x ? "  [" + x + "]" : "")); if (!ok) bad++; }
setTimeout(function () {
  var v = w.document.querySelector('.app[data-skill="dialogue-and-music"]');
  ck("view", !!v);
  var labs = [].map.call(v.querySelectorAll(".field .flabel"), function (l) { return l.textContent; });
  console.log(labs.join("\n"));
  ck("sliders", v.querySelectorAll('input[type=range]').length === 13, v.querySelectorAll('input[type=range]').length);
  ck("no text boxes", v.querySelectorAll('input[type=text]').length === 0, v.querySelectorAll('input[type=text]').length);
  ck("old -14db kept", labs.some(function (l) { return /under dialogue-14 dB$/.test(l); }));
  ck("music A1-A3 kept", labs.some(function (l) { return /Music tracksA1-A3$/.test(l); }));
  ck("blank peak -> default -1", labs.some(function (l) { return /peaks up to-1 dBFS$/.test(l); }));
  var to = v.querySelector('input[data-input="musicTracks.To"]'); to.value = "4"; to.dispatchEvent(new w.Event("input")); to.dispatchEvent(new w.Event("change"));
  ck("drag To saves A1-A4", w.localStorage.getItem("penytoolkit.dialogue-and-music.musicTracks") === "A1-A4");
  var fr = v.querySelector('input[data-input="musicTracks.From"]'); fr.value = "6"; fr.dispatchEvent(new w.Event("change"));
  ck("From past To swaps -> A4-A6", w.localStorage.getItem("penytoolkit.dialogue-and-music.musicTracks") === "A4-A6");
  var d = v.querySelector('input[data-input="downRamp"]'); d.value = "1.2"; d.dispatchEvent(new w.Event("input")); d.dispatchEvent(new w.Event("change"));
  ck("fade down 1.2 s", w.localStorage.getItem("penytoolkit.dialogue-and-music.downRamp") === "1.2" && /Fade down1.2 s$/.test(d.closest(".field").querySelector(".flabel").textContent));
  var ld = w.document.querySelector('.app[data-skill="level-dialogue"]');
  ck("level dialogue sliders 4", ld.querySelectorAll('input[type=range]').length === 4);
  var md = w.document.querySelector('.app[data-skill="music-duck"]');
  ck("duck music sliders 11", md.querySelectorAll('input[type=range]').length === 11);
  console.log(bad ? bad + " FAILED" : "ALL PASS"); process.exit(bad ? 1 : 0);
}, 1500);
