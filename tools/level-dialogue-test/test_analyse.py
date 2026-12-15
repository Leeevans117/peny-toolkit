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
        # BOOST_MAX is our Hard Limiter's Input Boost cap (40 dB since 14 Dec 2026).
        self.assertEqual(A.split(0, 0, 45), (15, 30, 0.0))
        self.assertEqual(A.split(0, 0, 60), (15, 40, 5.0))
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
        # The quiet middle phrase comes up, by RAISE_MAX at most (Lee, 14 Dec 22:05: no large raises).
        self.assertEqual(segs[1][2], A.RAISE_MAX)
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
        # 0 dB, then +6, then 0: one straight ramp each way centred on the pause, no faster than
        # RATE dB/s (Lee, 14 Dec 22:57), nothing in the holds.
        k = A.keys_for([[0, 30, 0.0], [36, 66, 6.0], [72, 100, 0.0]], 10.0, 2.0)
        self.assertEqual(len(k), 4, k)
        self.assertEqual([v for _, v in k], [2.0, 8.0, 8.0, 2.0])
        self.assertAlmostEqual((k[0][0] + k[1][0]) / 2, 3.3, places=2); self.assertAlmostEqual((k[2][0] + k[3][0]) / 2, 6.9, places=2)
        self.assertAlmostEqual(k[1][0] - k[0][0], 6.0 / A.RATE, places=2)
    def test_room_tone_in_long_pause_holds(self):
        # Lee, 14 Dec 22:57 ("room tone will jump way up and make a pumping sound"): both phrases
        # at one value, 3 s of room tone between: the level HOLDS through the pause (no dip and
        # rise), which is just the clip's level, so no keys at all.
        self.assertEqual(A.keys_for([[0, 20, 4.0], [50, 70, 4.0]], 7.0, 0.0), [])
    def test_lead_in_and_tail_hold(self):
        # One phrase: the level holds from the clip's start to its end (no pumping), so no keys.
        self.assertEqual(A.keys_for([[20, 40, 5.0]], 6.0, 0.0), [])
        # Two: the head holds the first phrase's level and the tail the last one's.
        k = A.keys_for([[10, 20, 0.0], [40, 50, 3.0]], 6.0, 0.0)
        self.assertEqual(gain_at(k, 0.2), 0.0); self.assertEqual(gain_at(k, 5.8), 3.0)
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


def piece(levels, peak_over=14.0, silent=False):
    ms = fake(levels, peak_over); ms['silent'] = silent; return ms

class Takes(unittest.TestCase):
    """Lee, 15 Dec 2026 13:10: one take cut into pieces on A18 jumped 2 -> 13 -> 4 -> 9 dB."""
    def clips(self, n, src='take', gap=0.0, track=17):
        out, a = [], 0.0
        for i in range(n): out.append(dict(track=track, id=str(i), a=a, b=a + 3.0, src=src)); a += 3.0 + gap
        return out
    def test_pieces_of_one_take_stay_together(self):
        cl = self.clips(5)
        mss = [piece([(3, L)]) for L in (-32.7, -43.6, -35.0, -40.0, -39.0)]  # Lee's A18 pieces
        tw = A.take_wants(cl, mss)
        w = [tw[i][0] for i in range(5)]
        own = [A.TARGET - L for L in (-32.7, -43.6, -35.0, -40.0, -39.0)]
        for a, b in zip(w, w[1:]): self.assertLessEqual(abs(a - b), A.TAKE_STEP + 1e-6, w)
        W = A.TARGET - A.emean(np.concatenate([m['m'][m['speech']] for m in mss]))
        for x in w: self.assertLessEqual(abs(x - W), A.TAKE_DEV + A.TAKE_STEP + 1e-6, (w, W))
        self.assertLess(max(w) - min(w), max(own) - min(own) - 5, (w, own))
        self.assertEqual(len(set(tw[i][1] for i in range(5))), 1)
    def test_no_speech_piece_follows_its_neighbour(self):
        cl = self.clips(3)
        mss = [piece([(3, -35.0)]), piece([(3, None)]), piece([(3, -36.0)])]
        tw = A.take_wants(cl, mss)
        self.assertIn(1, tw); self.assertAlmostEqual(tw[1][0], tw[0][0], delta=A.TAKE_STEP)
    def test_not_grouped(self):
        # Another source, a gap over TAKE_GAP, another track, or no source: levelled on their own.
        mss = [piece([(3, -35.0)]), piece([(3, -45.0)])]
        for cl in (self.clips(2, gap=A.TAKE_GAP + 0.5),
                   [dict(track=1, id='0', a=0, b=3, src='a'), dict(track=1, id='1', a=3, b=6, src='b')],
                   [dict(track=1, id='0', a=0, b=3, src='a'), dict(track=2, id='1', a=3, b=6, src='a')],
                   [dict(track=1, id='0', a=0, b=3), dict(track=1, id='1', a=3, b=6)]):
            self.assertEqual(A.take_wants(cl, mss), {}, cl)
    def test_loud_piece_peak_guard_holds_and_neighbours_follow_down(self):
        cl = self.clips(3)
        mss = [piece([(3, -35.0)]), piece([(3, -35.0)], peak_over=30.0), piece([(3, -35.0)])]
        tw = A.take_wants(cl, mss)
        w = [tw[i][0] for i in range(3)]
        self.assertLessEqual(w[1], A.ceiling(True) - float(mss[1]['peak'].max()) + 1e-6)
        for a, b in zip(w, w[1:]): self.assertLessEqual(abs(a - b), A.TAKE_STEP + 1e-6, w)
    def test_no_speech_piece_with_a_slam_holds_its_take_together(self):
        # Review 15 Dec: room-tone piece with a door slam at -2 dBFS between two speech pieces.
        cl = self.clips(3)
        slam = piece([(3, None)]); slam['peak'][10:12] = -2.0
        mss = [piece([(3, -30.0)]), slam, piece([(3, -30.0)])]
        tw = A.take_wants(cl, mss)
        w = [tw[i][0] for i in range(3)]
        self.assertLessEqual(w[1], A.ceiling(True) + 2.0 + 1e-6)
        for a, b in zip(w, w[1:]): self.assertLessEqual(abs(a - b), A.TAKE_STEP + 1e-6, w)
