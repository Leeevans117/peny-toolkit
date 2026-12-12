"""Level Dialogue on real Ep 1 interview clips, offline: how even is the speech before and after?
    python3 tools/level-dialogue-test/ep1_even.py <clips.json> <out folder>
clips.json: [{track, name, src, sin, dur}] (source file, in point s, length s). Each clip is
decoded at 0 dB clip gain (as raw as Lee gets it), laid end to end with 2 s of silence, and
run through analyse.plan with rides on; its Volume keys and Amplify are then applied to the
samples (Volume interpolated linearly in dB between keys, held past the ends) and the result
is measured again with the same speech frames. Prints per clip and overall:
  - speech loudness across clips (spread, max - min) before and after;
  - phrase-to-phrase swing inside clips (max - min of phrase speech loudness, mean over clips);
  - keys per minute;
  - gain on pause frames (pauses of 1 s or more, less the 0.25 s ramps at their ends)
    relative to the clip's base gain: room tone must never be raised above the clip's base;
  - peak after (dBFS, sample)."""
import json, os, subprocess, sys
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'skills', 'level-dialogue'))
import analyse as A
FF = next(f for f in ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] if os.path.exists(f))
SR = 48000

def dec(src, a, dur):
    r = subprocess.run([FF, '-v', 'error', '-ss', str(a), '-t', str(dur), '-i', src, '-vn', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.float32).copy()

def wav(path, x):
    st = np.repeat(x.astype(np.float32)[:, None], 2, 1)
    subprocess.run([FF, '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-c:a', 'pcm_f32le', path], input=st.tobytes(), check=True)

def gain_curve(p, n):
    """Total dB (Volume + Amplify) per sample of a clip, relative to Volume 0 / no Amplify."""
    base = p['delta'] + (p['boost'] or 0)
    if not p['keys']: return np.full(n, base), base
    t = np.arange(n) / SR
    kt = np.array([k[0] for k in p['keys']]); kv = np.array([k[1] for k in p['keys']])
    return np.interp(t, kt, kv) + (p['boost'] or 0), p['delta'] + (p['boost'] or 0)

def phrase_levels(ms, sp):
    return [A.emean(ms['m'][k0:k1][sp[k0:k1]]) for k0, k1 in A.phrases(sp) if sp[k0:k1].sum() * A.HOP >= A.MIN_PHRASE]

def main(cj, out):
    os.makedirs(out, exist_ok=True)
    clips = [c for c in json.load(open(cj))]
    gap = np.zeros(2 * SR, np.float32); xs = [gap]; at = 2.0; cl = []
    for i, c in enumerate(clips):
        x = dec(c['src'], c['sin'], c['dur']); cl.append(dict(id=str(i), track=int(c['track'][1:]) - 1, a=at, b=at + len(x) / SR, maxv=0.0, boost=0, ride=True))
        xs += [x, gap]; at += len(x) / SR + 2.0
    before = np.concatenate(xs); bw = os.path.join(out, 'before.wav'); wav(bw, before)
    plan = A.plan(bw, cl, FF)
    t, m = A.momentary(bw, FF)
    after = before.copy(); rows = []; keys = 0; mins = 0.0; pause_raise = []
    for c, p in zip(cl, plan):
        i0, i1 = int(round(c['a'] * SR)), int(round(c['a'] * SR)) + int(round((c['b'] - c['a']) * SR))
        if p['action'] != 'set':
            rows.append(dict(clip=clips[int(c['id'])]['track'] + ' ' + clips[int(c['id'])]['name'][:28], action=p['action'])); continue
        g, base = gain_curve(p, i1 - i0)
        after[i0:i1] = before[i0:i1] * (10 ** (g / 20)).astype(np.float32)
        ms = A.measure(bw, t, m, c['a'], c['b'], FF); sp = ms['speech']
        # pause frames: not speech, inside a run of 1 s or more of non-speech
        ns = A.runs(~sp, 0.0, A.LONG_PAUSE)
        fr = (np.arange(ms['n']) * A.HOP * SR + SR * A.HOP / 2).astype(int).clip(0, i1 - i0 - 1)
        e = int(round((A.RAMP + A.HOP) / A.HOP))  # the ramps either side sit in the pause
        for k0, k1 in ns:
            if k1 - k0 > 2 * e: pause_raise.append(float((g[fr[k0 + (e if k0 else 0):k1 - (e if k1 < ms['n'] else 0)]] - base).max()))
        keys += len(p['keys']); mins += (c['b'] - c['a']) / 60
        rows.append(dict(c=c, p=p, ms=ms, base=base))
    aw = os.path.join(out, 'after.wav'); wav(aw, after)
    t2, m2 = A.momentary(aw, FF)
    Lb, La, swb, swa, res = [], [], [], [], []
    for r in rows:
        if 'p' not in r: res.append(r); continue
        c, p, ms = r['c'], r['p'], r['ms']; sp = ms['speech']
        ma = A.measure(aw, t2, m2, c['a'], c['b'], FF)
        ma2 = dict(ma, speech=sp)
        lb, la = A.emean(ms['m'][sp]), A.emean(ma['m'][sp])
        pb, pa = phrase_levels(ms, sp), phrase_levels(ma2, sp)
        Lb.append(lb); La.append(la)
        if len(pb) > 1: swb.append(max(pb) - min(pb)); swa.append(max(pa) - min(pa))
        src = clips[int(c['id'])]
        res.append(dict(clip=src['track'] + ' ' + src['name'][:28], dur=round(c['b'] - c['a'], 1), leeGain=src.get('gain'), speech=p['speechShare'],
                        before=round(lb, 1), after=round(la, 1), phrases=len(pb), swingBefore=round(max(pb) - min(pb), 1) if pb else None,
                        swingAfter=round(max(pa) - min(pa), 1) if pa else None, volume=p['delta'], amplify=p['boost'], keys=len(p['keys']),
                        peakAfter=round(float(ma['peak'][sp].max()), 1)))
    summ = dict(clips=len(res), levelled=len(Lb),
                spreadBefore=round(max(Lb) - min(Lb), 1), spreadAfter=round(max(La) - min(La), 1),
                sdBefore=round(float(np.std(Lb)), 2), sdAfter=round(float(np.std(La)), 2),
                swingBefore=round(float(np.mean(swb)), 1), swingAfter=round(float(np.mean(swa)), 1),
                keysPerMin=round(keys / mins, 1), keys=keys, minutes=round(mins, 2),
                pauseRaiseMax=round(max(pause_raise), 2) if pause_raise else None, pauses=len(pause_raise),
                peakAfterMax=max(r['peakAfter'] for r in res if 'peakAfter' in r))
    json.dump(dict(summary=summ, clips=res), open(os.path.join(out, 'even.json'), 'w'), indent=1)
    for r in res: print(json.dumps(r))
    print(json.dumps(summ, indent=1))
    return summ, res

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
