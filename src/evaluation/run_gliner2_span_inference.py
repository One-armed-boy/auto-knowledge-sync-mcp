#!/usr/bin/env python3
"""Run a pinned local GLiNER2 model without emitting source text."""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import importlib.metadata
import io
import json
import os
import resource
import statistics
import sys
import time
from pathlib import Path
from typing import Any

MODEL_LABELS = (
    "person", "full_name", "first_name", "middle_name", "last_name", "date_of_birth",
    "email", "phone_number", "address", "street_address", "city", "state_or_region",
    "postal_code", "country", "government_id", "national_id_number", "passport_number",
    "drivers_license_number", "license_number", "tax_id", "tax_number", "bank_account",
    "account_number", "routing_number", "iban", "payment_card", "card_number", "card_expiry",
    "card_cvv", "username", "ip_address", "account_id", "sensitive_account_id", "password",
    "secret", "api_key", "access_token", "recovery_code", "sensitive_date", "document_date",
    "expiration_date", "transaction_date",
)
MODEL_REVISION = "c153999da5f4c509df4322b0c6a1baf3d2c284d7"
SNAPSHOT_SIZE_BYTES = 568116
SNAPSHOT_SHA256 = "7ec92c6195e99944efcb9504ec2d20884c9edee3320e381a81a7441c04acfe26"
MODEL_ARTIFACTS = {
    "config.json": (252, "164f17362bcf9d114067d3465e7374bfdd79ce6b605acb745de5a49dabb9595c"),
    "encoder_config/config.json": (895, "f27dd63cc43a248d2566f0b6ad7a115db353676ce0561dcbca45bac766464c1a"),
    "model.safetensors": (1228421964, "0280f6f39f6012da50b6640bad438d9b7e763a1b0102094115d1b710c4dd79b6"),
    "tokenizer.json": (16020604, "f6df10ec83bea993035b2dd7c39345a3d4fcf23421c2adb6cb4ffc1e6d1bc4b5"),
    "tokenizer_config.json": (711, "233beed1f1095cccfc7907cde31a8d90a0c6aa4fdfaf6493f8e55fd162e81ae6"),
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", required=True, type=Path)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--model-revision", required=True)
    parser.add_argument("--threshold", type=float, default=0.5)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=1)
    return parser.parse_args()


def read_records(path: Path, limit: int | None) -> list[dict[str, Any]]:
    if not path.is_absolute() or not path.is_file() or path.is_symlink():
        raise ValueError("snapshot must be an absolute regular file")
    if path.stat().st_size != SNAPSHOT_SIZE_BYTES or digest_file(path) != SNAPSHOT_SHA256:
        raise ValueError("snapshot does not match the reviewed artifact")
    records: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            value = json.loads(line)
            if not isinstance(value, dict) or not isinstance(value.get("text"), str):
                raise ValueError("snapshot record is invalid")
            if not isinstance(value.get("record_id"), str) or not isinstance(value.get("language"), str):
                raise ValueError("snapshot identity is invalid")
            records.append(value)
            if limit is not None and len(records) >= limit:
                break
    if not records:
        raise ValueError("snapshot has no records")
    return records


def digest_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_model(path: Path, revision: str) -> None:
    if revision != MODEL_REVISION:
        raise ValueError("model revision does not match the reviewed candidate")
    for relative, (expected_size, expected_sha256) in MODEL_ARTIFACTS.items():
        artifact = path / relative
        if not artifact.is_file() or artifact.is_symlink() or artifact.stat().st_size != expected_size:
            raise ValueError("model artifact metadata does not match the reviewed candidate")
        if digest_file(artifact) != expected_sha256:
            raise ValueError("model artifact checksum does not match the reviewed candidate")


def normalize_spans(result: dict[str, Any], text_length: int) -> list[dict[str, Any]]:
    entities = result.get("entities", {})
    if not isinstance(entities, dict):
        raise ValueError("model entities are invalid")
    spans: list[dict[str, Any]] = []
    seen: set[tuple[int, int, str]] = set()
    for label, values in entities.items():
        if label not in MODEL_LABELS or not isinstance(values, list):
            continue
        for value in values:
            if not isinstance(value, dict):
                continue
            start, end, confidence = value.get("start"), value.get("end"), value.get("confidence")
            if not isinstance(start, int) or not isinstance(end, int) or not isinstance(confidence, (int, float)):
                continue
            if start < 0 or end <= start or end > text_length:
                raise ValueError("model returned an invalid span")
            key = (start, end, label)
            if key in seen:
                continue
            seen.add(key)
            spans.append({"start": start, "end": end, "label": label, "confidence": float(confidence)})
    return sorted(spans, key=lambda item: (item["start"], item["end"], item["label"]))


def percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, int((len(ordered) - 1) * fraction)))]


def main() -> None:
    args = parse_args()
    if not args.model.is_absolute() or not args.model.is_dir() or args.model.is_symlink():
        raise ValueError("model must be an absolute directory")
    if not args.output.is_absolute() or args.output.exists():
        raise ValueError("output must be a new absolute path")
    if (
        not 0.0 < args.threshold < 1.0 or args.threads < 1 or args.batch_size < 1
        or (args.limit is not None and args.limit < 1)
    ):
        raise ValueError("evaluation arguments are invalid")

    verify_model(args.model, args.model_revision)
    records = read_records(args.snapshot, args.limit)
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")
    import torch
    from gliner2 import GLiNER2

    torch.set_num_threads(args.threads)
    started = time.perf_counter()
    with contextlib.redirect_stdout(io.StringIO()):
        model = GLiNER2.from_pretrained(str(args.model), map_location="cpu")
    initialization_ms = (time.perf_counter() - started) * 1000

    predictions: list[dict[str, Any]] = []
    latencies: list[float] = []
    for offset in range(0, len(records), args.batch_size):
        batch = records[offset:offset + args.batch_size]
        inference_started = time.perf_counter()
        with contextlib.redirect_stdout(io.StringIO()):
            results = model.batch_extract_entities(
                [record["text"] for record in batch], list(MODEL_LABELS),
                batch_size=args.batch_size, threshold=args.threshold,
                include_confidence=True, include_spans=True,
            )
        batch_duration_ms = (time.perf_counter() - inference_started) * 1000
        amortized_duration_ms = batch_duration_ms / len(batch)
        latencies.extend([amortized_duration_ms] * len(batch))
        for record, result in zip(batch, results, strict=True):
            predictions.append({
                "record_id": record["record_id"],
                "language": record["language"],
                "amortized_duration_ms": amortized_duration_ms,
                "spans": normalize_spans(result, len(record["text"])),
            })
        completed = offset + len(batch)
        if completed % 10 == 0 or completed == len(records):
            print(f"evaluated {completed}/{len(records)} records", file=sys.stderr, flush=True)

    payload = {
        "schema_version": 1,
        "candidate_id": "fastino-gliner2-privacy-filter-pii-multi",
        "model_revision": args.model_revision,
        "threshold": args.threshold,
        "labels": list(MODEL_LABELS),
        "runtime": {
            "python": sys.version.split()[0],
            "gliner2": importlib.metadata.version("gliner2"),
            "transformers": importlib.metadata.version("transformers"),
            "torch": importlib.metadata.version("torch"),
            "threads": args.threads,
            "batch_size": args.batch_size,
            "initialization_ms": initialization_ms,
            "inference_total_ms": sum(latencies),
            "per_record_amortized_ms": {
                "mean": statistics.fmean(latencies),
                "p50": statistics.median(latencies),
                "p95": percentile(latencies, 0.95),
                "maximum": max(latencies),
            },
            "max_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        },
        "records": predictions,
    }
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    print(json.dumps({"records": len(records), "prediction_spans": sum(len(item["spans"]) for item in predictions)}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("GLiNER2 evaluation failed without exposing snapshot content.", file=sys.stderr)
        sys.exit(1)
