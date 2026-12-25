#!/usr/bin/env python3
"""Synthetic fail-closed coverage of S2 frozen replay readiness."""
from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import s2_frozen_writer_replay_preflight as audit


def sha(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


class FrozenReplayPreflightTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dataset = self.root / "frozen.zip"
        self.previous = self.root / "historical.json"
        self.state = self.root / "private-state.json"
        self.output = self.root / "readiness.json"
        original_entries = []
        cases = []
        for family_id in range(12):
            family = f"family-{family_id}"
            original = f"Synthetic original {family}".encode()
            archive_name = f"originals/{family}.txt"
            original_entries.append((family, original, archive_name))
            for disposition in audit.DISPOSITIONS:
                for language in ("en", "es"):
                    for index in range(5):
                        identifier = sha(f"{family}/{language}/{disposition}/{index}".encode())
                        cases.append({
                            "questionKeySha256": identifier,
                            "sourceFamily": family,
                            "language": language,
                            "proposedDisposition": disposition,
                        })
        with zipfile.ZipFile(self.dataset, "w") as archive:
            for _, raw, archive_name in original_entries:
                archive.writestr(archive_name, raw)
            archive.writestr("candidate-source-manifest.json", json.dumps({
                "families": [{
                    "publisherFamily": family,
                    "files": [{"sourceSha256": sha(raw),
                               "localRelativePath": archive_name}],
                } for family, raw, archive_name in original_entries],
            }))
            archive.writestr("owner-case-proposals-240.json", json.dumps({"cases": cases}))
        self.originals = original_entries
        self.cases = cases
        self.historical = {
            "datasetSha256": sha(self.dataset.read_bytes()),
            "indexCounts": {"units": 4502, "vectors": 4502, "readyGenerations": 12},
            "indexContentsSha256": "a" * 64,
            "unitIdentitiesSha256": "b" * 64,
            "writerModel": "synthetic-qwen",
            "writerModelDigest": "c" * 64,
        }
        self.previous.write_text(json.dumps(self.historical), encoding="utf8")
        self.state.write_text(json.dumps({
            "token": "PRIVATE_SENTINEL_TOKEN",
            "spaceId": "synthetic-space",
            "vaultId": "synthetic-vault",
        }), encoding="utf8")

    def test_exact_frozen_original_bytes_and_case_balance(self):
        result = audit.inspect_corpus(self.dataset, self.historical)
        self.assertEqual(result["frozenCaseIdentitiesVerified"], 240)
        self.assertEqual(result["frozenOriginalsVerified"], 12)
        self.assertEqual(result["positiveSpanish"], 60)

    def test_frozen_dataset_mutation_rejected(self):
        self.historical["datasetSha256"] = "f" * 64
        with self.assertRaisesRegex(ValueError, "FROZEN_ARCHIVE_SHA_CHANGED"):
            audit.inspect_corpus(self.dataset, self.historical)

    def test_forged_original_hash_rejected_even_with_new_zip_digest(self):
        mutated = self.root / "mutated.zip"
        with zipfile.ZipFile(self.dataset) as inp, zipfile.ZipFile(mutated, "w") as out:
            for name in inp.namelist():
                content = inp.read(name)
                if name == self.originals[0][2]:
                    content = b"tampered synthetic source"
                out.writestr(name, content)
        self.historical["datasetSha256"] = sha(mutated.read_bytes())
        with self.assertRaisesRegex(ValueError, "FROZEN_ORIGINAL_SHA_OR_FAMILY_CHANGED"):
            audit.inspect_corpus(mutated, self.historical)

    def test_readiness_keeps_full_index_attestation_false(self):
        with patch.object(audit, "docker_running",
                          return_value=set(audit.REQUIRED_SERVICES)), patch.object(
                              audit, "source_counts",
                              return_value={"sourceUnits": 4502, "sourceVectors": 4502,
                                            "readySourceGenerations": 12,
                                            "orphanedSourceVectors": 0,
                                            "vectorUnitBodyHashMismatches": 0,
                                            "unreadyOrMismatchedVectorProfiles": 0,
                                            "readyStateExpectedUnits": 4502,
                                            "minEmbeddingDimensions": 384,
                                            "maxEmbeddingDimensions": 384}), patch.object(
                              audit, "port_open", return_value=True), patch.object(
                              audit, "ollama_matches", return_value=True):
            report = audit.build_report(self.dataset, self.previous, self.state)
        self.assertTrue(report["transportReady"])
        self.assertFalse(report["currentFullIndexSnapshotAttested"])
        self.assertFalse(report["exactComparableReplayCertified"])
        self.assertFalse(report["independentSemanticGoldVerified"])
        self.assertNotIn("PRIVATE_SENTINEL_TOKEN", json.dumps(report))

    def test_missing_model_and_orphaned_vectors_fail_preflight(self):
        with patch.object(audit, "docker_running",
                          return_value=set(audit.REQUIRED_SERVICES)), patch.object(
                              audit, "source_counts",
                              return_value={"sourceUnits": 4502, "sourceVectors": 4502,
                                            "readySourceGenerations": 12,
                                            "orphanedSourceVectors": 1}), patch.object(
                              audit, "port_open", return_value=False):
            report = audit.build_report(self.dataset, self.previous, self.state)
        self.assertFalse(report["transportReady"])
        self.assertFalse(report["prerequisites"]["historicalSourceAndEmbeddingCountsMatch"])
        self.assertFalse(report["prerequisites"]["modelLoopbackPortAvailable"])

    def test_output_collision_rejected_before_any_write(self):
        with patch.object(sys, "argv", [
            "audit", "--dataset", str(self.dataset), "--previous-preflight",
            str(self.previous), "--state", str(self.state),
            "--output", str(self.dataset),
        ]):
            before = self.dataset.read_bytes()
            with self.assertRaisesRegex(ValueError, "OUTPUT_EXISTS_OR_COLLIDES"):
                audit.main()
            self.assertEqual(self.dataset.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
