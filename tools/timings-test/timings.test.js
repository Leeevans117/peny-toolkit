// Offline tests for core/timings.js and StepTask's learning hook. Run: node tools/timings-test/timings.test.js
var assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
var T = require("../../core/timings.js");
var StepTask = require("../../core/steps.js").StepTask;
var passed = 0;
function test(name, fn) { fn(); passed++; console.log("ok - " + name); }
function near(a, b, tol, msg) { assert(Math.abs(a - b) <= tol, (msg || "") + " " + a + " vs " + b); }
var t0 = Date.parse("2026-12-01T10:00:00Z");
function run(m, x, secs, extra) {
  var r = { t: t0 + (run.n = (run.n || 0) + 1) * 60000, m: m, mi: { name: m, chip: m === "studio" ? "Apple M2 Ultra" : "Apple M2" }, skill: "colour-baseline",
    action: "apply", ok: true, ms: secs * 1000, size: x, steps: [{ id: "export", s: secs * 0.4 }, { id: "import", s: secs * 0.6 }], env: { place: "server" } };
  for (var k in (extra || {})) r[k] = extra[k];
  return r;
}

test("fits fixed + per clip on one Mac (10 and 100 clips)", function () {
  var L = new T.Learner([run("mini", 10, 5 + 10 * 0.5), run("mini", 100, 5 + 100 * 0.5), run("mini", 40, 5 + 40 * 0.5)]);
  var e = L.estimate("colour-baseline", "apply", "", 800, "mini");
  assert.strictEqual(e.how, "this Mac");
  near(e.seconds, 405, 0.5, "800 clips");
  near(e.a, 5, 0.01); near(e.b, 0.5, 0.001);
  near(L.estimate("colour-baseline", "apply", "import", 800, "mini").seconds, 243, 0.5, "step import");
});

test("10-clip and 800-clip runs no longer get the same guess", function () {
  var L = new T.Learner([run("mini", 10, 10), run("mini", 200, 105)]);
  var a = L.estimate("colour-baseline", "apply", "", 10, "mini").seconds, b = L.estimate("colour-baseline", "apply", "", 800, "mini").seconds;
  assert(b > a * 20, a + " / " + b);
});

test("a Mac that never ran a button borrows the other Mac's time, scaled by its speed", function () {
  var recs = [];
  // Both Macs ran Sound Pass: the mini takes twice as long.
  [20, 60, 120].forEach(function (x) {
    recs.push(run("studio", x, 2 + x * 0.2, { skill: "sound-pass", action: "run" }));
    recs.push(run("mini", x, 2 * (2 + x * 0.2), { skill: "sound-pass", action: "run" }));
  });
  // Only the Studio ran Colour.
  [10, 100].forEach(function (x) { recs.push(run("studio", x, 4 + x * 0.3)); });
  var L = new T.Learner(recs);
  near(L.speed.mini / L.speed.studio, 2, 0.05, "speed ratio");
  var e = L.estimate("colour-baseline", "apply", "", 50, "mini");
  assert.strictEqual(e.how, "other Macs");
  near(e.seconds, 2 * (4 + 50 * 0.3), 1.5, "borrowed");
  // A brand-new Mac with the Studio's chip gets the Studio's speed.
  var n = L.estimate("colour-baseline", "apply", "", 50, "newstudio", { chip: "Apple M2 Ultra" });
  near(n.seconds, 4 + 50 * 0.3, 1, "same chip");
});

test("one run on this Mac scales the all-Mac line", function () {
  var recs = [run("studio", 10, 7), run("studio", 100, 34), run("mini", 50, 40)];
  var L = new T.Learner(recs);
  var e = L.estimate("colour-baseline", "apply", "", 50, "mini");
  assert.strictEqual(e.how, "this Mac, scaled");
  near(e.seconds, 40, 0.5);
  near(L.estimate("colour-baseline", "apply", "", 100, "mini").seconds, 40 * (34 / (7 + (34 - 7) / 90 * 40)), 2, "scaled to 100");
});

test("newer runs count more", function () {
  var recs = [];
  for (var i = 0; i < 10; i++) recs.push(run("mini", 50, 100)); // old: slow
  for (i = 0; i < 10; i++) recs.push(run("mini", 50, 50));      // after an upgrade: fast
  var e = new T.Learner(recs).estimate("colour-baseline", "apply", "", 50, "mini");
  assert(e.seconds < 75, "estimate " + e.seconds);
});

test("same media place preferred when there are 2+ runs there", function () {
  var recs = [run("mini", 50, 30, { env: { place: "local" } }), run("mini", 50, 30, { env: { place: "local" } }),
    run("mini", 50, 90, { env: { place: "server" } }), run("mini", 50, 90, { env: { place: "server" } })];
  var L = new T.Learner(recs);
  near(L.estimate("colour-baseline", "apply", "", 50, "mini", { place: "server" }).seconds, 90, 1);
  near(L.estimate("colour-baseline", "apply", "", 50, "mini", { place: "local" }).seconds, 30, 1);
});

test("failed runs are not learned; unseen buttons give null", function () {
  var L = new T.Learner([run("mini", 50, 999, { ok: false })]);
  assert.strictEqual(L.estimate("colour-baseline", "apply", "", 50, "mini"), null);
  assert.strictEqual(L.estimate("magic-nest", "run", "", 1, "mini"), null);
  var p = L.estimate("magic-nest", "run", "x", 10, "mini", { prior: { a: 2, b: 1 } });
  near(p.seconds, 12, 0.01, "prior used");
});

test("slow-run flag", function () {
  assert.strictEqual(T.slowness(100, 90), null);
  assert.strictEqual(T.slowness(25, 10), null); // only 15 s more
  near(T.slowness(300, 100), 3, 0.001);
  assert.strictEqual(T.slowness(300, null), null);
});

test("status lines become stable steps", function () {
  var k = T.stepKey;
  assert.strictEqual(k('Reading the sound of "Tod 1"…'), k('Reading the sound of "Arly"…'));
  assert.strictEqual(k("Transcribing 20:00 of audio: 3 of 9 pieces (12 s)"), k("Transcribing 1:02:00 of audio: 8 of 9 pieces (80 s)"));
  assert.strictEqual(k("Scanning: Day 1 / A001"), k("Scanning: Day 2 / B004 / C"));
  assert.strictEqual(k("Finding who speaks: part 1 of 4 (0:00 onwards, 3 s so far)…"), k("Finding who speaks: part 4 of 4 (9:00 onwards, 40 s so far)…"));
  assert.notStrictEqual(k("Colour: exporting \"A\"…"), k("Colour: importing the graded copy…"));
  assert.notStrictEqual(k("Making the topic notes brief…"), k("Making the Cut copy of the sequence…"));
  near(T.stepFraction("Transcribing: 3 of 9 pieces"), 3 / 9, 1e-9);
  near(T.stepFraction("Building the interview audio (2/4)…"), 0.5, 1e-9);
  assert.strictEqual(T.stepFraction("Reading the sequence"), null);
});

test("media place from a path", function () {
  assert.strictEqual(T.mediaPlace("/Volumes/ampdata/Peny/2026/x.mov"), "server");
  assert.strictEqual(T.mediaPlace("/Volumes/2025_BU1_B/x.mov"), "drive");
  assert.strictEqual(T.mediaPlace("/Users/penymini1/x.mov"), "local");
});

test("StepTask takes learned times and hands its steps back", function () {
  var asked = [], got = null;
  StepTask.context = { estimate: function (id, size, prior) { asked.push([id, size, prior.a]); return id === "b" ? 40 : null; }, onDone: function (t) { got = t; } };
  var task = new StepTask({ title: "x", steps: [{ id: "a", label: "A" }, { id: "b", label: "B" }], size: 12, defaults: { a: { a: 1, b: 0 } } });
  StepTask.context = null;
  assert.deepStrictEqual(asked, [["a", 12, 1], ["b", 12, 2]]);
  assert.strictEqual(task.steps[0].expected, 1);
  assert.strictEqual(task.steps[1].expected, 40);
  task.step("a"); task.step("b"); task.done(true);
  assert.strictEqual(got.size, 12); assert.strictEqual(got.steps.length, 2); assert.strictEqual(got.steps[1].id, "b");
  // Without a context it works as before.
  var plain = new StepTask({ title: "x", steps: [{ id: "a", label: "A" }], size: 3, defaults: { a: { a: 1, b: 2 } } });
  assert.strictEqual(plain.steps[0].expected, 7);
  plain.step("a"); plain.done(true);
});

// ---- Store: this Mac's file + office server ----
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "timings-")); }
function waitFor(fn, cb, n) { n = n || 0; if (fn()) return cb(); if (n > 200) throw new Error("timed out"); setTimeout(function () { waitFor(fn, cb, n + 1); }, 10); }

var homeA = tmp(), homeB = tmp(), server = tmp(), share = path.join(server, "PenyToolkit", "timings");
var A = new T.Store({ home: homeA, shareDir: share, machine: { id: "mini", name: "Data's Mac mini", chip: "Apple M2" } });
// Server not mounted yet (its parent folder is missing): the run stays on this Mac.
A.record(run("mini", 10, 5));
waitFor(function () { return A.shareOk === false; }, function () {
  test("office server down: run kept on this Mac", function () {
    assert(fs.readFileSync(path.join(homeA, ".peny-toolkit", "timings.jsonl"), "utf-8").split("\n").filter(Boolean).length === 1);
    assert(!fs.existsSync(share));
  });
  fs.mkdirSync(path.join(server, "PenyToolkit"));
  A.record(run("mini", 100, 50));
  waitFor(function () { return A.shareOk === true && !A._syncing; }, function () {
    test("office server back: both runs copied, once", function () {
      var lines = fs.readFileSync(path.join(share, "mini.jsonl"), "utf-8").split("\n").filter(Boolean);
      assert.strictEqual(lines.length, 2);
      assert.strictEqual(JSON.parse(lines[0]).mi.name, "Data's Mac mini");
    });
    A.sync(function () {
      test("syncing again adds nothing", function () { assert.strictEqual(fs.readFileSync(path.join(share, "mini.jsonl"), "utf-8").split("\n").filter(Boolean).length, 2); });
      var B = new T.Store({ home: homeB, shareDir: share, machine: { id: "studio", name: "Mac Studio", chip: "Apple M2 Ultra" } });
      assert.strictEqual(B.estimate("colour-baseline", "apply", "", 50), null);
      B.load(function (n) {
        test("another Mac learns from this Mac's runs", function () {
          assert.strictEqual(n, 1);
          var e = B.estimate("colour-baseline", "apply", "", 50);
          assert.strictEqual(e.how, "other Macs");
          near(e.seconds, 25, 0.5);
          assert.strictEqual(B.macs(), 2);
          var rows = B.learner.table("studio");
          assert.strictEqual(rows.length, 1); assert.strictEqual(rows[0].runs, 2); assert.strictEqual(rows[0].name, "Data's Mac mini");
        });
        test("a broken line in a server file is skipped", function () {
          fs.appendFileSync(path.join(share, "mini.jsonl"), "{not json\n");
          var C = new T.Store({ home: tmp(), shareDir: share, machine: { id: "c" } });
          C.load(function () {});
        });
        console.log("\n" + passed + " passed");
      });
    });
  });
});
