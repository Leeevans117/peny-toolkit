"""Level Dialogue measuring and planning. numpy + ffmpeg only.
plan(wav, clips): clips [{id,a,b}] in sequence seconds -> per clip:
  delta dB to add to the clip's Volume (all its keyframes move by the same amount) and boost,
  the dB for our Amplify on the clip (None: no Amplify wanted), or action 'skip' (silent).
  Volume stops at +15 dB; past that the rest goes in Amplify, up to BOOST_MAX. A clip that
  needs more still gets the most it can and carries short_by (it keeps a "needs gain" marker)."""
import json, os, re, subprocess, sys, tempfile
import numpy as np
TARGET, MAXV = -18.0, 15.0
BOOST_MAX = 24.0  # most our Amplify adds (its slider goes to about +48 dB)
PEAK_LO, PEAK_HI = -8.95, -6.05

def momentary(wav, ffmpeg='ffmpeg'):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run([ffmpeg,'-v','error','-i',os.path.abspath(wav),'-af',
            'ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.M:file=m.txt','-f','null','-'],cwd=d,check=True)
        s=open(os.path.join(d,'m.txt')).read()
    t=np.array(re.findall(r'pts_time:([\d.]+)',s),float)
    m=np.array(re.findall(r'r128\.M=(-?[\w.]+)',s),float)
    return t, np.where(np.isfinite(m),m,-120.0)

def loudness(t,m,a,b):
    v=m[(t-0.3>=a)&(t+0.1<=b)]
    if not len(v) or v.max()<-70: return None
    v=v[v>=v.max()-10]
    return float(10*np.log10(np.mean(10**(v/10))))

def true_peak(wav,a,b,ffmpeg='ffmpeg'):
    raw=subprocess.run([ffmpeg,'-v','error','-ss',str(a),'-t',str(b-a),'-i',wav,'-af','aresample=192000',
        '-f','f32le','-ac','2','-'],capture_output=True,check=True).stdout
    x=np.abs(np.frombuffer(raw,np.float32))
    return None if not len(x) or x.max()<=0 else float(20*np.log10(x.max()))

def b_a(c): return c['b']-c['a']

def rides(t,m,a,b,base):
    """Lift quiet stretches: [[seconds into clip, Volume dB]] around a flat level of base dB."""
    k=(t-0.3>=a)&(t+0.1<=b); tc=t[k]-0.1; v=m[k]; keys=[]
    if not len(v): return keys
    L=loudness(t,m,a,b); speech=v>=v.max()-12; lift=np.zeros(len(v))
    for i in range(len(v)):
        w=slice(max(0,i-5),i+6); s=v[w][speech[w]]
        if speech[i] and len(s)>=3:
            d=L-10*np.log10(np.mean(10**(s/10)))
            if d>3: lift[i]=max(0,min(d-1,6,MAXV-base))
    i=0
    while i<len(v):
        if lift[i]<=0: i+=1; continue
        j=i
        while j<len(v) and lift[j]>0: j+=1
        if (j-i)*0.1>=0.6:
            g=float(np.median(lift[i:j])); s0=max(tc[i]-a,0.25); s1=min(tc[j-1]-a,b-a-0.25)
            if s1-s0>=0.4 and (not keys or s0-0.2>keys[-1][0]):
                keys+=[[round(s0-0.2,2),round(base,2)],[round(s0,2),round(base+g,2)],[round(s1,2),round(base+g,2)],[round(s1+0.2,2),round(base,2)]]
        i=j
    return keys

def split(maxv, boost, want):
    """Shares a change of `want` dB between Volume (its top now maxv) and our Amplify (boost dB
    now, 0 if none): Volume first up to +15 dB, the rest in Amplify up to BOOST_MAX. An existing
    boost goes down first when less is needed, so boosts never stack.
    -> (Volume delta, new boost or None, dB still short)."""
    total = maxv + boost + want
    v = min(total, MAXV)
    b = total - v
    if boost <= 0 and b < 0.1: return round(v - maxv, 2), None, 0.0
    short = max(0.0, b - BOOST_MAX)
    b = min(b, BOOST_MAX)
    return round(v - maxv, 2), round(b, 2), round(short, 1)

def plan(wav, clips, ffmpeg='ffmpeg'):
    """clips may carry 'maxv': the clip's highest Volume value now, in dB (0 if untouched), and
    'boost': our Amplify on it now, in dB (0 or missing if none). The render already includes both."""
    t,m=momentary(wav,ffmpeg); out=[]
    for c in clips:
        L=loudness(t,m,c['a'],c['b']); P=true_peak(wav,c['a'],c['b'],ffmpeg)
        r=dict(c,loudness=L,peak=P)
        if L is None or P is None: r['action']='skip'
        else:
            g=TARGET-L; p=P+g
            delta=g+min(max(-3.0,PEAK_LO-p),PEAK_HI-p)
            maxv=c.get('maxv',0.0)
            dv,boost,short=split(maxv,c.get('boost') or 0.0,delta)
            r.update(action='set',want=round(delta,2),delta=dv,boost=boost,keys=[])
            if short>0: r['short_by']=short
            if c.get('ride') and b_a(c)>=3: r['keys']=rides(t,m,c['a'],c['b'],maxv+dv)
        out.append(r)
    return out

if __name__=='__main__':
    j=json.load(sys.stdin); ff=j.get('ffmpeg','ffmpeg')
    if j['mode']=='plan': out=plan(j['wav'],j['clips'],ff)
    elif j['mode']=='speech':
        import speech
        out=[]
        for c in j['clips']:
            kind,share=speech.classify(j['wav'],c['a'],c['b'],ff); out.append(dict(c,speech=kind,share=share))
    else:
        out=[dict(c,peak=true_peak(j['wav'],c['a'],c['b'],ff)) for c in j['clips']]
    json.dump(out,sys.stdout)
