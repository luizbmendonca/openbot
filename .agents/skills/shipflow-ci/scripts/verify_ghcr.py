#!/usr/bin/env python3
"""Verify that one immutable GHCR artifact matches its source tag and digest."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from dataclasses import dataclass
from typing import Any, Callable, Sequence


SCHEMA_VERSION = "1.0"
COMMAND_TIMEOUT_SECONDS = 30
MAX_COMMAND_OUTPUT_BYTES = 64 * 1024
MAX_ATTEMPT_DIGITS = 10
MAX_ATTEMPT_VALUE = 2_147_483_647
SHA_PATTERN = re.compile(r"[0-9a-f]{40}")
DIGEST_PATTERN = re.compile(r"sha256:[0-9a-f]{64}")
OWNER_PATTERN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})")
REPOSITORY_PATTERN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})")
ATTEMPT_PATTERN = re.compile(r"[1-9][0-9]*")


class ArtifactVerificationError(Exception):
    """A redacted, operator-safe artifact verification failure."""


@dataclass(frozen=True)
class CommandResult:
    returncode: int
    stdout: bytes
    stderr: bytes


Runner = Callable[[Sequence[str], int, int], CommandResult]


def canonical_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def reject_json_constant(_value: str) -> None:
    raise ValueError("non-standard JSON constant")


def validate_repository(value: object) -> str:
    if not isinstance(value, str) or value.count("/") != 1:
        raise ArtifactVerificationError("invalid repository identity")
    try:
        value.encode("ascii")
    except UnicodeError as exc:
        raise ArtifactVerificationError("invalid repository identity") from exc
    owner, repository = value.split("/", maxsplit=1)
    if (
        OWNER_PATTERN.fullmatch(owner) is None
        or REPOSITORY_PATTERN.fullmatch(repository) is None
    ):
        raise ArtifactVerificationError("invalid repository identity")
    return f"ghcr.io/{owner.lower()}/{repository.lower()}"


def validate_sha(value: object) -> str:
    if not isinstance(value, str) or SHA_PATTERN.fullmatch(value) is None:
        raise ArtifactVerificationError("invalid source identity")
    return value


def validate_digest(value: object) -> str:
    if not isinstance(value, str) or DIGEST_PATTERN.fullmatch(value) is None:
        raise ArtifactVerificationError("invalid digest identity")
    return value


def validate_attempt(value: object) -> int:
    if (
        not isinstance(value, str)
        or len(value) > MAX_ATTEMPT_DIGITS
        or ATTEMPT_PATTERN.fullmatch(value) is None
    ):
        raise ArtifactVerificationError("invalid workflow attempt metadata")
    try:
        attempt = int(value)
    except ValueError as exc:
        raise ArtifactVerificationError("invalid workflow attempt metadata") from exc
    if attempt > MAX_ATTEMPT_VALUE:
        raise ArtifactVerificationError("invalid workflow attempt metadata")
    return attempt


def artifact_origin(publication_attempt: int, deployment_attempt: int) -> str:
    if deployment_attempt == publication_attempt:
        return "published-this-attempt"
    if deployment_attempt == publication_attempt + 1:
        return f"reused-from-attempt-{publication_attempt}"
    raise ArtifactVerificationError("unsupported workflow attempt relationship")


def run_docker(
    argv: Sequence[str],
    timeout_seconds: int,
    max_output_bytes: int,
) -> CommandResult:
    try:
        completed = subprocess.run(
            list(argv),
            check=False,
            capture_output=True,
            timeout=timeout_seconds,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ArtifactVerificationError("artifact inspection command failed") from exc
    stdout = completed.stdout
    stderr = completed.stderr
    if not isinstance(stdout, bytes) or not isinstance(stderr, bytes):
        raise ArtifactVerificationError("artifact inspection returned invalid output")
    if len(stdout) + len(stderr) > max_output_bytes:
        raise ArtifactVerificationError("artifact inspection output exceeded its limit")
    return CommandResult(completed.returncode, stdout, stderr)


def inspect_root_digest(reference: str, expected_digest: str, runner: Runner) -> None:
    argv = [
        "docker",
        "buildx",
        "imagetools",
        "inspect",
        "--format",
        "{{json .Manifest.Digest}}",
        reference,
    ]
    try:
        completed = runner(argv, COMMAND_TIMEOUT_SECONDS, MAX_COMMAND_OUTPUT_BYTES)
    except ArtifactVerificationError:
        raise
    except (OSError, subprocess.TimeoutExpired, TimeoutError) as exc:
        raise ArtifactVerificationError("artifact inspection command failed") from exc
    if (
        type(completed.returncode) is not int
        or not isinstance(completed.stdout, bytes)
        or not isinstance(completed.stderr, bytes)
    ):
        raise ArtifactVerificationError("artifact inspection returned invalid output")
    if len(completed.stdout) + len(completed.stderr) > MAX_COMMAND_OUTPUT_BYTES:
        raise ArtifactVerificationError("artifact inspection output exceeded its limit")
    if completed.returncode != 0:
        raise ArtifactVerificationError("artifact inspection command failed")
    try:
        resolved_digest = json.loads(
            completed.stdout.decode("utf-8"),
            object_pairs_hook=unique_json_object,
            parse_constant=reject_json_constant,
        )
    except (RecursionError, UnicodeError, ValueError) as exc:
        raise ArtifactVerificationError("artifact digest output was invalid") from exc
    if not isinstance(resolved_digest, str) or resolved_digest != expected_digest:
        raise ArtifactVerificationError("artifact digest verification failed")


def verify_artifact(
    *,
    github_repository: object,
    source_sha: object,
    image_path: object,
    digest: object,
    publication_attempt: object,
    deployment_attempt: object,
    runner: Runner = run_docker,
) -> dict[str, object]:
    image_repository = validate_repository(github_repository)
    selected_sha = validate_sha(source_sha)
    selected_digest = validate_digest(digest)
    if not isinstance(image_path, str):
        raise ArtifactVerificationError("invalid image identity")
    expected_image_path = f"{image_repository}@{selected_digest}"
    if image_path != expected_image_path:
        raise ArtifactVerificationError("invalid image identity")
    publication = validate_attempt(publication_attempt)
    deployment = validate_attempt(deployment_attempt)
    origin = artifact_origin(publication, deployment)

    source_tag = f"{image_repository}:sha-{selected_sha}"
    inspect_root_digest(source_tag, selected_digest, runner)
    inspect_root_digest(expected_image_path, selected_digest, runner)

    return {
        "schema_version": SCHEMA_VERSION,
        "status": "verified",
        "artifact_status": "verified",
        "artifact_origin": origin,
        "publication_attempt": publication,
        "deployment_attempt": deployment,
        "source_sha": selected_sha,
        "digest": selected_digest,
        "image_path": expected_image_path,
        "verified_digest": selected_digest,
        "verified_image_path": expected_image_path,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify one immutable GHCR artifact before deployment."
    )
    parser.add_argument("--repository", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--digest", required=True)
    parser.add_argument("--publication-attempt", required=True)
    parser.add_argument("--deployment-attempt", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = build_parser().parse_args(argv)
    try:
        result = verify_artifact(
            github_repository=arguments.repository,
            source_sha=arguments.source_sha,
            image_path=arguments.image_path,
            digest=arguments.digest,
            publication_attempt=arguments.publication_attempt,
            deployment_attempt=arguments.deployment_attempt,
        )
    except ArtifactVerificationError as exc:
        print(f"GHCR artifact verification failed: {exc}", file=sys.stderr)
        return 1
    print(canonical_json(result), end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
