"""Level Dialogue measuring and planning. numpy + ffmpeg only.

Levels speech, not peaks (Lee, 12 Dec 2026: "level through the whole clip, not just dipping
the loud parts; raise the quiet parts only where someone is definitely talking").

Speech: a 100 ms frame of a clip counts as speech when all of these hold (as Duck Music's
detect.py): momentary loudness (EBU R128 M, 400 ms) at least FLOOR_UP dB over the noise floor
(the clip's own 10th percentile of M, or FLOOR_BELOW dB under its median if lower), at least
VOICE_SHARE of its energy (averaged over 0.5 s) in 300-3400 Hz (of what is above 200 Hz:
wireless mics carry rumble), and Silero VAD (speech.py, on the clip at a fixed level) at
VAD_MIN or more. Speech frames closer than MERGE_GAP s are joined; bits under MIN_REGION s drop.

plan(wav, clips) -> per clip:
  - loudness: the clip's speech loudness (energy mean of M over its speech frames only, so
    pauses, room tone and the odd shout do not move it);
  - want: dB that brings it to TARGET; delta (Volume change) and boost (our Amplify) share it
    (split): Volume up to +15 dB, the rest in our Hard Limiter's Input Boost up to BOOST_MAX;
  - keys (clips Lee has not keyframed, ride=True): a few Volume keys evening the clip out
    phrase by phrase. A phrase is speech between pauses of PHRASE_GAP s or more, long ones cut
    into pieces of about CHUNK s. Each phrase moves by (clip speech loudness - its own), within
    -CUT_MAX..+RAISE_MAX dB; moves under DEADBAND dB are left at 0; neighbours within STEP dB
    share one value. A loud word whose peak would pass PEAK_MAX dBFS pulls its own phrase down,
    by CUT_MAX at most; past that the whole clip comes down. Clips under RIDE_MIN s get no keys. In a pause of LONG_PAUSE s or more a raise goes back to 0 (room tone is
    never raised); shorter pauses hold, and the ramp to the next value sits in the pause.
  - action 'skip' (silent) or 'nospeech' (no speech found: left as it is, marked to check).
  - limit (Lee, 14 Dec 2026, "go for it"): with LIMIT on, a loud word no longer holds its line
    under TARGET. The line is planned with peaks allowed up to PEAK_MAX + LIMIT_MAX, and when a
    peak would pass PEAK_MAX the clip gets limit=True: the panel gives it one Hard Limiter with
    Maximum Amplitude at PEAK_MAX, which takes those words back down. Real lines peak 15-18 dB
    over their speech loudness, so at -16 LUFS that is about 0-3 dB of limiting on the loudest word.
"""
import json, os, re, subprocess, sys, tempfile
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

TARGET, MAXV = -20.0, 15.0     # speech loudness (LUFS, momentary, speech frames only)
BOOST_MAX = 40.0          # most our Hard Limiter's Input Boost adds (its slider goes to +50 dB)
SHARED = False            # one Input Boost for every clip (Lee, 14 Dec 23:35); each clip's Volume carries its own difference
ZERO = False              # Volume baseline 0 dB (Lee, 14 Dec 23:30): raises go into the Input Boost, Volume tops at 0 + rides
PEAK_MAX = -1.0           # clipping guard only: a phrase whose peak would pass this comes down (that phrase only)
LIMIT, LIMIT_MAX = False, 9.0   # with LIMIT: peaks may plan up to PEAK_MAX + LIMIT_MAX; a Hard Limiter at PEAK_MAX catches them
def ceiling(lim=True): return PEAK_MAX + (LIMIT_MAX if LIMIT and lim else 0.0)
SR, HOP = 16000, 0.1
FLOOR_PCT, FLOOR_UP, FLOOR_BELOW = 10, 6.0, 12.0
VOICE, VOICE_SHARE, VOICE_SMOOTH, VAD_MIN = (300.0, 3400.0), 0.5, 5, 0.5
QUIET = -85.0             # LUFS: below this a frame is digital silence, never speech
VOICE_FROM = 200.0        # wireless mics carry rumble below this; it does not count against the voice band
MERGE_GAP, MIN_REGION = 0.3, 0.3
PHRASE_GAP, CHUNK, MIN_PHRASE = 0.5, 4.0, 0.6
CLIP_DEADBAND = 1.0       # dB: a clip this close to TARGET is not moved (the panel's check uses the same)
# Lee, 14 Dec 2026 22:05 ("noticeable dips and large raises... smooth transition, without millions of
# keyframes"): rides were up to +9/-6 dB a phrase plus loud-word dips, so clips swung 10-15 dB. Now a
# phrase moves only when it is 3 dB or more off the clip, by 4 dB at most either way (loud words
# included: past that the whole clip comes down), with half-second ramps.
RAISE_MAX, CUT_MAX, DEADBAND, STEP = 3.0, 3.0, 3.0, 2.0
LONG_PAUSE, RAMP, EDGE = 1.0, 0.5, 0.25
# Lee, 22:57 ("room tone will jump way up and make a pumping sound"): the level now HOLDS through
# every pause (a raise used to drop back to 0 in pauses of 1 s or more and come back up: the room
# tone dipped and jumped). Next phrase at most STEP_MAX dB from the last, and a change never faster
# than RATE dB a second. PUMP_DB: room tone moved by more than this from pause to pause = flagged.
STEP_MAX, RATE, PUMP_DB = 3.0, 3.0, 3.0
RIDE_MIN = 4.0            # s: shorter clips get one level
# Lee, 15 Dec 2026 13:10 ("Insane amount of channel volume changes", A18, one RED take cut into
# pieces): each piece was levelled on its own, so Volume jumped 2 -> 13 -> 4 -> 9 dB from cut to cut
# and a no-speech piece of the same take was left 16 dB under its neighbours. Pieces of one take
# (same track, same source media, gap TAKE_GAP s or less) now sit together: each piece's level is
# kept within TAKE_DEV dB of the take's own level (all its speech measured as one), neighbours
# within TAKE_STEP dB of each other, and a no-speech piece of the take gets its neighbour's level.
TAKE_GAP, TAKE_DEV, TAKE_STEP = 1.0, 2.0, 2.0

def momentary(wav, ffmpeg='ffmpeg'):
    """(t, M): t = end of each 400 ms window, every 100 ms."""
    with tempfile.TemporaryDirectory() as d:
        subprocess.run([ffmpeg,'-v','error','-i',os.path.abspath(wav),'-af',
            'ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.M:file=m.txt','-f','null','-'],cwd=d,check=True)
        with open(os.path.join(d,'m.txt')) as f: s=f.read()
    t=np.array(re.findall(r'pts_time:([\d.]+)',s),float)
    m=np.array(re.findall(r'r128\.M=(-?[\w.]+)',s),float)
    return t, np.where(np.isfinite(m),m,-120.0)

def decode(wav, a, b, ffmpeg, rate, ch):
    r=subprocess.run([ffmpeg,'-v','error','-ss','%.4f'%a,'-t','%.4f'%(b-a),'-i',wav,'-ac',str(ch),'-ar',str(rate),
        '-f','f32le','-'],capture_output=True,check=True).stdout
    return np.frombuffer(r,np.float32)

def frame_m(t, m, a, n):
    """M centred on each frame k of a clip (a+k*0.1 .. +0.1): the window ending 0.15 s after."""
    if not len(t): return np.full(n,-120.0)
    want=a+np.arange(n)*HOP+0.25
    i=np.clip(np.searchsorted(t,want-1e-6),0,len(t)-1)
    return m[i]

def voice_share(x, n):
    L=int(SR*HOP); fr=np.zeros((n,L),np.float32); k=min(n,len(x)//L)
    fr[:k]=x[:k*L].reshape(k,L)
    spec=np.abs(np.fft.rfft(fr*np.hanning(L),axis=1))**2; f=np.fft.rfftfreq(L,1.0/SR)
    share=spec[:,(f>=VOICE[0])&(f<=VOICE[1])].sum(axis=1)/(spec[:,f>=VOICE_FROM].sum(axis=1)+1e-20)
    # 'same' returns max(n, VOICE_SMOOTH) values: a clip under 0.5 s (a sliver left by In to Out,
    # Lee's Ep 2 run 12 Dec) got 5 for 3 frames. Centre the full convolution on the n frames.
    full=np.convolve(share,np.ones(VOICE_SMOOTH)/VOICE_SMOOTH,mode='full'); o=(VOICE_SMOOTH-1)//2
    return full[o:o+n]

def vad(x, n):
    import speech
    if not len(x) or np.abs(x).max()<1e-5: return np.zeros(n)
    p=speech.probs(x*min(0.5/np.abs(x).max(),100))
    if not len(p): return np.zeros(n)
    k=np.minimum(((np.arange(len(p))+0.5)*512/SR/HOP).astype(int),n-1)
    out=np.zeros(n); np.maximum.at(out,k,p)
    return out

def runs(mask, gap, minlen):
    """Frame mask -> [[k0, k1)] runs joined across gaps under `gap` s, shorter than minlen s dropped."""
    out=[]; k=0; n=len(mask)
    while k<n:
        if not mask[k]: k+=1; continue
        j=k
        while j<n and mask[j]: j+=1
        if out and (k-out[-1][1])*HOP<gap-1e-9: out[-1][1]=j
        else: out.append([k,j])
        k=j
    return [r for r in out if (r[1]-r[0])*HOP>=minlen-1e-9]

def emean(v): return float(10*np.log10(np.mean(10**(np.asarray(v)/10)))) if len(v) else None

def measure(wav, t, m, a, b, ffmpeg):
    """Speech frames of a clip: dict(n, speech mask, M per frame, peak dBFS per frame, floor)."""
    n=max(1,int(round((b-a)/HOP)))
    mf=frame_m(t,m,a,n)
    # Noise floor from the clip's own frames only, so it moves with the clip's gain and a re-run
    # finds the same speech (neighbouring clips are levelled too, by different amounts). A clip
    # that is all speech has no quiet moments: its floor is then taken FLOOR_BELOW under its median.
    own=mf[mf>QUIET]
    floor=min(float(np.percentile(own,FLOOR_PCT)),float(np.median(own))-FLOOR_BELOW) if len(own) else -120.0
    x=decode(wav,a,b,ffmpeg,SR,1)
    s=decode(wav,a,b,ffmpeg,48000,2)
    L=int(48000*HOP)*2; pk=np.full(n,-120.0); k=min(n,len(s)//L)
    if k:
        mx=np.abs(s[:k*L].reshape(k,L)).max(axis=1); pk[:k]=20*np.log10(np.maximum(mx,1e-9))
    # Silero hears quiet audio as less speech-like: it gets the clip at one level whatever its gain,
    # so a re-run finds the same speech.
    mask=(mf>=floor+FLOOR_UP)&(mf>QUIET)&(voice_share(x,n)>=VOICE_SHARE)&(vad(x*(0.7/max(float(np.abs(x).max()),1e-9)),n)>=VAD_MIN)
    sp=np.zeros(n,bool)
    for r0,r1 in runs(mask,MERGE_GAP,MIN_REGION): sp[r0:r1]=True
    # Merged frames count only where they are loud enough (the joins are pauses between words).
    sp&=mf>=floor+FLOOR_UP
    return dict(n=n,speech=sp,m=mf,peak=pk,floor=floor,silent=not len(x) or float(np.abs(x).max())<1e-5)

def phrases(sp):
    out=[]
    for k0,k1 in runs(sp,PHRASE_GAP,0.0):
        span=(k1-k0)*HOP
        if span>1.5*CHUNK:
            parts=int(round(span/CHUNK)); edges=np.linspace(k0,k1,parts+1).round().astype(int)
            out+= [[int(edges[i]),int(edges[i+1])] for i in range(parts)]
        else: out.append([k0,k1])
    return out

def ride(ms, base_gain, lim=True):
    """[[k0, k1, offset dB]] per phrase, clip speech loudness evened out (see the docstring)."""
    sp,mf,pk=ms['speech'],ms['m'],ms['peak']
    Ls=emean(mf[sp]); out=[]
    for k0,k1 in phrases(sp):
        Lp=emean(mf[k0:k1][sp[k0:k1]])
        o=max(-CUT_MAX,min(RAISE_MAX,Ls-Lp))
        if abs(o)<DEADBAND: o=0.0
        p=float(pk[k0:k1][sp[k0:k1]].max())+base_gain+o
        if p>ceiling(lim): o-=p-ceiling(lim)  # this phrase only, by CUT_MAX at most (see over())
        o=max(-CUT_MAX,o)
        out.append([k0,k1,o])
    # A bit of speech too short to judge on its own takes its neighbour's value.
    for i,r in enumerate(out):
        if (r[1]-r[0])*HOP<MIN_PHRASE and len(out)>1:
            nb=out[i-1] if i>0 else out[i+1]
            r[2]=min(r[2],nb[2])
    # No step between neighbours over STEP_MAX (both ways, so the line stays smooth).
    for i in range(1,len(out)): out[i][2]=max(out[i-1][2]-STEP_MAX,min(out[i-1][2]+STEP_MAX,out[i][2]))
    for i in range(len(out)-2,-1,-1): out[i][2]=max(out[i+1][2]-STEP_MAX,min(out[i+1][2]+STEP_MAX,out[i][2]))
    # Neighbours within STEP dB share one value (time-weighted), pauses or not.
    merged=[]
    for r in out:
        q=merged[-1] if merged else None
        if q and abs(q[2]-r[2])<STEP:
            w0,w1=q[1]-q[0],r[1]-r[0]
            merged[-1]=[q[0],r[1],(q[2]*w0+r[2]*w1)/(w0+w1)]
        else: merged.append(list(r))
    return [[k0,k1,round(o,1)] for k0,k1,o in merged]

def over(ms, segs, base_gain, lim=True):
    """dB the loudest phrase would still pass the ceiling by after its ride (0 if none)."""
    sp,pk=ms['speech'],ms['peak']; worst=0.0
    for k0,k1,o in segs:
        m=sp[k0:k1]
        if m.any(): worst=max(worst,float(pk[k0:k1][m].max())+base_gain+o-ceiling(lim))
    return worst

def keys_for(segs, dur, base):
    """Phrase offsets -> [[seconds into clip, Volume dB]]: straight lines, keys only where the
    level changes. The level holds from the clip's start to its first phrase, through every pause
    and to the clip's end (room tone never pumps); each change is a ramp of at least RAMP s and
    no faster than RATE dB/s, centred on the pause between the two phrases."""
    if not segs or all(abs(o)<0.05 for _,_,o in segs): return []
    pts=[(0.0,segs[0][2])]
    for (a0,a1,oa),(b0,b1,ob) in zip(segs,segs[1:]):
        if abs(oa-ob)<0.05: continue
        e,s_=a1*HOP,b0*HOP; mid=(e+s_)/2; half=max(RAMP,abs(ob-oa)/RATE)/2
        pts+=[(mid-half,oa),(mid+half,ob)]
    pts=[(round(min(max(t,0.0),max(0.0,dur-0.04)),2),round(v,1)) for t,v in pts]
    clean=[]
    for p in pts:
        if clean and p[0]<=clean[-1][0]+1e-6: clean[-1]=p if abs(p[1]-clean[-1][1])>=0.05 else clean[-1]; continue
        clean.append(p)
    def d(p,q): return 0 if abs(q[1]-p[1])<0.05 else (1 if q[1]>p[1] else -1)
    i=1
    while i<len(clean)-1:   # no key inside a hold, one straight line per ramp
        if d(clean[i-1],clean[i])==d(clean[i],clean[i+1]): del clean[i]; i=max(1,i-1)
        else: i+=1
    while len(clean)>1 and abs(clean[-1][1]-clean[-2][1])<0.05: clean.pop()
    while len(clean)>1 and abs(clean[0][1]-clean[1][1])<0.05: clean.pop(0)   # Premiere holds the first key's value before it
    if len(set(v for _,v in clean))<=1: return []
    return [[t,round(base+v,2)] for t,v in clean]

def split(maxv, boost, want, vmax=MAXV):
    """Shares a change of `want` dB between Volume (its top now maxv) and our Amplify (boost dB
    now, 0 if none): Volume first up to vmax (+15 dB less the biggest ride raise), the rest in
    Amplify up to BOOST_MAX. An existing boost goes down first when less is needed, so boosts
    never stack. -> (Volume delta, new boost or None, dB still short)."""
    total = maxv + boost + want
    v = min(total, vmax)
    b = total - v
    if boost <= 0 and b < 0.1: return round(v - maxv, 2), None, 0.0
    short = max(0.0, b - BOOST_MAX)
    b = min(b, BOOST_MAX)
    return round(v - maxv, 2), round(b, 2), round(short, 1)

def takes(clips, mss):
    """Groups of clip indexes that are one take cut into pieces: same track, same source media
    ('src'), each piece starting TAKE_GAP s or less after the last ends. Clips without 'src' and
    silent clips are never grouped. -> list of index lists (sorted by time), 2 or more each."""
    by={}
    for i,c in enumerate(clips):
        if c.get('src') is None or mss[i]['silent']: continue
        by.setdefault((c['track'],str(c['src'])),[]).append(i)
    out=[]
    for ix in by.values():
        ix.sort(key=lambda i: clips[i]['a']); g=[ix[0]]
        for i in ix[1:]:
            if clips[i]['a']-clips[g[-1]]['b']<=TAKE_GAP: g.append(i)
            else:
                if len(g)>1: out.append(g)
                g=[i]
        if len(g)>1: out.append(g)
    return out

def take_wants(clips, mss):
    """{clip index: (want dB, take id)} for pieces of a take (see TAKE_GAP). A piece with
    speech: its own want kept within TAKE_DEV of the take's, then neighbours within TAKE_STEP
    (both ways). A no-speech piece: its nearest speech neighbour's want."""
    res={}
    for g in takes(clips, mss):
        gid='%d:%s:%.2f'%(clips[g[0]]['track'],clips[g[0]]['src'],clips[g[0]]['a'])
        has=[i for i in g if mss[i]['speech'].sum()*HOP>=0.5]
        if not has: continue
        allm=np.concatenate([mss[i]['m'][mss[i]['speech']] for i in has])
        W=TARGET-emean(allm)
        w={}
        for i in has:
            own=TARGET-emean(mss[i]['m'][mss[i]['speech']])
            w[i]=max(W-TAKE_DEV,min(W+TAKE_DEV,own))
        hs=[i for i in g if i in w]
        # A no-speech piece of the take: its nearest speech neighbour's level.
        for i in g:
            if i not in w:
                near=min(hs,key=lambda j: abs(g.index(j)-g.index(i))); w[i]=w[near]
        # Neighbours more than TAKE_STEP apart meet halfway (both move, so no piece is pushed far
        # from its own level to suit one neighbour); repeated until every step fits.
        for _ in range(200):
            moved=False
            for k in range(1,len(hs)):
                d=w[hs[k]]-w[hs[k-1]]
                if abs(d)>TAKE_STEP+1e-6:
                    e=(abs(d)-TAKE_STEP)/2*(1 if d>0 else -1); w[hs[k]]-=e; w[hs[k-1]]+=e; moved=True
            if not moved: break
        # Clipping guard per piece (its loudest moment), then neighbours only ever come DOWN to
        # stay within TAKE_STEP of a held piece, so the guard holds and the line stays smooth.
        # (no-speech pieces too: a door slam in room tone holds its piece, and the take follows).
        for i in g: w[i]=min(w[i],ceiling(not clips[i].get('noBoost'))-float(mss[i]['peak'].max()))
        for k in range(1,len(g)): w[g[k]]=min(w[g[k]],w[g[k-1]]+TAKE_STEP)
        for k in range(len(g)-2,-1,-1): w[g[k]]=min(w[g[k]],w[g[k+1]]+TAKE_STEP)
        for i in g: res[i]=(w[i],gid)
    return res

def plan(wav, clips, ffmpeg='ffmpeg'):
    """clips may carry 'maxv': the clip's highest Volume value now, in dB (0 if untouched),
    'boost': our Amplify on it now (dB), 'ride': True to add phrase keys, 'src': its source media
    (pieces of one take sit together, see TAKE_GAP). The render includes both."""
    t,m=momentary(wav,ffmpeg); out=[]
    mss=[measure(wav,t,m,c['a'],c['b'],ffmpeg) for c in clips]
    tw=take_wants(clips,mss)
    for ci,c in enumerate(clips):
        a,b=c['a'],c['b']; r=dict(c)
        ms=mss[ci]
        if ms['silent']: r.update(action='skip',loudness=None,peak=None); out.append(r); continue
        sp=ms['speech']; r['speechShare']=round(float(sp.mean()),2)
        nosp=sp.sum()*HOP<0.5
        if nosp and ci not in tw:
            r.update(action='nospeech',loudness=None,peak=round(float(ms['peak'].max()),1)); out.append(r); continue
        if nosp:                            # no speech, but a piece of a take: it follows the take
            want=tw[ci][0]; lim=not c.get('noBoost')
            want=min(want,ceiling(lim)-float(ms['peak'].max()))
            r['take']=tw[ci][1]; r['takeOnly']=True
            if LIMIT and lim and float(ms['peak'].max())+want>PEAK_MAX+0.05: r['limit']=True; r['limitBy']=round(float(ms['peak'].max())+want-PEAK_MAX,1)
            maxv=c.get('maxv',0.0)
            if c.get('noBoost') or (c.get('noNewBoost') and (c.get('boost') or 0)<=0):
                dv=round(min(want,MAXV-maxv),2); boost=None; short=0.0; nob=True
            else:
                dv,boost,short=split(maxv,c.get('boost') or 0.0,want,0.0 if ZERO else MAXV); nob=False
            r.update(action='set',loudness=None,peak=round(float(ms['peak'].max()),1),want=round(want,2),delta=dv,boost=boost,keys=[],phrases=0)
            if not nob: r['_segs'],r['_up'],r['_need']=[],0.0,maxv+(c.get('boost') or 0.0)+want
            out.append(r); continue
        Ls=emean(ms['m'][sp]); want=TARGET-Ls
        if ci in tw:                        # a piece of a take: near the take's level, not on its own
            want=tw[ci][0]; r['take']=tw[ci][1]
        # A clip crossing In or Out (noBoost) gets no limiter: it is the whole clip, outside too.
        lim=not c.get('noBoost')
        # A piece of a take starts and ends at its own level (its rides only in between), so
        # every cut of the take stays within TAKE_STEP dB.
        pin=(lambda g: ([g[0][:2]+[0.0]]+g[1:-1]+[g[-1][:2]+[0.0]] if len(g)>1 else [g[0][:2]+[0.0]]) if g else g) if r.get('take') else (lambda g: g)
        segs=pin(ride(ms,want,lim)) if c.get('ride') and b-a>=RIDE_MIN else []
        for _ in range(4):                  # a loud word past CUT_MAX: the whole clip comes down instead
            if not segs: break              # (again until it fits: the rides change with the level)
            ex=over(ms,segs,want,lim)
            if ex<=0.05: break
            want-=ex; segs=pin(ride(ms,want,lim))
        if segs and max(o for _,_,o in segs)-min(o for _,_,o in segs)<0.05:
            want+=segs[0][2]; segs=[]       # one value throughout: that is just the clip's level
        if not segs:                        # no rides to hold a loud word down: the whole clip stops short
            want=min(want,ceiling(lim)-float(ms['peak'].max()))
        if abs(want)<CLIP_DEADBAND and not r.get('take'): want=0.0    # within 1 dB: the clip stays where it is
        if r.get('take'):                   # where the check expects it: its speech after the change and rides
            r['goal']=round(want+emean(np.concatenate([ms['m'][k0:k1][sp[k0:k1]]+o for k0,k1,o in segs]) if segs else ms['m'][sp]),1)
        up=max([s[2] for s in segs]+[0.0])
        maxv=c.get('maxv',0.0)
        # A clip with our Hard Limiter and no Amplify of ours: a new Amplify would land after the
        # limiter (QE adds effects at the end; nothing reorders them), so Volume only.
        nob=c.get('noBoost') or (c.get('noNewBoost') and (c.get('boost') or 0)<=0)
        if nob:                             # In to Out only, clip crossing an edge: Amplify is the whole clip, so Volume only
            dv=round(min(want,MAXV-up-maxv),2); boost=None; short=round(max(0.0,want-dv),1)
        else: dv,boost,short=split(maxv,c.get('boost') or 0.0,want,0.0 if ZERO else MAXV-up)
        base=maxv+dv
        keys=keys_for(segs,b-a,base)
        # Highest peak the change gives (each phrase at its own value): over PEAK_MAX -> limiter.
        got=dv+(boost if boost is not None else (c.get('boost') or 0.0))-(c.get('boost') or 0.0)
        pk=ms['peak']
        proj=max([float(pk[k0:k1].max())+got+o for k0,k1,o in segs]+([float(pk.max())+got] if not segs else []))
        if LIMIT and lim and proj>PEAK_MAX+0.05: r['limit']=True; r['limitBy']=round(proj-PEAK_MAX,1)
        r['pauses']=pauses(ms)
        r.update(action='set',loudness=round(Ls,1),peak=round(float(ms['peak'].max()),1),want=round(want,2),
                 delta=dv,boost=boost,keys=keys,phrases=len(segs))
        if short>0: r['short_by']=short
        if not nob: r['_segs'],r['_up'],r['_need']=segs,up,maxv+(c.get('boost') or 0.0)+want
        out.append(r)
    if SHARED: share(out)
    for r in out:
        for k in ('_segs','_up','_need'): r.pop(k,None)
    return out

def share(out):
    """Lee, 14 Dec 2026 23:35 ("the hard limiter is different on every clip. Can it just average
    out over all the clips"): one Input Boost for every levelled clip, the median of what they need
    past Volume 0 dB (rounded to 0.5 dB); each clip's Volume base is the rest (+-, up to +15 less
    its rides). Only a clip that needs more than that gets a bigger boost of its own."""
    rs=[r for r in out if r.get('action')=='set' and '_need' in r]
    if not rs: return
    B=float(np.median([r['_need'] for r in rs]))
    B=min(BOOST_MAX,max(0.0,round(B*2)/2))
    for r in rs:
        maxv=r.get('maxv',0.0); top=MAXV-r['_up']; base=r['_need']-B; b=B
        if base>top: b=min(BOOST_MAX,B+base-top); base=top
        short=round(max(0.0,r['_need']-base-b),1)
        r['delta']=round(base-maxv,2); r['boost']=round(b,2) if (b>0 or (r.get('boost') or 0)>0) else None
        r['keys']=keys_for(r['_segs'],r['b']-r['a'],base); r['shared']=B
        if short>0: r['short_by']=short
        else: r.pop('short_by',None)

def pauses(ms):
    """Room tone: [[k0, k1, mean momentary LUFS]] for each pause of 0.4 s or more inside the clip
    (not its head or tail), from frames away from the speech."""
    sp,mf=ms['speech'],ms['m']; out=[]; idx=np.flatnonzero(sp)
    if len(idx)<2: return out
    quiet=~sp; quiet[:idx[0]]=False; quiet[idx[-1]+1:]=False
    for k0,k1 in runs(quiet,0.0,0.4):
        a,b=k0+1,k1-1                       # a frame in from the words either side
        if b-a>=2 and (mf[a:b]>QUIET).all(): out.append([int(a),int(b),round(emean(mf[a:b]),1)])
    return out

def pump(before, ms):
    """How far the room tone moved in each pause, against the same pause before levelling:
    (largest - smallest change) dB across the clip's pauses; 0 with fewer than two pauses."""
    mf=ms['m']; d=[]
    for a,b,L in before or []:
        if b<=len(mf) and (mf[a:b]>QUIET).all(): d.append(emean(mf[a:b])-L)
    return round(max(d)-min(d),1) if len(d)>=2 else 0.0

def check(wav, clips, ffmpeg='ffmpeg'):
    """After applying: each clip's speech loudness and peak (dBFS) in the new render, and pump:
    how unevenly its room tone moved from pause to pause (dB)."""
    t,m=momentary(wav,ffmpeg); out=[]
    for c in clips:
        ms=measure(wav,t,m,c['a'],c['b'],ffmpeg); sp=ms['speech']
        L=emean(ms['m'][sp]) if sp.sum()*HOP>=0.5 else None
        out.append(dict(c,loudness=None if L is None else round(L,1),peak=None if ms['silent'] else round(float(ms['peak'][sp].max() if sp.any() else ms['peak'].max()),1),
                        pump=pump(c.get('pauses'),ms)))
    return out

if __name__=='__main__':
    j=json.load(sys.stdin); ff=j.get('ffmpeg','ffmpeg')
    # The panel's "Target loudness" box (Lee, 12 Dec: -20 was about 6 dB under his own mix).
    if j.get('target') is not None: TARGET=float(j['target'])
    # "Dialogue peaks up to" box (combined button, 14 Dec 2026).
    if j.get('peakMax') is not None: PEAK_MAX=float(j['peakMax'])
    if j.get('limit'): LIMIT=True
    if j.get('limitMax') is not None: LIMIT_MAX=float(j['limitMax'])
    if j.get('zeroBase'): ZERO=True
    if j.get('sharedBoost'): SHARED=True
    if j['mode']=='plan': out=plan(j['wav'],j['clips'],ff)
    elif j['mode']=='speech':
        import speech
        out=[]
        for c in j['clips']:
            kind,share=speech.classify(j['wav'],c['a'],c['b'],ff); out.append(dict(c,speech=kind,share=share))
    else: out=check(j['wav'],j['clips'],ff)
    json.dump(out,sys.stdout)
