"""Silero VAD (MIT licence, github.com/snakers4/silero-vad) 16 kHz model in plain numpy."""
import os, subprocess
import numpy as np
W=dict(np.load(os.path.join(os.path.dirname(os.path.abspath(__file__)),'silero16k.npz')))
sig=lambda v:1/(1+np.exp(-v))

def conv(x,n,stride):
    w=W[f'encoder.{n}.reparam_conv.weight']; b=W[f'encoder.{n}.reparam_conv.bias']
    x=np.pad(x,((0,0),(0,0),(1,1)))
    v=np.lib.stride_tricks.sliding_window_view(x,3,axis=2)[:,:,::stride]
    return np.maximum(np.einsum('bctk,ock->bot',v,w,optimize=True)+b[None,:,None],0)

def probs(x):
    """x: float32 mono 16 kHz -> speech probability per 512 samples."""
    n=len(x)//512
    if not n: return np.zeros(0)
    y=np.concatenate([np.zeros(64,np.float32),x[:n*512]])
    f=np.stack([y[i*512:i*512+576] for i in range(n)])
    f=np.concatenate([f,f[:,-2:-66:-1]],axis=1)
    seg=np.lib.stride_tricks.sliding_window_view(f,256,axis=1)[:,::128]
    s=seg@W['stft.forward_basis_buffer'][:,0].T
    z=np.sqrt(s[:,:,:129]**2+s[:,:,129:]**2).transpose(0,2,1)
    for i,st in enumerate((1,2,2,1)): z=conv(z,i,st)
    z=z[:,:,0]
    inp=z@W['decoder.rnn.weight_ih'].T+W['decoder.rnn.bias_ih']
    h=np.zeros(128,np.float32); c=h.copy(); out=np.zeros(n)
    wo=W['decoder.decoder.2.weight'][0,:,0]; bo=W['decoder.decoder.2.bias'][0]
    for k in range(n):
        g=inp[k]+W['decoder.rnn.weight_hh']@h+W['decoder.rnn.bias_hh']
        i,f_,t,o=sig(g[:128]),sig(g[128:256]),np.tanh(g[256:384]),sig(g[384:])
        c=f_*c+i*t; h=o*np.tanh(c)
        out[k]=sig(np.maximum(h,0)@wo+bo)
    return out

def classify(wav,a,b,ffmpeg='ffmpeg'):
    """'speech', 'none' or 'unsure' for sequence seconds a..b of wav; plus the speech share."""
    x=np.frombuffer(subprocess.run([ffmpeg,'-v','error','-ss',str(a),'-t',str(b-a),'-i',wav,'-ac','1','-ar','16000',
        '-f','f32le','-'],capture_output=True,check=True).stdout,np.float32)
    if not len(x) or np.abs(x).max()<1e-5: return 'none',0.0
    p=probs(x*min(0.5/np.abs(x).max(),100))
    if not len(p): return 'unsure',0.0
    share=float((p>0.5).mean())
    if share<0.15 and p.max()<=0.5: return 'none',round(share,2)
    if share<0.5: return 'unsure',round(share,2)
    return 'speech',round(share,2)
