"""analyse.py: sharing a change between Volume and the Amplify boost, phrase rides and their
keys, and plan() on real quiet Ep 1 dialogue (skipped when the NAS is not mounted).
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

def fake(levels, peak_over=14.0):
    """A measured clip for ride(): levels is a list of (seconds, M dB or None for a pause)."""
    m, sp = [], []
    for sec, lv in levels:
        k = int(round(sec / A.HOP)); m += [-60.0 if lv is None else lv] * k; sp += [lv is not None] * k
    m = np.array(m); sp = np.array(sp)
    return dict(n=len(m), speech=sp, m=m, peak=m + peak_over, floor=-60.0)

def gain_at(keys, t):
    if not keys: return None
    if t <= keys[0][0]: return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1: return v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    return keys[-1][1]

class Ride(unittest.TestCase):
    def test_quiet_phrase_raised_loud_one_left(self):
        ms = fake([(3, -20), (0.6, None), (3, -29), (0.6, None), (3, -20)])
        segs = A.ride(ms, 0.0)
        self.assertEqual(len(segs), 3, segs)
        self.assertEqual(segs[0][2], 0.0); self.assertEqual(segs[2][2], 0.0)
        self.assertGreater(segs[1][2], 5)     # the quiet middle phrase comes up
    def test_small_differences_left_alone(self):
        ms = fake([(3, -20), (0.6, None), (3, -21), (0.6, None), (3, -19.5)])
        self.assertEqual(A.keys_for(A.ride(ms, 0.0), 10.2, 0.0), [])
    def test_loud_word_pulls_only_its_phrase_down(self):
        ms = fake([(3, -20), (0.6, None), (3, -20)])
        ms['peak'][35:40] = 2.0               # a shout in the second phrase
        segs = A.ride(ms, 0.0)
        self.assertEqual(segs[0][2], 0.0, segs)
        self.assertLessEqual(segs[-1][2], A.PEAK_MAX - 2.0 + 0.05)

class Keys(unittest.TestCase):
    def test_two_keys_per_change_none_in_holds(self):
        # 0 dB, then +6, then 0: one straight ramp each way in the short pauses, nothing else.
        k = A.keys_for([[0, 30, 0.0], [36, 66, 6.0], [72, 100, 0.0]], 10.0, 2.0)
        self.assertEqual(len(k), 4, k)
        self.assertEqual([v for _, v in k], [2.0, 8.0, 8.0, 2.0])
        self.assertTrue(3.0 <= k[0][0] < k[1][0] <= 3.6 and 6.6 <= k[2][0] < k[3][0] <= 7.2, k)
    def test_room_tone_in_long_pause_not_raised(self):
        # Both phrases raised, 3 s of room tone between: the pause goes back to the clip's level.
        segs = [[0, 20, 4.0], [50, 70, 4.0]]
        k = A.keys_for(segs, 7.0, 0.0)
        for t in np.arange(2.0 + A.RAMP, 5.0 - A.RAMP, 0.05): self.assertLessEqual(gain_at(k, t), 0.0 + 1e-6, (t, k))
        self.assertAlmostEqual(gain_at(k, 1.0), 4.0); self.assertAlmostEqual(gain_at(k, 6.0), 4.0)
    def test_lead_in_and_tail_not_raised(self):
        k = A.keys_for([[20, 40, 5.0]], 6.0, 0.0)  # speech 2-4 s in a 6 s clip
        self.assertEqual(gain_at(k, 0.5), 0.0); self.assertEqual(gain_at(k, 3.0), 5.0); self.assertEqual(gain_at(k, 5.5), 0.0)
    def test_one_value_no_keys(self):
        self.assertEqual(A.keys_for([[0, 30, 0.0], [36, 66, 0.0]], 7.0, 3.0), [])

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
            # Speech at -20 LUFS, the loudest moment under -1 dBFS.
            self.assertLess(abs(q['loudness'] - A.TARGET), 0.5, q['loudness']); self.assertLessEqual(q['peak'], A.PEAK_MAX + 0.05)
            # Re-run: no second boost, the same one stays (within a rounding step).
            self.assertLess(abs(q['delta']), 0.05); self.assertLess(abs(q['boost'] - p['boost']), 0.05)

class Short(unittest.TestCase):
    # Lee's Ep 2 run (12 Dec, In to Out): a clip piece of 0.3 s stopped the whole run with
    # "operands could not be broadcast together with shapes (3,) (5,)".
    def test_voice_share_one_value_per_frame(self):
        rs = np.random.RandomState(1)
        for n in [1, 2, 3, 4, 5, 6, 40]:
            x = (rs.randn(int(n * A.SR * A.HOP)) * 0.1).astype(np.float32)
            self.assertEqual(len(A.voice_share(x, n)), n)
            self.assertEqual(len(A.vad(x, n)), n)

if __name__ == '__main__':
    unittest.main()
