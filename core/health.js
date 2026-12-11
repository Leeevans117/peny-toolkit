/* Peny Toolkit: health check (Lee, 11 Dec 2026: "every button seems to come with an issue"
 * on Macs other than the one a change was made on).
 *
 * The V number says which panel code a Mac runs. It does not say whether the programs and AI
 * models the buttons need are there, or whether the Mac has stopped taking updates. Both
 * failed silently before: Find answers on a Mac without its Ollama model put one "Answer"
 * marker on and cut nothing; a checkout left on a test branch or with uncommitted changes, or
 * an office server that is not connected, stops updates with only a line in a log file.
 *
 * check(extRoot, home, cb) -> cb({ problems: [{ text, fix, buttons }], notes: [text], at })
 *   problems: something a button needs is missing, or this Mac is behind / off main.
 *   notes:    worth knowing, nothing broken (e.g. office server not connected right now).
 * Everything is async with time limits: a dropped network volume must never freeze the panel. */

var fs = require("fs");
var path = require("path");
var childProcess = require("child_process");

var GITS = ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"];
var DEFAULT_RELEASES = "/Volumes/ampdata/Peny/Claude/PenyToolkit/releases";
var REDLINE = ["/Applications/REDCINE-X Professional/REDCINE-X PRO.app/Contents/MacOS/REDline", "/usr/local/bin/REDline"];

function support(home) { return path.join(home, "Library", "Application Support", "PenyToolkit"); }
function bundled(home, name) { return path.join(support(home), "bin", name); }
function candidates(home, name, extra) {
  return [bundled(home, name), "/opt/homebrew/bin/" + name, "/usr/local/bin/" + name].concat(extra || []);
}

// Calls cb(value) once: with the real answer, or with fallback after ms.
function limit(ms, fallback, start) {
  return function (cb) {
    var done = false, t = setTimeout(function () { if (!done) { done = true; cb(fallback); } }, ms);
    start(function (v) { if (!done) { done = true; clearTimeout(t); cb(v); } });
  };
}
function firstExisting(list, cb) {
  var i = 0;
  (function next() {
    if (i >= list.length) return cb(null);
    var p = list[i++];
    fs.access(p, fs.constants.X_OK, function (err) { if (!err) cb(p); else next(); });
  }());
}
function exists(p, cb) { fs.access(p, function (err) { cb(!err); }); }
function readText(p, cb) { fs.readFile(p, "utf-8", function (err, t) { cb(err ? null : t); }); }
function readJson(p, cb) { readText(p, function (t) { var j = null; try { j = t && JSON.parse(t); } catch (e) {} cb(j); }); }
function run(bin, args, ms, cb) {
  childProcess.execFile(bin, args, { timeout: ms }, function (err, out) { cb(err ? null : String(out).trim()); });
}
function git(repo, args, cb) {
  firstExisting(GITS, function (bin) {
    if (!bin) return cb(null);
    run(bin, ["-c", "safe.directory=*", "-C", repo].concat(args), 10000, cb);
  });
}

// The Ollama models Find answers can use, read from pipeline.js so this never drifts from it.
function wantedModels(extRoot) {
  try {
    var p = require(path.join(extRoot, "skills", "interview-selects", "pipeline.js"));
    if (p.wantedModels) return p.wantedModels();
    return [p.MODEL];
  } catch (e) { return []; }
}
function ollamaManifest(home, name) {
  var root = process.env.OLLAMA_MODELS || path.join(home, ".ollama", "models");
  var bits = name.split(":");
  return path.join(root, "manifests", "registry.ollama.ai", "library", bits[0], bits[1] || "latest");
}

function check(extRoot, home, cb) {
  var problems = [], notes = [], jobs = [];
  function add(text, fix, buttons) { problems.push({ text: text, fix: fix || "", buttons: buttons || "" }); }

  // ---- Programs the buttons run ----
  jobs.push(function (done) {
    firstExisting(candidates(home, "ffmpeg"), function (p) {
      if (!p) add("ffmpeg is missing", "Run the Peny Toolkit installer from the office server again.", "Ingest, Proxies, Sync, Sound, Interviews, Offline Check");
      done();
    });
  });
  jobs.push(function (done) {
    firstExisting(candidates(home, "python3", ["/usr/bin/python3"]), function (p) {
      if (!p) { add("python3 is missing", "Run the Peny Toolkit installer from the office server again.", "Sync, Sound Pass, Colour, Multicam, Master"); return done(); }
      limit(15000, "slow", function (k) { run(p, ["-c", "import numpy"], 15000, function (out) { k(out === null ? "no" : "yes"); }); })(function (r) {
        if (r === "no") add("python3 has no numpy (" + p + ")", "Run the Peny Toolkit installer from the office server again (its python3 has numpy).", "Sync, Sound Pass, Colour, Multicam");
        done();
      });
    });
  });
  jobs.push(function (done) {
    firstExisting(candidates(home, "whisper-cli"), function (p) {
      if (!p) add("whisper-cli is missing", "Run the Peny Toolkit installer from the office server again.", "Interviews: Find answers, Remove ums");
      done();
    });
  });
  jobs.push(function (done) {
    firstExisting(candidates(home, "ollama"), function (p) {
      if (!p) add("Ollama (the local AI) is missing", "Run the Peny Toolkit installer from the office server again.", "Interviews: Find answers");
      done();
    });
  });

  // ---- Models ----
  ["ggml-large-v3-turbo.bin", "ggml-silero-v5.1.2.bin"].forEach(function (m) {
    jobs.push(function (done) {
      exists(path.join(home, "PenyToolkit-scratch", "whisper-models", m), function (ok) {
        if (!ok) add("Whisper model " + m + " is missing", "Run the Peny Toolkit installer from the office server again (it copies the models).", "Interviews: Find answers, Remove ums");
        done();
      });
    });
  });
  jobs.push(function (done) {
    var want = wantedModels(extRoot), have = [], left = want.length;
    if (!left) return done();
    want.forEach(function (m) {
      exists(ollamaManifest(home, m), function (ok) {
        if (ok) have.push(m);
        if (--left) return;
        if (!have.length) add("AI model " + want[0] + " is missing (Find answers would put one marker on and cut nothing)",
          "In Terminal: ollama pull " + want[0] + "  (or run the installer from the office server again)", "Interviews: Find answers");
        done();
      });
    });
  });
  // Premiere's own transcripts reach Find answers through the Peny Transcripts add-on
  // (uxp/peny-transcripts): without it, whisper is used (works, just slower).
  jobs.push(function (done) {
    readJson("/tmp/peny-toolkit/premiere-transcripts/alive.json", function (a) {
      if (!a || !a.at || Date.now() - a.at > 60000) notes.push("The Peny Transcripts add-on is not running, so Find answers makes its own transcript (whisper). Updates install it by themselves (see ~/Library/Logs/PenyToolkit-addon.log); after that restart Premiere, and if it still doesn't start, open Window > UXP Plugins > Peny Transcripts once.");
      done();
    });
  });
  jobs.push(function (done) {
    firstExisting(REDLINE, function (p) {
      if (!p) notes.push("REDline is not installed: RED proxies and RED sound for Sync need it (install REDCINE-X PRO).");
      done();
    });
  });

  // ---- Is this Mac taking updates? ----
  jobs.push(function (done) {
    readJson(path.join(extRoot, "VERSION.json"), function (ver) {
      if (!ver) { add("This panel has no version file", "Run the installer from the office server again."); return done(); }
      if (ver.repo) return checkout(ver, done);
      release(ver, done);
    });
  });

  // Installed from a git checkout (developer Macs and the build Mac).
  function checkout(ver, done) {
    git(ver.repo, ["rev-parse", "--abbrev-ref", "HEAD"], function (branch) {
      if (branch === null) { notes.push("Could not read the checkout " + ver.repo + "."); return done(); }
      if (branch !== "main") add("This Mac runs a test build from branch \"" + branch + "\", not main: it does not take updates",
        "Ask Claude to put this Mac back on main (or merge the branch).");
      git(ver.repo, ["status", "--porcelain", "--untracked-files=no"], function (st) {
        if (st) add("This Mac's checkout has changes that are not committed: it does not take updates and other Macs don't have them",
          "Ask Claude to commit them to main (or throw them away).");
        git(ver.repo, ["rev-list", "--left-right", "--count", "HEAD...origin/main"], function (lr) {
          var m = /^(\d+)\s+(\d+)$/.exec(lr || "");
          if (m && branch === "main" && +m[2] > 0) add("This Mac is " + m[2] + " commit(s) behind main", "Press Check for updates (down arrow at the top).");
          if (m && branch === "main" && +m[1] > 0) add("This Mac has " + m[1] + " commit(s) that are not on GitHub yet, so other Macs don't have them", "Press Check for updates (it pushes them).");
          serverVsGitHub(ver, done);
        });
      });
    });
  }

  // Installer Macs only get what the office server has, and the build Mac (Mac Studio)
  // publishes only while its Toolkit panel is open. A checkout Mac can see GitHub, so it
  // says when the server is behind it.
  function serverVsGitHub(ver, done) {
    limit(8000, null, function (k) { readJson(path.join(DEFAULT_RELEASES, "version.json"), k); })(function (srv) {
      if (!srv || !srv.commit) return done();
      git(ver.repo, ["rev-parse", "--short", "origin/main"], function (head) {
        if (!head || head === srv.commit) return done();
        git(ver.repo, ["rev-list", "--count", srv.commit + "..origin/main"], function (n) {
          if (n && +n > 0) add("The office server is " + n + " commit(s) behind GitHub, so installer Macs don't have the latest " +
            "(the server has " + (srv.v || srv.commit) + ")", "Open Premiere and the Toolkit panel on the Mac Studio: it publishes within a minute.");
          done();
        });
      });
    });
  }

  // Installed by the one-click installer: compare with the office server's newest release.
  function release(ver, done) {
    readText(path.join(support(home), "update.conf"), function (conf) {
      var m = /PENY_RELEASES="([^"]*)"/.exec(conf || ""), where = m && m[1] ? m[1] : DEFAULT_RELEASES;
      if (/^https?:/.test(where)) return done();
      readJson(path.join(support(home), "installed.json"), function (inst) {
        limit(8000, "timeout", function (k) { readJson(path.join(where, "version.json"), function (j) { k(j); }); })(function (srv) {
          if (!srv || srv === "timeout") { notes.push("Office server not connected: this Mac can't check for updates right now."); return done(); }
          var haveBuild = +((inst && inst.build) || ver.build || 0), newBuild = +(srv.build || 0);
          if (newBuild > haveBuild) add("This Mac is behind: the office server has " + (srv.v || srv.version) + ", this Mac has " + (ver.v || ver.version || "an older one"),
            "Keep the panel open for a minute, or press Check for updates (down arrow at the top).");
          done();
        });
      });
    });
  }

  var left = jobs.length;
  jobs.forEach(function (j) {
    var once = false;
    try { j(function () { if (once) return; once = true; if (--left === 0) cb({ problems: problems, notes: notes, at: Date.now() }); }); }
    catch (e) { if (!once) { once = true; notes.push("Health check step failed: " + e.message); if (--left === 0) cb({ problems: problems, notes: notes, at: Date.now() }); } }
  });
}

function summary(h) {
  if (!h.problems.length) return "";
  return h.problems.length === 1 ? "1 problem on this Mac" : h.problems.length + " problems on this Mac";
}
function details(h) {
  return h.problems.map(function (p) { return "• " + p.text + (p.buttons ? " [" + p.buttons + "]" : "") + (p.fix ? ". Fix: " + p.fix : ""); })
    .concat(h.notes.map(function (n) { return "• " + n; })).join("\n");
}

module.exports = { check: check, summary: summary, details: details };
