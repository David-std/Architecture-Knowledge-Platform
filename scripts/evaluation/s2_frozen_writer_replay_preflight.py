#!/usr/bin/env python3
"""Read-only frozen S2 replay readiness check; never starts infrastructure.

Reports custody/configuration prerequisites, not Writer correctness or index
snapshot attestation. Runs entirely on loopback and the existing local Docker DB.
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import re
import socket
import subprocess
import urllib.request
import zipfile
from pathlib import Path

REQUIRED_SERVICES = ("akp-s2-eval-postgres-1", "akp-s2-eval-minio-1")
SHA = re.compile(r"^[a-f0-9]{64}$")
DISPOSITIONS = ("EXPLICITLY_DECIDABLE", "NOT_SUPPORTED")


def sha_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def inspect_corpus(dataset: Path, previous: dict) -> dict:
    if sha_bytes(dataset.read_bytes()) != previous.get("datasetSha256"):
        raise ValueError("FROZEN_ARCHIVE_SHA_CHANGED")
    with zipfile.ZipFile(dataset) as archive:
        proposals = json.loads(archive.read("owner-case-proposals-240.json"))["cases"]
        families = json.loads(archive.read("candidate-source-manifest.json"))["families"]
        if len(proposals) != 240 or len(families) != 12:
            raise ValueError("FROZEN_COHORT_SIZE_CHANGED")
        original_hashes = {}
        for entry in families:
            name = entry["publisherFamily"]
            files = entry["files"]
            if (name in original_hashes or len(files) != 1
                    or not SHA.fullmatch(files[0]["sourceSha256"])
                    or sha_bytes(archive.read(files[0]["localRelativePath"]))
                    != files[0]["sourceSha256"]):
                raise ValueError("FROZEN_ORIGINAL_SHA_OR_FAMILY_CHANGED")
            original_hashes[name] = files[0]["sourceSha256"]
        if len(set(original_hashes.values())) != 12:
            raise ValueError("FROZEN_ORIGINAL_SHA_NOT_UNIQUE")
    keys = set()
    bins = collections.Counter()
    for item in proposals:
        key = item["questionKeySha256"]
        if (not SHA.fullmatch(key) or key in keys
                or item["sourceFamily"] not in original_hashes
                or item["language"] not in ("en", "es")
                or item["proposedDisposition"] not in DISPOSITIONS):
            raise ValueError("FROZEN_CASE_IDENTITY_CHANGED")
        keys.add(key)
        bins[(item["proposedDisposition"], item["language"])] += 1
    if any(bins[(d, lang)] != 60 for d in DISPOSITIONS for lang in ("en", "es")):
        raise ValueError("FROZEN_COHORT_BALANCE_CHANGED")
    return {
        "frozenDatasetSha256": previous["datasetSha256"],
        "frozenOriginalsVerified": 12,
        "frozenCaseIdentitiesVerified": 240,
        "positiveEnglish": 60,
        "positiveSpanish": 60,
        "negativeEnglish": 60,
        "negativeSpanish": 60,
    }


def port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def ollama_matches(model: str, digest: str) -> bool:
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=3) as r:
            if r.status != 200:
                return False
            found = json.load(r)
        return any(m.get("name") == model and m.get("digest") == digest
                   for m in found.get("models", []))
    except (OSError, ValueError, KeyError):
        return False


def docker_running() -> set[str]:
    try:
        result = subprocess.run(
            ["docker", "ps", "--format", "{{.Names}}"], capture_output=True,
            text=True, timeout=12, check=False,
        )
        return set(result.stdout.splitlines()) if result.returncode == 0 else set()
    except (OSError, subprocess.TimeoutExpired):
        return set()


def source_counts() -> dict | None:
    queries = {
        "sourceUnits": "select count(*) from source_projection_units",
        "sourceVectors": "select count(*) from source_projection_embeddings",
        "readySourceGenerations": (
            "select count(*) from source_projection_embedding_state where ready"
        ),
        "orphanedSourceVectors": (
            "select count(*) from source_projection_embeddings e "
            "left join source_projection_units u "
            "on e.source_artifact_id=u.source_artifact_id and e.unit_key=u.unit_key "
            "where u.unit_key is null"
        ),
        "vectorUnitBodyHashMismatches": (
            "select count(*) from source_projection_embeddings e "
            "join source_projection_units u "
            "on e.source_artifact_id=u.source_artifact_id and e.unit_key=u.unit_key "
            "where e.body_sha256 is distinct from u.body_sha256"
        ),
        "unreadyOrMismatchedVectorProfiles": (
            "select count(*) from source_projection_embeddings e "
            "left join source_projection_embedding_state s "
            "on e.source_artifact_id=s.source_artifact_id "
            "where s.source_artifact_id is null or not s.ready "
            "or e.profile_sha256 is distinct from s.profile_sha256"
        ),
        "readyStateExpectedUnits": (
            "select coalesce(sum(expected_units),0) "
            "from source_projection_embedding_state where ready"
        ),
        "minEmbeddingDimensions": (
            "select min(vector_dims(embedding)) from source_projection_embeddings"
        ),
        "maxEmbeddingDimensions": (
            "select max(vector_dims(embedding)) from source_projection_embeddings"
        ),
    }
    counts = {}
    for key, sql in queries.items():
        try:
            result = subprocess.run(
                ["docker", "exec", "akp-s2-eval-postgres-1",
                 "psql", "-U", "akp", "-d", "akp", "-At", "-c", sql],
                capture_output=True, text=True, timeout=12, check=False,
            )
            if result.returncode != 0:
                return None
            counts[key] = int(result.stdout.strip())
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return None
    return counts


def inspect_state(state: Path) -> bool:
    # Validate presence only. Never return or log the bearer credential.
    try:
        data = json.loads(state.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return False
    return all(isinstance(data.get(k), str) and bool(data[k])
               for k in ("token", "spaceId", "vaultId"))


def build_report(dataset: Path, previous_path: Path, state: Path) -> dict:
    previous = json.loads(previous_path.read_text(encoding="utf8"))
    corpus = inspect_corpus(dataset, previous)
    if not SHA.fullmatch(previous.get("writerModelDigest", "")):
        raise ValueError("PINNED_MODEL_DIGEST_INVALID")
    active = docker_running()
    docker_ok = all(name in active for name in REQUIRED_SERVICES)
    counts = source_counts() if docker_ok else None
    expected_counts = previous["indexCounts"]
    count_match = (counts is not None
                   and counts.get("sourceUnits") == expected_counts["units"]
                   and counts.get("sourceVectors") == expected_counts["vectors"]
                   and counts.get("readySourceGenerations") == expected_counts["readyGenerations"]
                   and counts.get("readyStateExpectedUnits") == expected_counts["units"]
                   and counts.get("orphanedSourceVectors") == 0
                   and counts.get("vectorUnitBodyHashMismatches") == 0
                   and counts.get("unreadyOrMismatchedVectorProfiles") == 0
                   and counts.get("minEmbeddingDimensions") == 384
                   and counts.get("maxEmbeddingDimensions") == 384)
    api_up = port_open(18080)
    model_up = port_open(11434)
    model_match = model_up and ollama_matches(
        previous["writerModel"], previous["writerModelDigest"])
    auth_ready = inspect_state(state)
    prerequisites = {
        "privateAuthStatePresent": auth_ready,
        "apiLoopbackPortAvailable": api_up,
        "modelLoopbackPortAvailable": model_up,
        "pinnedModelDigestAvailable": model_match,
        "isolatedDatabaseAndObjectStoreRunning": docker_ok,
        "historicalSourceAndEmbeddingCountsMatch": count_match,
    }
    return {
        "schemaVersion": "akp.s2.frozen-writer-replay-readiness.v1",
        "assessmentKind": "READ_ONLY_NO_MODEL_INVOCATION",
        **corpus,
        "historicalIndexContentsSha256": previous["indexContentsSha256"],
        "historicalIndexIdentitySha256": previous["unitIdentitiesSha256"],
        "currentFullIndexSnapshotAttested": False,
        "currentAPICommitAndRuntimeFlagsAttested": False,
        "indexCountsIfReadable": counts,
        "prerequisites": prerequisites,
        "transportReady": all(prerequisites.values()),
        "exactComparableReplayCertified": False,
        "productionAnswerAccuracyMeasured": False,
        "independentSemanticGoldVerified": False,
        "releaseGateAccepted": False,
    }


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--dataset", type=Path, required=True)
    p.add_argument("--previous-preflight", type=Path, required=True)
    p.add_argument("--state", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    inputs = (args.dataset, args.previous_preflight, args.state)
    if args.output.exists() or args.output.resolve() in {v.resolve() for v in inputs}:
        raise ValueError("REPLAY_PREFLIGHT_OUTPUT_EXISTS_OR_COLLIDES")
    report = build_report(args.dataset, args.previous_preflight, args.state)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf8")
    print(json.dumps({
        "frozenCaseIdentitiesVerified": report["frozenCaseIdentitiesVerified"],
        "frozenOriginalsVerified": report["frozenOriginalsVerified"],
        "prerequisites": report["prerequisites"],
        "transportReady": report["transportReady"],
        "exactComparableReplayCertified": False,
    }))
    return 0 if report["transportReady"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
