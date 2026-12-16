"""Duck music under dialogue: where the NAT track really holds speech.

Reads a job on stdin, prints JSON on stdout:
  {"ffmpeg": path, "work": folder for the track wav,
   "clips": [{"id", "start", "end" (sequence s), "gainDb", "volume": [[t, dB], ...] (sequence s,
              one pair = static), "pieces": [{"media", "in" (source s), "start", "end", "speed"}]}]}
  -> {"clips": [{"id", "floor", "regions": [[a, b], ...], "frames": n}], "settings": {...}}
The NAT track is rebuilt from the source files: every piece decoded with ffmpeg from its in
point (sped up or slowed with atempo when speed is not 1), mono 16 kHz, times the clip's gain
and Volume (keyframes interpolated in dB), at its place in the sequence. A clip from a nested
sequence has one piece per clip inside it. Not Premiere's render: effects, pan and channel
maps are not applied.

A 100 ms frame counts as speech when all of these hold:
  - its momentary loudness (EBU R128 M, 400 ms, from ffmpeg's ebur128, as in Sound Pass's
    measure.py) is at least FLOOR_UP dB over the noise floor of the clip's recording and over
    ABS_MIN LUFS, so room tone and hiss never count. The floor is the 10th percentile of the
    momentary loudness over the part of the source the clip uses plus CONTEXT s either side
    (a short clip that is all speech has no quiet moments of its own: tuned on Ep 1, where
    the clip-only floor missed 9 of 11 NAT lines Lee had ducked for);
  - at least VOICE_SHARE of its energy (averaged over 0.5 s) is in the voice band
    (300-3400 Hz), so wind, rumble and broadband hiss do not count;
  - Silero VAD (Level Dialogue's speech.py, numpy) gives it a speech probability of at least
    VAD_MIN.
Speech frames closer than MERGE_GAP s are joined, then regions shorter than MIN_REGION s
are dropped. Tuned on Lee's Episode 1 NAT clips (12 Dec 2026, see the PR).
"""
import json, os, subprocess, sys, tempfile
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "level-dialogue"))
import speech  # noqa: E402  Silero VAD in numpy (MIT)

SR = 16000
HOP = 0.1
FLOOR_PCT = 10
FLOOR_UP = 6.0     # dB over the floor. Ep 1 (12 Dec 2026): 10 / 8 / 6 caught 55 / 60 / 64 % of the NAT
                   # time Lee ducked for, 79 % of the speech found sat in his dips at all three.
ABS_MIN = -45.0
VOICE = (300.0, 3400.0)
VOICE_SHARE = 0.5
VAD_MIN = 0.5
MERGE_GAP = 0.3
CONTEXT = 10.0     # s of the source either side of a clip used for its noise floor
VOICE_SMOOTH = 5   # frames (0.5 s) the voice-band share is averaged over
MIN_REGION = 0.3


def build(job):
    """The NAT track as one float array at sequence time (16 kHz), each clip's noise floor
    (LUFS, from CONTEXT s of its source either side of what the clip uses) and what was left out."""
    ff = job.get("ffmpeg", "ffmpeg")
    work = job.get("work") or tempfile.gettempdir()
    end = max([float(c["end"]) for c in job["clips"]] + [0])
    x = np.zeros(int(end * SR) + SR, np.float32)
    missing, floors = [], {}
    for c in job["clips"]:
        vol = c.get("volume") or [[c["start"], 0.0]]
        kt = np.array([float(v[0]) for v in vol]); kd = np.array([-120.0 if v[1] is None else float(v[1]) for v in vol])
        ctx_m = []
        for p in c.get("pieces") or []:
            a, b, sp = float(p["start"]), float(p["end"]), float(p.get("speed") or 1)
            if b - a < 0.02:
                continue
            if not p.get("media") or not os.path.exists(p["media"]):
                missing.append({"id": c["id"], "media": p.get("media"), "why": "file not found"}); continue
            af = "aresample=%d" % SR
            if abs(sp - 1) > 1e-6:
                af = "atempo=%.6f,%s" % (min(100, max(0.5, sp)), af)
            src_in = max(0.0, float(p["in"]))
            c0 = max(0.0, src_in - CONTEXT * sp)
            r = subprocess.run([ff, "-v", "error", "-ss", "%.4f" % c0, "-t", "%.4f" % ((b - a) * sp + src_in - c0 + CONTEXT * sp), "-i", p["media"],
                                "-vn", "-ac", "1", "-af", af, "-f", "f32le", "-"], capture_output=True)
            y = np.frombuffer(r.stdout, np.float32)
            if r.returncode or not len(y):
                missing.append({"id": c["id"], "media": p["media"], "why": "ffmpeg: " + r.stderr.decode(errors="replace")[-160:]}); continue
            lead = int(round((src_in - c0) / sp * SR))          # samples of context before the clip's part
            # Levels at sequence time; the context gets the clip's first / last level.
            t_all = a + (np.arange(len(y)) - lead) / SR
            lv = float(c.get("gainDb") or 0) + (np.interp(t_all, kt, kd) if len(kt) > 1 else kd[0])
            y = y * (10 ** (lv / 20)).astype(np.float32)
            i0 = int(round(a * SR)); n = max(0, min(len(y) - lead, int(round((b - a) * SR)), len(x) - i0))
            x[i0:i0 + n] += y[lead:lead + n]
            cw = os.path.join(work, "nat-context.wav")
            write_wav(cw, y)
            mc = momentary(ff, cw)
            ctx_m.extend([v for v in mc[3:] if np.isfinite(v) and v > -70])
        if ctx_m:
            floors[c["id"]] = float(np.percentile(ctx_m, FLOOR_PCT))
    return x, missing, floors


def write_wav(path, x):
    import wave
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def decode(ffmpeg, wav):
    r = subprocess.run([ffmpeg, "-v", "error", "-i", wav, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32)


def momentary(ffmpeg, wav):
    """M (LUFS) every 100 ms; value i covers i*0.1-0.3 .. i*0.1+0.1 s (as measure.py)."""
    fd, txt = tempfile.mkstemp(suffix=".txt")
    os.close(fd)
    try:
        subprocess.run([ffmpeg, "-v", "error", "-i", wav, "-af", "aformat=channel_layouts=mono,ebur128=metadata=1,"
                        "ametadata=mode=print:key=lavfi.r128.M:file=" + txt, "-f", "null", "-"], check=True)
        with open(txt) as f:
            v = [float(l.split("=", 1)[1]) for l in f if l.startswith("lavfi.r128.M=")]
    finally:
        try: os.remove(txt)
        except OSError: pass
    return np.array(v, np.float64)


def frame_m(m, n):
    """Momentary loudness centred on each 100 ms frame k (k*0.1 .. k*0.1+0.1): value index k+2."""
    out = np.full(n, -120.0)
    idx = np.arange(n) + 2
    ok = idx < len(m)
    out[ok] = m[idx[ok]]
    return np.where(np.isfinite(out), out, -120.0)


def voice_share(x, n):
    L = int(SR * HOP)
    fr = np.zeros((n, L), np.float32)
    k = min(n, len(x) // L)
    fr[:k] = x[:k * L].reshape(k, L)
    spec = np.abs(np.fft.rfft(fr * np.hanning(L), axis=1)) ** 2
    f = np.fft.rfftfreq(L, 1.0 / SR)
    tot = spec[:, (f >= 60)].sum(axis=1) + 1e-20
    return spec[:, (f >= VOICE[0]) & (f <= VOICE[1])].sum(axis=1) / tot


def vad_frames(x, a, b):
    """Silero probability per 100 ms frame of x[a*SR:b*SR], peak-normalised like speech.classify."""
    seg = x[int(a * SR):int(b * SR)]
    n = int(round((b - a) / HOP))
    if not len(seg) or np.abs(seg).max() < 1e-5:
        return np.zeros(n)
    p = speech.probs(seg * min(0.5 / np.abs(seg).max(), 100))
    t = (np.arange(len(p)) + 0.5) * 512 / SR
    out = np.zeros(n)
    for k in range(n):
        sel = p[(t >= k * HOP) & (t < (k + 1) * HOP)]
        out[k] = sel.max() if len(sel) else (p[min(len(p) - 1, int(k * HOP * SR / 512))] if len(p) else 0)
    return out


def regions(mask, a):
    """Frame mask -> [[start, end]] sequence seconds, merged across MERGE_GAP, min MIN_REGION."""
    out = []
    k = 0
    n = len(mask)
    while k < n:
        if not mask[k]:
            k += 1; continue
        j = k
        while j < n and mask[j]: j += 1
        s, e = a + k * HOP, a + j * HOP
        if out and s - out[-1][1] < MERGE_GAP - 1e-9: out[-1][1] = e
        else: out.append([s, e])
        k = j
    return [[round(s, 2), round(e, 2)] for s, e in out if e - s >= MIN_REGION - 1e-9]


def analyse(job):
    ff = job.get("ffmpeg", "ffmpeg")
    if job.get("wav"):
        x, missing, wav, floors = decode(ff, job["wav"]), [], job["wav"], {}
    else:
        x, missing, floors = build(job)
        wav = os.path.join(job.get("work") or tempfile.gettempdir(), "nat-track.wav")
        write_wav(wav, x)
    m = momentary(ff, wav)
    n_all = int(len(x) / SR / HOP)
    M = frame_m(m, n_all)
    VS = voice_share(x, n_all)
    if VOICE_SMOOTH > 1:
        VS = np.convolve(VS, np.ones(VOICE_SMOOTH) / VOICE_SMOOTH, mode="same")
    res = []
    for c in job["clips"]:
        a, b = float(c["start"]), float(c["end"])
        k0, k1 = max(0, int(round(a / HOP))), min(n_all, int(round(b / HOP)))
        if k1 - k0 < 1:
            res.append({"id": c["id"], "floor": None, "regions": [], "frames": 0}); continue
        mm, vs = M[k0:k1], VS[k0:k1]
        live = mm[mm > -70]
        floor = floors.get(c["id"])
        if floor is None:
            # No source to read the floor from (a rendered NAT track, 15 Dec 2026): CONTEXT s
            # of the render either side of the clip, as the source would have given.
            c0, c1 = max(0, k0 - int(CONTEXT / HOP)), min(n_all, k1 + int(CONTEXT / HOP))
            wide = M[c0:c1]; wide = wide[wide > -70]
            pool = wide if len(wide) >= len(live) else live
            floor = float(np.percentile(pool, FLOOR_PCT)) if len(pool) else -70.0
        loud = (mm > floor + FLOOR_UP) & (mm > ABS_MIN)
        vad = vad_frames(x, k0 * HOP, k1 * HOP)[:k1 - k0] if (loud.any() or job.get("debug")) else np.zeros(k1 - k0)
        mask = loud & (vs >= VOICE_SHARE) & (vad >= VAD_MIN)
        rec = {"id": c["id"], "floor": round(floor, 1), "regions": regions(mask, k0 * HOP), "frames": int(k1 - k0), "live": int(len(live))}
        if job.get("debug"):
            rec["debug"] = {"M": [round(v, 1) for v in mm], "voice": [round(float(v), 2) for v in vs], "vad": [round(float(v), 2) for v in vad]}
        res.append(rec)
    return {"clips": res, "missing": missing, "wav": wav, "settings": {"floorPct": FLOOR_PCT, "floorUp": FLOOR_UP, "absMin": ABS_MIN, "voice": VOICE,
                                        "voiceShare": VOICE_SHARE, "vadMin": VAD_MIN, "mergeGap": MERGE_GAP, "minRegion": MIN_REGION}}


# Where a dialogue line's last word ends (Lee, 16 Dec 2026: the music rose from the clip's end,
# after its room-tone tail; on his Ep 4 he starts the rise where the speech stops). Measured on
# his four hand-fixed lines (00140_Wireless_PRO, 1:24-1:59): his rise starts 0.15 s after, 0.19 s
# after, 0.25 s before and 0.12 s after the last 100 ms frame 10 dB over the clip's floor. The
# NAT detector above heard no speech at all in two of those lines (it is tuned to skip quiet
# NAT), so dialogue ends use this simpler, lav-level rule. Errs late: a breath or a soft tail
# counts as speech, so the music never rises over the last word.
END_UP = 10.0      # dB over the clip's own floor
END_RUN = 2        # frames (0.2 s) of such sound needed to count
END_HOLD = 6.0     # dB over the floor that keeps a soft tail straight after them


def ends(job):
    """{"ends": {id: sequence seconds of the last word's end, or None}, "missing": [...]}. Each
    clip decoded on its own (its pieces, gain and Volume), 16 kHz mono, 100 ms RMS frames; the
    floor is the clip's 10th percentile, at most 12 dB under its median (a line that is all
    speech has no quiet frames of its own)."""
    ff = job.get("ffmpeg", "ffmpeg")
    out, missing = {}, []
    for c in job["clips"]:
        a0, b0 = float(c["start"]), float(c["end"])
        x = np.zeros(max(1, int((b0 - a0) * SR)), np.float32); ok = False
        vol = c.get("volume") or [[a0, 0.0]]
        kt = np.array([float(v[0]) for v in vol]); kd = np.array([-120.0 if v[1] is None else float(v[1]) for v in vol])
        for p in c.get("pieces") or []:
            a, b, sp = float(p["start"]), float(p["end"]), float(p.get("speed") or 1)
            if b - a < 0.02:
                continue
            if not p.get("media") or not os.path.exists(p["media"]):
                missing.append({"id": c["id"], "media": p.get("media"), "why": "file not found"}); continue
            af = "aresample=%d" % SR
            if abs(sp - 1) > 1e-6:
                af = "atempo=%.6f,%s" % (min(100, max(0.5, sp)), af)
            r = subprocess.run([ff, "-v", "error", "-ss", "%.4f" % max(0.0, float(p["in"])), "-t", "%.4f" % ((b - a) * sp), "-i", p["media"],
                                "-vn", "-ac", "1", "-af", af, "-f", "f32le", "-"], capture_output=True)
            y = np.frombuffer(r.stdout, np.float32)
            if r.returncode or not len(y):
                missing.append({"id": c["id"], "media": p["media"], "why": "ffmpeg: " + r.stderr.decode(errors="replace")[-160:]}); continue
            t = a + np.arange(len(y)) / SR
            lv = float(c.get("gainDb") or 0) + (np.interp(t, kt, kd) if len(kt) > 1 else kd[0])
            y = y * (10 ** (lv / 20)).astype(np.float32)
            i0 = int(round((a - a0) * SR)); n = max(0, min(len(y), len(x) - i0))
            x[i0:i0 + n] += y[:n]; ok = ok or n > 0
        if not ok:
            out[c["id"]] = None; continue
        h = int(SR * HOP); k = len(x) // h
        if k < END_RUN + 1:
            out[c["id"]] = None; continue
        e = 10 * np.log10(np.maximum((x[:k * h].reshape(k, h).astype(np.float64) ** 2).mean(1), 1e-12))
        live = e[e > -100]
        if not len(live):
            out[c["id"]] = None; continue
        p10 = float(np.percentile(live, 10))
        floor = min(p10, float(np.median(live)) - 12.0)
        # Also 6 dB over the clip's own quiet frames: steady room tone (no speech at all) has
        # its median close to its 10th percentile, and must not count as words.
        on = (e > floor + END_UP) & (e > p10 + 6.0)
        last = None; run = 0
        for i in range(k):
            run = run + 1 if on[i] else 0
            if run >= END_RUN: last = i
        # A soft tail straight after the last strong frames (a trailing word, a breath out) still
        # counts while it stays END_HOLD over the floor: rising a moment late is safer than
        # rising over a quiet last word.
        while last is not None and last + 1 < k and e[last + 1] > floor + END_HOLD:
            last += 1
        out[c["id"]] = None if last is None else round(a0 + (last + 1) * HOP, 2)
    return {"ends": out, "missing": missing}


def main():
    job = json.loads(sys.stdin.read())
    if job.get("mode") == "ends":
        print(json.dumps(ends(job))); return
    for k in ("FLOOR_UP", "ABS_MIN", "VOICE_SHARE", "VAD_MIN"):
        if k in job.get("tune", {}):
            globals()[k] = float(job["tune"][k])
    print(json.dumps(analyse(job)))


if __name__ == "__main__":
    main()
