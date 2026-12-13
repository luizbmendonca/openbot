#!/usr/bin/env python3
"""Inspect repository-local Shipflow CI state without writes or external access."""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
from pathlib import Path, PurePosixPath
from typing import Any, Literal


SKILL_ROOT = Path(__file__).resolve().parents[1]
SOURCE_SKILL_RELATIVE = PurePosixPath("ci-flow/.agents/skills/shipflow-ci")
RUNTIME_RELATIVE = PurePosixPath(".agents/skills/shipflow-ci")
RUNTIME_SENTINELS = (
    PurePosixPath("SKILL.md"),
    PurePosixPath("agents/openai.yaml"),
    PurePosixPath("scripts/inspect_ci.py"),
    PurePosixPath("scripts/configure_ci.py"),
    PurePosixPath("scripts/verify_ghcr.py"),
    PurePosixPath("scripts/northflank.py"),
    PurePosixPath("assets/project-template/.github/workflows/shipflow-ci.yml"),
    PurePosixPath("references/operator-contract.md"),
    PurePosixPath("references/inspection-contract.md"),
    PurePosixPath("references/configuration-contract.md"),
    PurePosixPath("references/workflow-contract.md"),
    PurePosixPath("references/northflank-contract.md"),
    PurePosixPath("references/first-spike-runbook.md"),
)
WORKFLOW_RELATIVE = PurePosixPath(".github/workflows/shipflow-ci.yml")
CONFIG_RELATIVE = PurePosixPath(".shipflow/ci/config.json")
WORKFLOW_ASSET_RELATIVE = PurePosixPath(
    "assets/project-template/.github/workflows/shipflow-ci.yml"
)
OPERATION = "shipflow.inspect-ci"
EXTERNAL_STATE = "not_inspected"
MAX_VERIFY_COMMAND_BYTES = 4096

PathState = Literal["absent", "present", "unsafe"]


def is_utf8_text(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return value.encode("utf-8").decode("utf-8") == value
    except UnicodeError:
        return False


def safe_target_text(target: Path) -> str:
    value = str(target)
    return value if is_utf8_text(value) else "<non-utf8-target>"


def canonical_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


def absolute_input(target: Path) -> Path:
    return Path(os.path.abspath(os.fspath(target)))


def current_source_root() -> Path | None:
    try:
        candidate = SKILL_ROOT.parents[3]
        expected = candidate / Path(SOURCE_SKILL_RELATIVE.as_posix())
        if expected.resolve(strict=True) == SKILL_ROOT.resolve(strict=True):
            return candidate.resolve(strict=True)
    except (IndexError, OSError, UnicodeError, ValueError):
        return None
    return None


def is_current_source_target(target: Path) -> bool:
    source_root = current_source_root()
    if source_root is None:
        return False
    return target in {source_root, source_root / "ci-flow"}


def root_is_safe(target: Path) -> bool:
    try:
        metadata = target.lstat()
    except (OSError, UnicodeError, ValueError):
        return False
    return stat.S_ISDIR(metadata.st_mode) and not stat.S_ISLNK(metadata.st_mode)


def local_path_state(
    root: Path,
    relative: PurePosixPath,
    *,
    expected: Literal["file", "directory", "file_or_directory"],
) -> PathState:
    current = root
    for index, part in enumerate(relative.parts):
        current = current / part
        try:
            metadata = current.lstat()
        except FileNotFoundError:
            return "absent"
        except (OSError, UnicodeError, ValueError):
            return "unsafe"
        if stat.S_ISLNK(metadata.st_mode):
            return "unsafe"
        final = index == len(relative.parts) - 1
        if not final and not stat.S_ISDIR(metadata.st_mode):
            return "unsafe"
        if final:
            if expected == "file" and not stat.S_ISREG(metadata.st_mode):
                return "unsafe"
            if expected == "directory" and not stat.S_ISDIR(metadata.st_mode):
                return "unsafe"
            if expected == "file_or_directory" and not (
                stat.S_ISREG(metadata.st_mode) or stat.S_ISDIR(metadata.st_mode)
            ):
                return "unsafe"
    return "present"


def regular_file_bytes(root: Path, relative: PurePosixPath) -> tuple[PathState, bytes | None]:
    state = local_path_state(root, relative, expected="file")
    if state != "present":
        return state, None
    try:
        return "present", (root / Path(relative.as_posix())).read_bytes()
    except (OSError, UnicodeError, ValueError):
        return "unsafe", None


def inspect_runtime(root: Path) -> tuple[PathState, PathState]:
    footprint_state = local_path_state(root, RUNTIME_RELATIVE, expected="directory")
    if footprint_state != "present":
        return footprint_state, footprint_state
    sentinel_states = {
        local_path_state(root, RUNTIME_RELATIVE / relative, expected="file")
        for relative in RUNTIME_SENTINELS
    }
    if "unsafe" in sentinel_states:
        return "unsafe", footprint_state
    if "absent" in sentinel_states:
        return "absent", footprint_state
    return "present", footprint_state


def canonical_workflow_bytes() -> bytes | None:
    state, content = regular_file_bytes(SKILL_ROOT, WORKFLOW_ASSET_RELATIVE)
    return content if state == "present" else None


def inspect_workflow(root: Path) -> str:
    state, content = regular_file_bytes(root, WORKFLOW_RELATIVE)
    if state == "absent":
        return "absent"
    if state == "unsafe":
        return "unsafe"
    canonical = canonical_workflow_bytes()
    if canonical is None:
        return "unsafe"
    return "canonical" if content == canonical else "different"


def exact_keys(value: object, expected: set[str]) -> bool:
    return isinstance(value, dict) and set(value) == expected


def unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def reject_json_constant(_value: str) -> None:
    raise ValueError("non-standard JSON constant")


def safe_relative(value: object, *, allow_dot: bool = False) -> str | None:
    if not is_utf8_text(value):
        return None
    assert isinstance(value, str)
    if value == "." and allow_dot:
        return value
    if (
        not value
        or "\\" in value
        or any(ord(character) < 32 or ord(character) == 127 for character in value)
    ):
        return None
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or "." in path.parts:
        return None
    if path.as_posix() != value:
        return None
    return value


def valid_verify_command(value: object) -> bool:
    return (
        is_utf8_text(value)
        and isinstance(value, str)
        and bool(value)
        and value == value.strip()
        and not any(ord(character) < 32 or ord(character) == 127 for character in value)
        and len(value.encode("utf-8")) <= MAX_VERIFY_COMMAND_BYTES
    )


def valid_readiness_path(value: object) -> bool:
    path_pattern = re.compile(
        r"/(?!/)(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})*"
    )
    return (
        is_utf8_text(value)
        and isinstance(value, str)
        and path_pattern.fullmatch(value) is not None
    )


def validate_config(value: object) -> dict[str, Any] | None:
    if not exact_keys(
        value,
        {
            "schema_version",
            "kind",
            "target_environment",
            "verify_command",
            "container",
            "registry",
            "provider",
        },
    ):
        return None
    assert isinstance(value, dict)
    if (
        value["schema_version"] != "1.0"
        or value["kind"] != "shipflow.ci"
        or value["target_environment"] != "sandbox"
        or not valid_verify_command(value["verify_command"])
    ):
        return None

    container = value["container"]
    if not exact_keys(container, {"dockerfile", "context", "port", "readiness_path"}):
        return None
    assert isinstance(container, dict)
    dockerfile = safe_relative(container["dockerfile"])
    context = safe_relative(container["context"], allow_dot=True)
    port = container["port"]
    readiness_path = container["readiness_path"]
    if (
        dockerfile is None
        or context is None
        or type(port) is not int
        or not 1 <= port <= 65535
        or not valid_readiness_path(readiness_path)
    ):
        return None

    if value["registry"] != {
        "host": "ghcr.io",
        "source_tag_prefix": "sha-",
        "digest_algorithm": "sha256",
    }:
        return None
    if value["provider"] != {
        "name": "northflank",
        "api_token_secret": "NORTHFLANK_API_TOKEN",
        "project_id_variable": "NORTHFLANK_PROJECT_ID",
        "service_id_variable": "NORTHFLANK_SERVICE_ID",
        "registry_credential_id_variable": "NORTHFLANK_REGISTRY_CREDENTIAL_ID",
        "readiness_url_variable": "NORTHFLANK_READINESS_URL",
    }:
        return None
    return {
        "verify_command": value["verify_command"],
        "dockerfile": dockerfile,
        "build_context": context,
        "container_port": port,
        "readiness_path": readiness_path,
    }


def inspect_config(root: Path) -> tuple[str, dict[str, Any] | None]:
    state, content = regular_file_bytes(root, CONFIG_RELATIVE)
    if state == "absent":
        return "absent", None
    if state == "unsafe" or content is None:
        return "unsafe", None
    try:
        decoded = json.loads(
            content.decode("utf-8"),
            object_pairs_hook=unique_json_object,
            parse_constant=reject_json_constant,
        )
        contract = validate_config(decoded)
    except (RecursionError, UnicodeError, ValueError):
        return "invalid", None
    return ("valid", contract) if contract is not None else ("invalid", None)


def product_artifact_state(root: Path, value: str, *, directory: bool) -> PathState:
    if value == "." and directory:
        return "present"
    relative = PurePosixPath(value)
    return local_path_state(root, relative, expected="directory" if directory else "file")


def product_markers_present(root: Path) -> bool:
    markers = (
        (PurePosixPath(".git"), "file_or_directory"),
        (PurePosixPath("Dockerfile"), "file"),
        (PurePosixPath(".shipflow/base-files.json"), "file"),
    )
    return any(local_path_state(root, path, expected=kind) == "present" for path, kind in markers)


def choose_gate(
    *,
    context: str,
    runtime_state: PathState,
    workflow_state: str,
    config_state: str,
    contract: dict[str, Any] | None,
) -> str:
    if context == "shipflow_source":
        return "source_authorship_only"
    if context == "unknown":
        return "select_product_target"
    if runtime_state == "unsafe":
        return "resolve_local_conflict"
    if runtime_state == "absent":
        return "install_runtime"
    if workflow_state == "absent" and config_state == "absent":
        return "product_readiness"
    if workflow_state != "canonical" or config_state != "valid" or contract is None:
        return "resolve_local_conflict"
    artifact_states = {
        contract["dockerfile"]["state"],
        contract["context"]["state"],
    }
    return "external_state_required" if artifact_states == {"present"} else "product_readiness"


def unsafe_result(target: Path) -> dict[str, Any]:
    return {
        "schema_version": "1.0",
        "operation": OPERATION,
        "status": "attention",
        "target": safe_target_text(target),
        "target_state": "unsafe",
        "context": {
            "kind": "unknown",
            "live_operations_allowed": False,
        },
        "runtime": {
            "path": RUNTIME_RELATIVE.as_posix(),
            "present": False,
            "state": "unsafe",
        },
        "workflow": {"path": WORKFLOW_RELATIVE.as_posix(), "state": "unsafe"},
        "config": {"path": CONFIG_RELATIVE.as_posix(), "state": "unsafe"},
        "product_contract": None,
        "next_local_gate": "resolve_local_conflict",
        "external_state": EXTERNAL_STATE,
        "writes_performed": 0,
    }


def inspect(target_input: Path) -> tuple[dict[str, Any], bool]:
    absolute = absolute_input(target_input)
    if not is_utf8_text(str(absolute)):
        return unsafe_result(absolute), False
    if not root_is_safe(absolute):
        return unsafe_result(absolute), False
    try:
        target = absolute.resolve(strict=True)
    except (OSError, UnicodeError, ValueError):
        return unsafe_result(absolute), False
    if not is_utf8_text(str(target)):
        return unsafe_result(absolute), False

    runtime_state, runtime_footprint_state = inspect_runtime(target)
    workflow_state = inspect_workflow(target)
    config_state, contract_values = inspect_config(target)
    if is_current_source_target(target):
        context = "shipflow_source"
    elif (
        runtime_footprint_state != "absent"
        or workflow_state != "absent"
        or config_state != "absent"
        or product_markers_present(target)
    ):
        context = "product"
    else:
        context = "unknown"

    product_contract = None
    if contract_values is not None:
        product_contract = {
            "verify_command": contract_values["verify_command"],
            "dockerfile": {
                "path": contract_values["dockerfile"],
                "state": product_artifact_state(
                    target, contract_values["dockerfile"], directory=False
                ),
            },
            "context": {
                "path": contract_values["build_context"],
                "state": product_artifact_state(
                    target, contract_values["build_context"], directory=True
                ),
            },
            "port": contract_values["container_port"],
            "readiness_path": contract_values["readiness_path"],
        }

    gate = choose_gate(
        context=context,
        runtime_state=runtime_state,
        workflow_state=workflow_state,
        config_state=config_state,
        contract=product_contract,
    )
    result = {
        "schema_version": "1.0",
        "operation": OPERATION,
        "status": (
            "ok"
            if gate in {"source_authorship_only", "external_state_required"}
            else "attention"
        ),
        "target": safe_target_text(target),
        "target_state": "safe",
        "context": {
            "kind": context,
            "live_operations_allowed": context == "product",
        },
        "runtime": {
            "path": RUNTIME_RELATIVE.as_posix(),
            "present": runtime_state == "present",
            "state": runtime_state,
        },
        "workflow": {"path": WORKFLOW_RELATIVE.as_posix(), "state": workflow_state},
        "config": {"path": CONFIG_RELATIVE.as_posix(), "state": config_state},
        "product_contract": product_contract,
        "next_local_gate": gate,
        "external_state": EXTERNAL_STATE,
        "writes_performed": 0,
    }
    return result, True


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, type=Path)
    return parser.parse_args()


def main() -> int:
    result, safe = inspect(parse_arguments().target)
    print(canonical_bytes(result).decode("utf-8"), end="")
    return 0 if safe else 2


if __name__ == "__main__":
    raise SystemExit(main())
