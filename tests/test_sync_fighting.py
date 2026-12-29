import copy
import unittest

from tools.sync_fighting import measured, network, recording, server, udp


def report(mode="udp"):
    runs = []
    for p99, late in [(2, .1), (7, 0), (1, .2)]:
        runs.append(dict(mode=mode, rooms=64, ok=True, hashErrors=0, recording=False,
                         diskRecording=mode == "reactor", staggerSnapshots=True,
                         tickScope="combinedBotAndServer" if mode == "udp" else "serverAdvanceAndSend",
                         warmupSeconds=5, sampleSeconds=30, ticksSampled=1800,
                         appliedInputsPerSecond=7680, tickP99Ms=p99, deadlineMissPct=late,
                         bandwidthBytesPerSecond=120000, allocations=500, peakRssBytes=2**20,
                         diskFramesTotal=100, diskFailures=0, serverLateCompletionPct=late,
                         stagesMs={"record": {"max": p99 * 2}}))
    return {"reports": [{"protocol": 7, "runs": runs}]}


class FightingResultsTests(unittest.TestCase):
    def test_median_of_runs_worst_overrun_and_no_cross_mode_substitution(self):
        fixture = report()
        fixture["reports"].insert(0, report("reactor")["reports"][0])
        result = udp(fixture, 7, 64)
        self.assertEqual((result["p99"], result["overrun"], result["rss"]), (2, .2, 1))
        with self.assertRaises(ValueError):
            udp(fixture, 6, 64)
        fixture["reports"].append(copy.deepcopy(fixture["reports"][1]))
        with self.assertRaises(ValueError):
            udp(fixture, 7, 64)

    def test_each_repetition_must_match_the_input_and_timing_contract(self):
        for field, value in dict(mode="core", rooms=16, recording=True, warmupSeconds=0,
                                 tickScope="serverAdvanceAndSend", appliedInputsPerSecond=120,
                                 ticksSampled=1799, sampleSeconds=60, hashErrors=1).items():
            with self.subTest(field=field), self.assertRaises(ValueError):
                fixture = report()
                fixture["reports"][0]["runs"][-1][field] = value
                udp(fixture, 7, 64)

    def test_disk_frames_require_verified_output_in_every_trial(self):
        files = [dict(trial=i, frames=100, files=64) for i in (1, 2, 3)]
        self.assertEqual(recording(report("reactor"), files)["frames"], 300)
        files[1]["frames"] -= 1
        with self.assertRaisesRegex(ValueError, "replay verification"):
            recording(report("reactor"), files)
        with self.assertRaises(ValueError):
            measured(report("reactor"), 7, "reactor", 64, recording=True)

    def test_pause_has_its_own_window_and_does_not_pool_percentiles(self):
        fixture = dict(mode="process", rooms=64, seconds=10, requestedPauseMs=150, runs=[])
        for work, completion in [(1, 58), (2, 54), (7, 51)]:
            stats = dict(rooms=64, protocol=7, ticks=600, processCpuPct=3, peakRssBytes=2**20,
                         deadlineMisses=9, stagesMs={"work": {"p99": work},
                                                     "completion": {"p99": completion, "max": 160}})
            client = dict(warmupSeconds=0, verifiedRooms=64, pairedChecks=16, pairedMismatches=0)
            fixture["runs"].append(dict(ok=True, client=client, server=stats))
        row = server(fixture, 64, 150)
        self.assertEqual((row["work"], row["completion"], row["checks"]), (2, 54, 48))
        with self.assertRaises(ValueError):
            server(fixture, 64, 0)

    def test_matrix_requires_each_link_once_and_keeps_different_denominators(self):
        results = []
        for latency in (25, 50, 75):
            for loss in (0, .01, .05):
                link = dict(latencyMs=latency, loss=loss, jitterMs=20, reorder=.02, duplicate=.01)
                results.append(dict(config=dict(seed=42, upstream=link, downstream=link), ok=True,
                                    ticks=3000, healthyTailTicks=60, authorityChecks=160, authorityMismatches=0,
                                    clients=[dict(errorSamples=70, corrections=2, replayFrames=30)] * 2))
        matrix = {"results": results}
        row = network(matrix, 7)[100, 5]
        self.assertEqual((row["samples"], row["checks"], row["corrections"]), (140, 160, 4))
        results[0] = results[1]
        with self.assertRaises(ValueError):
            network(matrix, 7)
