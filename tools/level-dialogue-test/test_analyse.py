"""analyse.py: sharing a change between Volume and the Amplify boost, and plan() on real quiet
Ep 1 dialogue (skipped when the NAS is not mounted).
    python3 -m unittest discover -s tools/level-dialogue-test -p 'test_*.py'"""
import json, os, subprocess, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'skills', 'level-dialogue'))
import analyse as A
import numpy as np

FFMPEG = next((f for f in ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] if os.path.exists(f)), None)
# Laura's interview line at Ep 1 17:18 (A13): Lee gave it +12.8 dB clip gain by hand.
LAURA = ('/Volumes/ampdata/Peny/2026/Bike/FMD/How We Roll/Footage/Korea/SeoulRace/Rushes/Day6_030426/AudioMic_030426/'
         'Day6_030426_00085_Laura_IVSeoulWireless_PRO.wav', 3058.52, 2.04)

class Split(unittest.TestCase):
    def test_volume_first(self):
        self.assertEqual(A.split(0, 0, 10), (10, None, 0.0))
        self.assertEqual(A.split(5, 0, 10), (10, None, 0.0))
    def test_rest_into_amplify(self):
        self.assertEqual(A.split(0, 0, 20), (15, 5, 0.0))
        self.assertEqual(A.split(3, 0, 30), (12, 18, 0.0))
    def test_cap_and_short(self):
        self.assertEqual(A.split(0, 0, 45), (15, 24, 6.0))
    def test_rerun_does_not_stack(self):
        # Already +15 Volume and +18 boost, render already at target: nothing changes.
        self.assertEqual(A.split(15, 18, 0), (0, 18, 0.0))
        # Lee raised clip gain by 12 since: the boost comes down by 12, Volume stays.
        self.assertEqual(A.split(15, 18, -12), (0, 6, 0.0))
        # Raised by 25: boost to 0 (kept at 0 dB, not removed) and Volume down 7.
        self.assertEqual(A.split(15, 18, -25), (-7, 0, 0.0))
    def test_tiny_shortfall_adds_nothing(self):
        self.assertEqual(A.split(14.95, 0, 0.1), (0.05, None, 0.0))

def write_wav(path, x, sr=48000):
    st = np.repeat(x.astype(np.float32)[:, None], 2, 1)
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'f32le', '-ar', str(sr), '-ac', '2', '-i', '-', '-c:a', 'pcm_f32le', path], input=st.tobytes(), check=True)

def decode(path, a, dur):
    raw = subprocess.run([FFMPEG, '-v', 'error', '-ss', str(a), '-t', str(dur), '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()

@unittest.skipUnless(FFMPEG and os.path.exists(LAURA[0]), 'Ep 1 footage or ffmpeg not here')
class RealQuietClip(unittest.TestCase):
    def test_laura_without_lees_gain(self):
        x = decode(*LAURA)
        with tempfile.TemporaryDirectory() as d:
            w = os.path.join(d, 'r.wav')
            pad = np.zeros(48000, np.float32)
            write_wav(w, np.concatenate([pad, x, pad]))  # clip gain 0, Volume 0 dB
            c = dict(id='l', track=12, a=1.0, b=1.0 + LAURA[2], maxv=0.0, boost=0)
            p = A.plan(w, [c], FFMPEG)[0]
            print('\nLaura at 0 dB gain: loudness %.1f, peak %.1f -> Volume %+.1f, Amplify %+.1f (wanted %+.1f), short %s' %
                  (p['loudness'], p['peak'], p['delta'], p['boost'], p['want'], p.get('short_by', 0)))
            self.assertEqual(p['delta'], 15.0)
            self.assertGreater(p['boost'], 10)
            # "Render" it with that Volume and boost: it lands on target, peak in range.
            g = 10 ** ((p['delta'] + p['boost']) / 20)
            write_wav(w, np.concatenate([pad, x * g, pad]))
            q = A.plan(w, [dict(c, maxv=15.0, boost=p['boost'])], FFMPEG)[0]
            print('after: loudness %.1f, peak %.1f -> Volume %+.2f, Amplify %+.2f' % (q['loudness'], q['peak'], q['delta'], q['boost']))
            self.assertGreaterEqual(q['peak'], -9.05); self.assertLessEqual(q['peak'], -5.95)
            # Re-run: no second boost, the same one stays (within a rounding step).
            self.assertLess(abs(q['delta']), 0.05); self.assertLess(abs(q['boost'] - p['boost']), 0.05)

if __name__ == '__main__':
    unittest.main()
