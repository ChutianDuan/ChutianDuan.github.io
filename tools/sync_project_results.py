"""Extract public measurements or check the published data and original screenshots offline."""

import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
from statistics import median
import subprocess


DESTINATION = Path(__file__).resolve().parents[1] / "source/_data/measurements.json"
ASSETS = DESTINATION.parents[1] / "assets"
NOTE_PLOTS = DESTINATION.parents[1] / "img/notes/学习/AI模型开发/RAG工程实践/图"
RAG_PLOTS = {
    "retrieval": ("compare_metrics", "eval_accuracy", "gpu_memory", "loss_curve"),
    "qwen": ("router-confusion", "kk-outcomes", "throughput", "concurrency-latency"),
}


class Snapshot:
    """Read committed files only. Never run project code or copy local experiment directories."""

    def __init__(self, root):
        self.root = root
        self.revision = self.git("rev-parse", "--verify", "HEAD").decode().strip()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.root, *args])

    def read(self, path):
        return self.git("show", f"{self.revision}:{path}")


def check_media(folder, repo, upstream, diagram, screenshots):
    original = folder / diagram
    if not original.is_file() or original.read_bytes() != repo.read(f"{upstream}/{diagram}"):
        raise ValueError(f"Architecture diagram out of sync: {diagram}")
    for local in sorted((folder / "workbench").glob("*.png")):
        if local.read_bytes() != repo.read(f"{upstream}/{screenshots}/{local.name}"):
            raise ValueError(f"Workbench image out of sync: {local.name}")


def check_note_plots(folder, repo):
    for group, names in RAG_PLOTS.items():
        for name in names:
            image = folder / f"{name}.png"
            upstream = f"model_lab/docs/images/{group}/{image.name}"
            if not image.is_file() or image.read_bytes() != repo.read(upstream):
                raise ValueError(f"Note plot out of sync: {upstream}")


def vision(repo):
    folder = "handbook/results/"
    report = json.loads(repo.read(folder + "reference.json"))
    for name in ("matrices.csv", "ptq.csv", "ptq.json", "coverage.json"):
        if hashlib.sha256(repo.read(folder + name)).hexdigest() != report["sources_sha256"][name]:
            raise ValueError(f"Stale reference.json for {name}")
    records = list(csv.DictReader(io.StringIO(repo.read(folder + "matrices.csv").decode())))
    runs = {row["run_id"]: row for row in records}
    if len(runs) != len(records):
        raise ValueError("Duplicate run IDs in matrices.csv")

    def summarize(section, repetitions, fields):
        results = {}
        for row in report["sections"][section]:
            values = row["values"]
            if len(set(row["runs"])) != repetitions or len(row["runs"]) != repetitions:
                raise ValueError(f"Unexpected run count in {section}")
            point = {}
            for key in fields.split():
                # Accuracy is one independent evaluation per weight, not six timing runs.
                size = repetitions if key == "fps" or (section != "traffic" and key != "dense_recall") else 1
                if len(values[key]) != size:
                    raise ValueError(f"Unexpected sample count for {section}.{key}")
                point[key] = round(median(values[key]), 8)
            if section == "schedule":
                trials = [runs[run_id] for run_id in row["runs"]]
                point["rss"] = median(float(r["rss_peak_mib"]) for r in trials)
                for key in ("detected_frames", "valid_frames"):
                    point[key] = sum(int(r[key]) for r in trials)
            if section == "traffic":
                point["range"] = [min(values["fps"]), max(values["fps"])]
            results[row["name"]] = point
        return results

    def minutes(kind):
        soak = json.loads(repo.read(folder + kind + "-soak.json"))
        rows = soak["intervals"]
        run = runs[soak["run_id"]]
        if run["kind"] != soak["kind"] or soak["window_seconds"] != 600:
            raise ValueError(f"Unexpected soak run for {kind}")
        if len(rows) != 10 or any(r["seconds"] != 60 or r["start_seconds"] != i * 60 for i, r in enumerate(rows)):
            raise ValueError(f"Expected ten consecutive minutes for {kind}")
        frames = [r["detected_frames"] for r in rows]
        if sum(frames) != int(run["detected_frames"]):
            raise ValueError(f"Frame count mismatch for {kind}")
        return {
            "frames": frames,
            "total": int(run["valid_frames"]),
            # An aggregate percentile cannot be reconstructed from per-minute percentiles.
            "overallP99": float(run["detection_p99_ms"]),
            "p99": [round(r["latency_ms"]["p99"], 5) for r in rows],
            "rss": max(r["resources"]["rss_peak_mib"] for r in rows),
            "temp": max(r["resources"]["temperature_peak_c"] for r in rows),
        }

    return {
        "revision": repo.revision, "date": report["date_utc"],
        "schedule": summarize("schedule", 4, "detection_fps detection_p99_ms cpu_percent npu0_percent npu1_percent npu2_percent"),
        "input": summarize("input", 4, "input_p50 input_p95 detection_fps detection_p99_ms cpu_percent"),
        "traffic": summarize("traffic", 6, "fps map50 map50_95 f1 size_mib"),
        "dual": summarize("dual", 6, "detection_fps detection_p99_ms detection_coverage recall dense_recall local_idf1 global_idf1"),
        "soak": {kind: minutes(kind) for kind in ("dual", "single")},
    }


def model_lab(repo):
    history = json.loads(repo.read("model_lab/application/frontend/src/experiments/history.json"))
    data = history["retrieval"]
    if len(history["training"]) != 2:
        raise ValueError("Expected two independent training stages")
    evaluation = data["evaluation"]
    if evaluation["num_queries"] <= 0 or evaluation["num_queries"] != evaluation["num_triplets"]:
        raise ValueError("The ranking comparison needs one labelled triplet per query")
    stages = []
    for stage in history["training"]:
        def samples(key, stride):
            rows = [(row["step"], row[key]) for row in stage["log_history"] if key in row]
            # Only compress the step axis if no samples would be lost or interpolated.
            if [step for step, _ in rows] != list(range(stride, stage["global_step"] + 1, stride)):
                raise ValueError(f"Non-uniform sampling for {key}")
            return [value for _, value in rows]

        config = stage["config"]
        stages.append({
            "samples": stage["samples"], "steps": stage["global_step"],
            "epochs": config["num_epochs"], "margin": config["triplet_margin"], "rate": config["learning_rate"],
            "loss": samples("loss", 50), "accuracy": samples("eval_triplet_dev_cosine_accuracy", 500),
            "learningRate": samples("learning_rate", 50),
        })
    rankings = {}
    for key in ("base", "stage1", "lora"):
        scores = data["pseudo_retrieval"][key]
        if data["triplet_level"][key]["num_triplets"] != evaluation["num_triplets"]:
            raise ValueError(f"Mismatched evaluation sample count for {key}")
        rankings[key] = {k: scores[k] for k in ("Recall@1", "Recall@5", "Recall@10", "MRR@10", "NDCG@10")}
        rankings[key]["triplet"] = data["triplet_level"][key]["triplet_accuracy"]
    routing = {}
    for key in ("baseline", "adapter"):
        run = history["router"]["runs"][key]["summary"]
        matrix = run["confusion_matrix_rows_are_truth"]
        if sum(sum(row.values()) for row in matrix.values()) != run["sample_count"]:
            raise ValueError(f"Inconsistent routing confusion matrix for {key}")
        routing[key] = {
            "matrix": matrix, "macroF1": run["macro_f1"], "fallbacks": run["fallback_count"],
            "p50": run["latency_ms_p50"], "smallRate": run["small_routing_rate"],
        }
    return {
        "revision": repo.revision, "queries": evaluation["num_queries"],
        "candidates": evaluation["num_docs"], "rankings": rankings, "training": stages, "routing": routing,
        "concurrency": [
            {"clients": r["concurrency"], "throughput": r["output_tokens_per_second"], "ttft": r["ttft_seconds"]["p95"]}
            for r in history["performance"]["suites"]["concurrency"]
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("vision_repo", type=Path)
    parser.add_argument("rag_repo", type=Path)
    parser.add_argument("--check", action="store_true", help="Fail on drift without writing files")
    args = parser.parse_args()
    rk, rag = Snapshot(args.vision_repo), Snapshot(args.rag_repo)
    data = {"rk3588": vision(rk), "rag": model_lab(rag)}
    output = json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
    if args.check:
        if DESTINATION.read_text(encoding="utf-8") != output:
            raise SystemExit("Project measurements differ from these commits")
        check_media(ASSETS / "yolo", rk, "handbook", "rk3588-dual-camera-architecture.png", "screenshots")
        check_media(ASSETS / "rag", rag, "model_lab/docs/images", "model-lab-agentic-rag.png", "workbench")
        check_note_plots(NOTE_PLOTS, rag)
    else:
        DESTINATION.write_text(output, encoding="utf-8")


if __name__ == "__main__":
    main()
