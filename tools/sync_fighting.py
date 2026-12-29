"""Extract Fighting's published results at one Git revision. Never run the upstream project."""

import argparse
import json
import re
from statistics import median

if __package__:
    from .sync_project_results import ASSETS, DESTINATION, Snapshot
else:
    from sync_project_results import ASSETS, DESTINATION, Snapshot


OUTPUT = DESTINATION.with_name("netcode.json")
IMAGE = ASSETS / "fighting/fighting-architecture.png"
MIB = 1024 ** 2


def require(valid, message):
    if not valid:
        raise ValueError(message)


def measured(report, version, mode, rooms, *, stagger=True, recording=False, disk=False):
    """Match every repetition, not just the first run or a report's array position."""
    groups = [group for group in report["reports"] if any(
        r["mode"] == mode and r["rooms"] == rooms for r in group["runs"])]
    label = f"v{version} {mode} {rooms}"
    require(len(groups) == 1 and groups[0]["protocol"] == version, f"Missing/duplicate {label}")
    runs = groups[0]["runs"]
    scope = "combinedBotAndServer" if mode == "udp" else "serverAdvanceAndSend"
    require(len(runs) == 3 and all(
        r["mode"] == mode and r["rooms"] == rooms and r["ok"] and not r["hashErrors"]
        and r["warmupSeconds"] == 5 and r["sampleSeconds"] == 30
        and r["recording"] == recording and r.get("diskRecording", False) == disk
        and (version == 6 or (r["tickScope"] == scope and r["staggerSnapshots"] == stagger))
        for r in runs), f"Unexpected sampling conditions for {label}")
    return runs


def udp(report, version, rooms):
    runs = measured(report, version, "udp", rooms)
    require(all(r["ticksSampled"] == 1800 and r["appliedInputsPerSecond"] == 120 * rooms
                for r in runs), "UDP workloads differ")
    return dict(p99=median(r["tickP99Ms"] for r in runs),
                payload=median(r["bandwidthBytesPerSecond"] for r in runs),
                allocations=median(r["allocations"] for r in runs),
                rss=median(r["peakRssBytes"] for r in runs) / MIB,
                overrun=max(r["deadlineMissPct"] for r in runs))


def server(report, rooms, pause):
    seconds = 10 if pause else 30
    runs = report["runs"]
    require(report["mode"] == "process" and report["rooms"] == rooms and len(runs) == 3
            and report["seconds"] == seconds and report["requestedPauseMs"] == pause
            and all(r["ok"] and r["server"]["rooms"] == rooms and r["server"]["protocol"] == 7
                    and r["server"]["ticks"] == seconds * 60 and r["client"]["warmupSeconds"] == 0
                    and r["client"]["verifiedRooms"] == rooms for r in runs),
            "Expected three independent server processes per scenario")
    servers = [r["server"] for r in runs]
    return dict(rooms=rooms, pause=pause, seconds=seconds, ticks=seconds * 60,
                work=median(s["stagesMs"]["work"]["p99"] for s in servers),
                completion=median(s["stagesMs"]["completion"]["p99"] for s in servers),
                maximum=max(s["stagesMs"]["completion"]["max"] for s in servers),
                misses=[s["deadlineMisses"] for s in servers],
                cpu=median(s["processCpuPct"] for s in servers),
                rss=median(s["peakRssBytes"] for s in servers) / MIB,
                checks=sum(r["client"]["pairedChecks"] for r in runs),
                differences=sum(r["client"]["pairedMismatches"] for r in runs))


def phase(report, *, stagger=True, recording=False):
    runs = measured(report, 7, "reactor", 64, stagger=stagger, recording=recording)
    return dict(peak=max(r["peakDatagramsPerTick"] for r in runs),
                p50=median(r["tickP50Ms"] for r in runs),
                p99=median(r["tickP99Ms"] for r in runs),
                payload=median(r["bandwidthBytesPerSecond"] for r in runs),
                frames=sum(r["recordedFrames"] for r in runs), gaps=sum(r["recordGaps"] for r in runs))


def recording(report, files):
    runs = measured(report, 7, "reactor", 64, disk=True)
    require([f["trial"] for f in files] == [1, 2, 3] and all(
        f["files"] == 64 and f["frames"] == r["diskFramesTotal"] and r["ticksSampled"] == 1800
        and not r["diskFailures"] for r, f in zip(runs, files)), "Incomplete replay verification")
    return dict(p99=median(r["tickP99Ms"] for r in runs),
                recordMax=max(r["stagesMs"]["record"]["max"] for r in runs),
                late=max(r["serverLateCompletionPct"] for r in runs),
                rss=median(r["peakRssBytes"] for r in runs) / MIB,
                files=sum(f["files"] for f in files), frames=sum(f["frames"] for f in files))


def network(matrix, version):
    results = {}
    for r in matrix["results"]:
        config = r["config"]
        link = config["upstream"]
        key = (link["latencyMs"] * 2, link["loss"] * 100)
        clients = r["clients"]
        require(key not in results and len(clients) == 2 and r["ok"]
                and link == config["downstream"] and config["seed"] == 42
                and link["jitterMs"] == 20 and link["reorder"] == .02 and link["duplicate"] == .01
                and r["ticks"] == 3000 and r["healthyTailTicks"] == 60, "Unexpected network matrix")
        row = dict(corrections=sum(c["corrections"] for c in clients),
                   replay=sum(c["replayFrames"] for c in clients))
        if version == 7:
            row.update(samples=sum(c["errorSamples"] for c in clients),
                       checks=r["authorityChecks"], mismatches=r["authorityMismatches"])
        results[key] = row
    require(set(results) == {(t, p) for t in (50, 100, 150) for p in (0, 1, 5)}, "Missing link")
    return results


def recovery(control, enabled):
    def index(report):
        return {(r["maxLead"], r["rttMs"], r["seed"]): r for r in report["runs"]}

    baseline, recovered = index(control), index(enabled)
    limits = (10, 28, 40, 56)
    keys = {(lead, rtt, seed) for lead in limits
            for rtt in (150, 300, 400, 500, 800, 900, 1100, 1300, 1500, 1700)
            for seed in (42, 73, 97, 101, 2024)}
    require(baseline.keys() == recovered.keys() == keys
            and len(control["runs"]) == len(enabled["runs"]) == len(keys)
            and control["arguments"] == enabled["arguments"] + ["--no-clock-recovery"]
            and all(r["bothFreshLast12"] == 12 for r in recovered.values()),
            "Incompatible recovery sweep")
    rows = []
    for limit in limits:
        group = [key for key in keys if key[0] == limit]
        rows.append(dict(limit=limit, trials=len(group), off=sum(not baseline[k]["ok"] for k in group),
                         on=sum(not recovered[k]["ok"] for k in group),
                         neutral=sum(recovered[k]["serverNeutral"] for k in group),
                         held=sum(recovered[k]["serverHeld"] for k in group),
                         slowest=max(recovered[k]["inputRecoveryMs"] for k in group)))
    return rows


def micro(report, version):
    samples = [r for r in report["samples"] if r["version"] == f"v{version}"]
    require(len(samples) == 3 and all(s["read"]["frames"] == 60000 for s in samples),
            "Unexpected replay fixture")
    return dict(input=median(s["codec"]["input"]["bytes"] for s in samples),
                snapshot=median(s["codec"]["state"]["bytes"] for s in samples),
                rss=median(s["read"]["peakRssBytes"] for s in samples) / MIB,
                open=median(s["read"]["loadMs"] for s in samples),
                verify=median(s["read"]["verifyMs"] for s in samples))


def extract(repo):
    def result(name):
        return json.loads(repo.read(f"docs/results/{name}.json"))

    report = repo.read("docs/PERFORMANCE.md").decode()
    builds = re.findall(r"/Fighting/tree/([0-9a-f]{40})", report)
    # This paired, forced-replay test appears in the report, not the link sweep JSON.
    replay = re.search(r"同一批 ([\d,]+) 份.*?领先 (\d+) 帧.*?默认端 ([\d,]+) 次完全相同，"
                       r"实际重放 \*\*([\d,]+) 帧\*\*，参考端 \*\*([\d,]+) 帧", report, re.S)
    require(len(builds) == 2 and replay, "Review the new benchmark baselines and replay report")
    total, lead, hits, actual, forced = (int(n.replace(",", "")) for n in replay.groups())
    require(total * lead == forced and (total - hits) * lead == actual, "Replay counts disagree")
    capacity = [result("capacity-v6"), result("capacity-v7")]
    old, new = (network(result(f"matrix-v{v}"), v) for v in (6, 7))
    verified, disk = result("verification"), result("disk")
    writers = measured(disk, 7, "reactor", 64, disk=True)
    require(all(r["diskQueueCapacity"] == 4096 and not r["diskQueueOverflow"] for r in writers),
            "Unexpected writer queue")
    fixture = result("micro")
    return dict(
        revision=repo.revision, builds=builds,
        udp=[dict(rooms=n, v6=udp(capacity[0], 6, n), v7=udp(capacity[1], 7, n)) for n in (1, 16, 64)],
        process=[server(result(name), n, pause) for name, n, pause in (
            ("process64", 64, 0), ("process256", 256, 0), ("pause", 64, 150))],
        phases=[phase(result("aligned"), stagger=False), phase(capacity[1]),
                phase(result("record"), recording=True)],
        disk=[recording(result(name), verified[name]) for name in ("disk-initial", "disk-sync", "disk")],
        writer=dict(peak=max(r["diskQueuePeak"] for r in writers),
                    close=[r["finalizeMs"] for r in writers]),
        micro=[micro(fixture, v) for v in (6, 7)],
        prediction=dict(total=total, lead=lead, hits=hits, actual=actual, forced=forced),
        matrix=[dict(rtt=int(k[0]), loss=int(k[1]), v6=old[k], v7=new[k]) for k in sorted(new)],
        recovery=recovery(result("control"), result("prediction")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", help="Local Fighting checkout")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    repo = Snapshot(args.path)
    encoded = json.dumps(extract(repo), indent=2, allow_nan=False) + "\n"
    if args.check:
        require(OUTPUT.read_text() == encoded, "Fighting measurements out of sync")
        require(IMAGE.read_bytes() == repo.read("docs/" + IMAGE.name), "Architecture image out of sync")
    else:
        OUTPUT.write_text(encoded)
    print(f"Fighting {repo.revision[:7]} · {OUTPUT.name} {'verified' if args.check else 'updated'}")


if __name__ == "__main__":
    main()
