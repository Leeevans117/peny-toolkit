/* Peny Transcripts: a small Premiere UXP add-on (Lee, 11 Dec 2026).
 *
 * The Peny Toolkit is a CEP panel (ExtendScript), which cannot read Premiere's own
 * transcripts: only the UXP API can (premierepro Transcript.exportToJSON, Premiere 25.6+;
 * Transcript.hasTranscript, 26.3+). This add-on hands them over through files:
 *
 *   /tmp/peny-toolkit/premiere-transcripts/alive.json          written every 5 s while it runs
 *   /tmp/peny-toolkit/premiere-transcripts/requests/<id>.json  {id, paths: [media file paths]}
 *   /tmp/peny-toolkit/premiere-transcripts/responses/<id>.json {id, project, results: [
 *        {path, found, has, json, error}]}  json = Premiere's transcript JSON string
 *
 * It only reads: nothing in the project is changed, nothing is transcribed, nothing saved.
 * UXP fs treats a plain path as "file:" (needs localFileSystem fullAccess in the manifest). */

const fs = require("fs");
const ppro = require("premierepro");

const VERSION = "1.0.0";
const ROOT = "/tmp/peny-toolkit/premiere-transcripts";
const REQ = ROOT + "/requests", RES = ROOT + "/responses";
let busy = false, served = 0, lastNote = "", lastAlive = 0;

function show(state, last) {
  try {
    const s = document.getElementById("state"), l = document.getElementById("last");
    if (s && state) s.textContent = state;
    if (l && last) l.textContent = last;
  } catch (e) {}
}

async function ensureDirs() {
  for (const d of ["/tmp/peny-toolkit", ROOT, REQ, RES]) {
    try { await fs.mkdir(d); } catch (e) { /* already there */ }
  }
}

async function writeJson(file, obj) {
  // Written under another name and renamed, so the Toolkit never reads half a file.
  await fs.writeFile(file + ".part", JSON.stringify(obj), { encoding: "utf-8" });
  try { await fs.unlink(file); } catch (e) {}
  await fs.rename(file + ".part", file);
}

function key(p) { return String(p || "").normalize("NFC").toLowerCase(); }

// Every clip project item in the active project by its media path (lower case: macOS paths
// are case-insensitive). Sequences are left out.
async function clipsByPath(project) {
  const out = {}, queue = await (await project.getRootItem()).getItems();
  while (queue.length) {
    const item = queue.shift();
    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) {
      const folder = ppro.FolderItem.cast(item);
      if (folder) queue.push(...(await folder.getItems()));
      continue;
    }
    let isSeq = false;
    try { isSeq = await clip.isSequence(); } catch (e) {}
    if (isSeq) continue;
    let p = "";
    try { p = await clip.getMediaFilePath(); } catch (e) {}
    if (p && !out[key(p)]) out[key(p)] = clip;
  }
  return out;
}

async function answer(file) {
  let req = null;
  try { req = JSON.parse(await fs.readFile(REQ + "/" + file, { encoding: "utf-8" })); } catch (e) {}
  try { await fs.unlink(REQ + "/" + file); } catch (e) {}
  if (!req || !req.id) return;
  const res = { id: req.id, at: Date.now(), version: VERSION, project: null, results: [], error: null };
  try {
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error("no project open");
    res.project = project.name;
    const clips = await clipsByPath(project);
    for (const p of req.paths || []) {
      const r = { path: p, found: false, has: null, json: null, error: null };
      const clip = clips[key(p)];
      if (clip) {
        r.found = true;
        try {
          if (typeof ppro.Transcript.hasTranscript === "function") r.has = !!(await ppro.Transcript.hasTranscript(clip));
          if (r.has !== false) {
            const j = await ppro.Transcript.exportToJSON(clip);
            r.json = j ? String(j) : null;
            if (r.has === null) r.has = !!r.json;
          }
        } catch (e) { r.error = String(e && e.message || e); }
      }
      res.results.push(r);
    }
  } catch (e) { res.error = String(e && e.message || e); }
  await writeJson(RES + "/" + req.id + ".json", res);
  served++;
  const got = res.results.filter(r => r.json).length;
  lastNote = new Date().toLocaleTimeString() + ": " + got + " of " + res.results.length + " clips had a transcript" + (res.error ? " (" + res.error + ")" : "");
  show(null, lastNote);
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    await ensureDirs();
    if (Date.now() - lastAlive > 4000) {
      await writeJson(ROOT + "/alive.json", { at: Date.now(), version: VERSION, served: served });
      lastAlive = Date.now();
    }
    const files = (await fs.readdir(REQ)).filter(f => /\.json$/.test(f));
    for (const f of files) await answer(f);
    show("Peny Transcripts: running (v" + VERSION + ")", null);
  } catch (e) {
    show("Peny Transcripts: problem: " + (e && e.message || e), null);
  }
  busy = false;
}

try {
  require("uxp").entrypoints.setup({
    panels: { transcripts: { show() { tick(); } } }
  });
} catch (e) {}
setInterval(tick, 1000);
tick();
