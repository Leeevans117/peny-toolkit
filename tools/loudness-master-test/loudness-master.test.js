// Master for YouTube, panel side, against a mocked Premiere + Media Encoder: each "queue" renders
// noise through the master's limiter settings with ffmpeg (Input Boost as gain, Maximum Amplitude
// as a brick-wall ceiling) and drops Media Encoder's done note, so the real measure.py and the
// real boost loop run. Covers the embedded mode the "Level dialogue + duck music" button uses
// (no bar of its own; steps and status go to the caller) and the button on its own as before.
//   node --test tools/loudness-master-test/loudness-master.test.js
var test = require("node:test"), assert = require("node:assert/strict");
var fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
var SKILL = path.join(__dirname, "..", "..", "skills", "loudness-master");
var FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].filter(fs.existsSync)[0];
var AME = "/tmp/peny-toolkit/ame";

function boostDb(v) { return (v - 2 / 3) * 150; }
function maxDb(v) { return (v - 1) * 100; }

// mix: dB the noise sits at before the limiter (about its integrated LUFS + 3).
function harness(mixDb) {
  var calls = [], progress = [], status = [], lim = { bypass: true, boost: 2 / 3, max: 1 }, n = 0;
  var home = fs.mkdtempSync(path.join(os.tmpdir(), "lm-")), real = os.homedir;
  os.homedir = function () { return home; };
  fs.mkdirSync(AME, { recursive: true });
  function evalSkill(p) {
    calls.push(p.action);
    if (p.action === "prepare") return Promise.resolve({ ok: true, details: { source: "Ep 1 TOOLKIT COPY", master: "Ep 1 TOOLKIT COPY MASTER YouTube TOOLKIT COPY", masterId: "m1", made: true, duration: 20, clips: [{ track: 0, nodeId: "n1" }] } });
    if (p.action === "limit") { lim = { bypass: p.bypass, boost: p.boost, max: p.max }; return Promise.resolve({ ok: true, details: { added: 0, clips: [{ boost: p.boost, max: p.max, matches: true }] } }); }
    if (p.action === "queue") {
      var g = lim.bypass ? 0 : boostDb(lim.boost), ceil = Math.pow(10, maxDb(lim.max) / 20), id = "job" + (++n);
      var af = "volume=" + (mixDb + g).toFixed(2) + "dB" + (lim.bypass ? "" : ",alimiter=limit=" + ceil.toFixed(4) + ":level=0:attack=1:release=20");
      cp.execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=20:c=pink:r=48000:a=0.5:seed=3", "-af", af, "-ac", "2", "-c:a", "pcm_f32le", p.path]);
      fs.writeFileSync(path.join(AME, id + ".json"), JSON.stringify({ ok: true, path: p.path }));
      return Promise.resolve({ ok: true, details: { jobId: id } });
    }
    if (p.action === "marker") return Promise.resolve({ ok: true, details: { name: p.name } });
    return Promise.resolve({ ok: false, error: "unknown " + p.action });
  }
  delete require.cache[require.resolve(path.join(SKILL, "panel.js"))];
  var mod = require(path.join(SKILL, "panel.js"))({ evalSkill: evalSkill, skillDir: SKILL, log: function () {},
    status: function (t) { status.push(t); }, progress: function (p) { progress.push(p); } });
  return { mod: mod, calls: calls, progress: progress, status: status, done: function () { os.homedir = real; } };
}

test("embedded: on target, steps and status go to the caller, no bar of its own", { skip: FFMPEG ? false : "no ffmpeg", timeout: 120000 }, async function () {
  var h = harness(3.5), steps = [], said = [];
  try {
    var r = await h.mod.actions.youtube({ embedded: true, onStep: function (id) { steps.push(id); }, onStatus: function (t) { said.push(t); } });
    assert.equal(r.ok, true, r.error);
    console.log("  " + r.summary);
    assert.ok(Math.abs(r.details.final.integrated + 14) <= 0.5, r.details.final.integrated);
    assert.ok(r.details.final.truePeak <= -1, r.details.final.truePeak);
    assert.deepEqual(h.progress, [], "no bar of its own");
    assert.deepEqual(h.status, [], "status went to the caller");
    assert.ok(said.length > 3);
    assert.equal(steps[0], "prepare"); assert.equal(steps[1], "before"); assert.equal(steps[steps.length - 1], "marker");
    assert.ok(steps.indexOf("pass 1") > 0);
    assert.equal(h.calls[0], "prepare");
  } finally { h.done(); }
});

test("on its own: draws its own bar as before", { skip: FFMPEG ? false : "no ffmpeg", timeout: 120000 }, async function () {
  var h = harness(3.5);
  try {
    var r = await h.mod.actions.youtube({});
    assert.equal(r.ok, true, r.error);
    assert.ok(h.progress.length > 0);
    assert.equal(h.progress[h.progress.length - 1].event, "finished");
    assert.ok(h.status.length > 3);
  } finally { h.done(); }
});
