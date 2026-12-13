#!/usr/bin/env python3
"""Preview or create the repository-local Shipflow CI files."""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import tempfile
from pathlib import Path, PurePosixPath
from typing import Any


SKILL_ROOT = Path(__file__).resolve().parents[1]
SOURCE_SKILL_RELATIVE = PurePosixPath("ci-flow/.agents/skills/shipflow-ci")
WORKFLOW_ASSET_RELATIVE = PurePosixPath(
    "assets/project-template/.github/workflows/shipflow-ci.yml"
)
WORKFLOW_SOURCE = SKILL_ROOT / Path(WORKFLOW_ASSET_RELATIVE.as_posix())
WORKFLOW_TARGET = PurePosixPath(".github/workflows/shipflow-ci.yml")
CONFIG_TARGET = PurePosixPath(".shipflow/ci/config.json")
MAX_VERIFY_COMMAND_BYTES = 4096


class ConfigurationError(RuntimeError):
    """A local input or filesystem contract failure."""


def is_utf8_text(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return value.encode("utf-8").decode("utf-8") == value
    except UnicodeError:
        return False


def is_current_source_checkout(target: Path) -> bool:
    """Return whether target is this skill's source repository or CI package."""

    try:
        source_root = SKILL_ROOT.parents[3]
        expected = source_root / Path(SOURCE_SKILL_RELATIVE.as_posix())
        if expected.resolve(strict=True) != SKILL_ROOT.resolve(strict=True):
            return False
        return target in {
            source_root.resolve(strict=True),
            (source_root / "ci-flow").resolve(strict=True),
        }
    except (IndexError, OSError, UnicodeError, ValueError):
        return False


def canonical_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


def safe_relative(value: str, *, label: str, allow_dot: bool = False) -> str:
    if not is_utf8_text(value):
        raise ConfigurationError(f"{label} must be valid UTF-8 text")
    if value == "." and allow_dot:
        return value
    if not value or "\\" in value:
        raise ConfigurationError(f"{label} must be a non-empty POSIX path relative to the repository")
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ConfigurationError(f"{label} cannot contain control characters")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or "." in path.parts:
        raise ConfigurationError(f"{label} must stay inside the repository: {value}")
    return path.as_posix()


def existing_child(root: Path, relative: str, *, label: str, directory: bool) -> Path:
    root_resolved = root.resolve(strict=True)
    if relative == ".":
        return root
    candidate = root
    parts = PurePosixPath(relative).parts
    for index, part in enumerate(parts):
        candidate = candidate / part
        try:
            metadata = candidate.lstat()
        except (OSError, UnicodeError, ValueError) as exc:
            raise ConfigurationError(f"{label} does not exist: {relative}") from exc
        final = index == len(parts) - 1
        if stat.S_ISLNK(metadata.st_mode):
            raise ConfigurationError(f"{label} must not contain symlinks: {relative}")
        if not final and not stat.S_ISDIR(metadata.st_mode):
            raise ConfigurationError(f"{label} has an unsafe ancestor: {relative}")
        if final:
            expected = stat.S_ISDIR(metadata.st_mode) if directory else stat.S_ISREG(
                metadata.st_mode
            )
            if not expected:
                kind = "directory" if directory else "regular file"
                raise ConfigurationError(f"{label} must be a {kind}: {relative}")
    try:
        candidate.resolve(strict=True).relative_to(root_resolved)
    except (OSError, UnicodeError, ValueError) as exc:
        raise ConfigurationError(f"{label} escapes the repository: {relative}") from exc
    return candidate


def validate_verify_command(value: str) -> str:
    if not is_utf8_text(value):
        raise ConfigurationError("verify command must be valid UTF-8 text")
    if not value or value != value.strip():
        raise ConfigurationError("verify command must be non-empty without surrounding whitespace")
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ConfigurationError("verify command cannot contain control characters or line breaks")
    if len(value.encode("utf-8")) > MAX_VERIFY_COMMAND_BYTES:
        raise ConfigurationError(
            f"verify command must be at most {MAX_VERIFY_COMMAND_BYTES} UTF-8 bytes"
        )
    return value


def validate_readiness_path(value: str) -> str:
    if not is_utf8_text(value):
        raise ConfigurationError("readiness path must be valid UTF-8 text")
    path_pattern = re.compile(
        r"/(?!/)(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})*"
    )
    if path_pattern.fullmatch(value) is None:
        raise ConfigurationError(
            "readiness path must be one absolute ASCII RFC3986 path without query or fragment"
        )
    return value


def workflow_asset_bytes() -> bytes:
    current = SKILL_ROOT
    for index, part in enumerate(WORKFLOW_ASSET_RELATIVE.parts):
        current = current / part
        try:
            metadata = current.lstat()
        except (OSError, UnicodeError, ValueError) as exc:
            raise ConfigurationError("workflow asset is missing or unsafe") from exc
        final = index == len(WORKFLOW_ASSET_RELATIVE.parts) - 1
        if stat.S_ISLNK(metadata.st_mode):
            raise ConfigurationError("workflow asset is missing or unsafe")
        if not final and not stat.S_ISDIR(metadata.st_mode):
            raise ConfigurationError("workflow asset is missing or unsafe")
        if final and not stat.S_ISREG(metadata.st_mode):
            raise ConfigurationError("workflow asset is missing or unsafe")
    try:
        return current.read_bytes()
    except (OSError, UnicodeError, ValueError) as exc:
        raise ConfigurationError("workflow asset is missing or unsafe") from exc


def configuration(
    *,
    verify_command: str,
    dockerfile: str,
    context: str,
    container_port: int,
    readiness_path: str,
) -> dict[str, Any]:
    return {
        "schema_version": "1.0",
        "kind": "shipflow.ci",
        "target_environment": "sandbox",
        "verify_command": verify_command,
        "container": {
            "dockerfile": dockerfile,
            "context": context,
            "port": container_port,
            "readiness_path": readiness_path,
        },
        "registry": {
            "host": "ghcr.io",
            "source_tag_prefix": "sha-",
            "digest_algorithm": "sha256",
        },
        "provider": {
            "name": "northflank",
            "api_token_secret": "NORTHFLANK_API_TOKEN",
            "project_id_variable": "NORTHFLANK_PROJECT_ID",
            "service_id_variable": "NORTHFLANK_SERVICE_ID",
            "registry_credential_id_variable": "NORTHFLANK_REGISTRY_CREDENTIAL_ID",
            "readiness_url_variable": "NORTHFLANK_READINESS_URL",
        },
    }


def destination_state(root: Path, relative: PurePosixPath, desired: bytes) -> tuple[str, str | None]:
    current = root
    for part in relative.parts[:-1]:
        current = current / part
        try:
            metadata = current.lstat()
        except FileNotFoundError:
            continue
        except (OSError, UnicodeError, ValueError):
            return "preserved", "ancestor_inaccessible"
        if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
            return "preserved", "unsafe_ancestor"
    path = root / relative
    try:
        metadata = path.lstat()
    except FileNotFoundError:
        return "create", None
    except (OSError, UnicodeError, ValueError):
        return "preserved", "inaccessible"
    if stat.S_ISLNK(metadata.st_mode):
        return "preserved", "symlink"
    if not stat.S_ISREG(metadata.st_mode):
        return "preserved", "not_regular"
    try:
        current_bytes = path.read_bytes()
    except (OSError, UnicodeError, ValueError):
        return "preserved", "inaccessible"
    return ("unchanged", None) if current_bytes == desired else ("preserved", "existing_content")


def atomic_create(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.shipflow-", dir=path.parent)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary_path, 0o644)
        try:
            os.link(temporary_path, path)
        except FileExistsError as exc:
            raise ConfigurationError(f"destination appeared while applying: {path}") from exc
    finally:
        try:
            temporary_path.unlink()
        except FileNotFoundError:
            pass


def configure(
    target: Path,
    *,
    verify_command: str,
    dockerfile: str,
    context: str,
    container_port: int,
    readiness_path: str,
    apply: bool,
) -> dict[str, Any]:
    if not is_utf8_text(str(target)):
        raise ConfigurationError("target path must be valid UTF-8 text")
    try:
        target_input = target.expanduser()
    except (OSError, UnicodeError, ValueError) as exc:
        raise ConfigurationError("target must be an existing directory") from exc
    if not target_input.is_absolute():
        target_input = Path.cwd() / target_input
    try:
        metadata = target_input.lstat()
    except (OSError, UnicodeError, ValueError) as exc:
        raise ConfigurationError("target must be an existing directory") from exc
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
        raise ConfigurationError("target must be an existing non-symlink directory")
    try:
        target = target_input.resolve(strict=True)
    except (OSError, UnicodeError, ValueError) as exc:
        raise ConfigurationError("target must be an existing directory") from exc
    if not is_utf8_text(str(target)):
        raise ConfigurationError("target path must be valid UTF-8 text")
    if is_current_source_checkout(target):
        raise ConfigurationError(
            "target is the Shipflow source checkout; source is authorship-only"
        )

    verify_command = validate_verify_command(verify_command)
    dockerfile = safe_relative(dockerfile, label="Dockerfile path")
    context = safe_relative(context, label="build context", allow_dot=True)
    if not 1 <= container_port <= 65535:
        raise ConfigurationError("container port must be between 1 and 65535")
    readiness_path = validate_readiness_path(readiness_path)
    existing_child(target, dockerfile, label="Dockerfile", directory=False)
    existing_child(target, context, label="build context", directory=True)

    workflow = workflow_asset_bytes()
    config = canonical_bytes(
        configuration(
            verify_command=verify_command,
            dockerfile=dockerfile,
            context=context,
            container_port=container_port,
            readiness_path=readiness_path,
        )
    )
    desired = {WORKFLOW_TARGET: workflow, CONFIG_TARGET: config}
    inspected = {
        relative: destination_state(target, relative, content)
        for relative, content in desired.items()
    }
    conflicts = {
        relative: reason
        for relative, (state, reason) in inspected.items()
        if state == "preserved"
    }

    actions: dict[str, list[dict[str, str]]] = {
        "create": [],
        "created": [],
        "unchanged": [],
        "preserved": [],
    }
    for relative, (state, reason) in inspected.items():
        item = {"path": relative.as_posix()}
        if state == "preserved":
            actions["preserved"].append({**item, "reason": reason or "conflict"})
        elif state == "unchanged":
            actions["unchanged"].append(item)
        else:
            actions["create"].append(item)

    if apply and not conflicts:
        for relative, content in desired.items():
            if inspected[relative][0] == "create":
                atomic_create(target / relative, content)
                item = {"path": relative.as_posix()}
                actions["create"].remove(item)
                actions["created"].append(item)

    changed = bool(actions["created"])
    if not apply:
        status = "planned_with_preserved" if conflicts else "planned"
    elif conflicts:
        status = "unchanged_with_preserved"
    else:
        status = "applied" if changed else "unchanged"
    return {
        "schema_version": "1.0",
        "operation": "shipflow.configure-ci",
        "status": status,
        "mode": "apply" if apply else "preview",
        "target": str(target),
        "actions": actions,
        "writes_performed": len(actions["created"]),
        "required_secret": "NORTHFLANK_API_TOKEN",
        "required_variables": [
            "NORTHFLANK_PROJECT_ID",
            "NORTHFLANK_SERVICE_ID",
            "NORTHFLANK_REGISTRY_CREDENTIAL_ID",
            "NORTHFLANK_READINESS_URL",
        ],
    }


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, type=Path)
    parser.add_argument("--verify-command", required=True)
    parser.add_argument("--dockerfile", required=True)
    parser.add_argument("--context", required=True)
    parser.add_argument("--container-port", required=True, type=int)
    parser.add_argument("--readiness-path", required=True)
    parser.add_argument("--apply", action="store_true", help="Create missing outputs after preview.")
    return parser.parse_args()


def main() -> int:
    arguments = parse_arguments()
    try:
        result = configure(
            arguments.target,
            verify_command=arguments.verify_command,
            dockerfile=arguments.dockerfile,
            context=arguments.context,
            container_port=arguments.container_port,
            readiness_path=arguments.readiness_path,
            apply=arguments.apply,
        )
    except (ConfigurationError, OSError, UnicodeError, ValueError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, ensure_ascii=False), file=os.sys.stderr)
        return 2
    print(canonical_bytes(result).decode("utf-8"), end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
