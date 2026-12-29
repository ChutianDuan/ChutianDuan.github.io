import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from tools.sync_project_results import RAG_PLOTS, check_media, check_note_plots, model_lab, vision


class Fixture:
    revision = "a" * 40

    def __init__(self, files):
        self.files = files

    def read(self, path):
        return self.files[path]


class ResultSyncTests(unittest.TestCase):
    def test_note_plots_match_their_original_experiment_and_are_all_required(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            originals = {}
            for group, names in RAG_PLOTS.items():
                for name in names:
                    file = folder / f"{name}.png"
                    file.write_bytes(name.encode())
                    originals[f"model_lab/docs/images/{group}/{file.name}"] = name.encode()
            repo = Fixture(originals)
            check_note_plots(folder, repo)
            changed = folder / "loss_curve.png"
            changed.write_bytes(b"eval_accuracy")
            with self.assertRaisesRegex(ValueError, "retrieval/loss_curve"):
                check_note_plots(folder, repo)
            changed.unlink()
            with self.assertRaisesRegex(ValueError, "retrieval/loss_curve"):
                check_note_plots(folder, repo)

    def test_rejects_stale_board_report_before_using_its_numbers(self):
        repo = Fixture({
            "handbook/results/reference.json": json.dumps({
                "sources_sha256": {"matrices.csv": hashlib.sha256(b"old").hexdigest()}
            }),
            "handbook/results/matrices.csv": b"changed",
        })
        with self.assertRaisesRegex(ValueError, "Stale reference.json"):
            vision(repo)

    def test_rejects_missing_and_duplicated_steps_instead_of_smoothing_the_curve(self):
        for steps in ([50, 150], [50, 100, 100, 150]):
            first = {
                "samples": 1, "global_step": 150,
                "config": {"num_epochs": 1, "triplet_margin": 0.1, "learning_rate": 0.0001},
                "log_history": [{"step": i, "loss": 0.05} for i in steps],
            }
            with self.subTest(steps=steps), self.assertRaisesRegex(ValueError, "Non-uniform sampling for loss"):
                self.load_history([first, {}])

    def test_rejects_unequal_query_and_triplet_counts(self):
        with self.assertRaisesRegex(ValueError, "one labelled triplet"):
            self.load_history([{}, {}], triplets=2)

    def test_rejects_unexpected_number_of_stages(self):
        with self.assertRaisesRegex(ValueError, "two independent"):
            self.load_history([{}])

    def test_checks_original_image_bytes(self):
        repo = Fixture({"docs/overview.png": b"original", "docs/ui/result.png": b"sample"})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "overview.png").write_bytes(b"original")
            (root / "workbench").mkdir()
            image = root / "workbench/result.png"
            image.write_bytes(b"sample")
            check_media(root, repo, "docs", "overview.png", "ui")
            image.write_bytes(b"different")
            with self.assertRaisesRegex(ValueError, "Workbench image"):
                check_media(root, repo, "docs", "overview.png", "ui")

    @staticmethod
    def load_history(stages, triplets=1):
        data = {
            "training": stages,
            "retrieval": {"evaluation": {"num_triplets": triplets, "num_queries": 1}},
        }
        model_lab(Fixture({"model_lab/application/frontend/src/experiments/history.json": json.dumps(data)}))


if __name__ == "__main__":
    unittest.main()
