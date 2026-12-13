#!/usr/bin/env python3
"""Validate Product Prototype, optional evolutions, and their shaping artifacts.

This validator proves that runtime and product artifacts are structurally safe
and readable. Product or progression quality remains a human/AI judgment, never
a conclusion of this script.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path


LOCK_PATH = ".shipflow/product-decision-shaping.lock.json"
BASE_FILES_PATH = ".shipflow/base-files.json"
PROTOTYPE_PATH = "product/PRODUCT-PROTOTYPE.md"
TECHNICAL_DIRECTION_PATH = "technical/TECHNICAL-DIRECTION.md"
PROGRESSION_PATH = "product/PRODUCT-PROGRESSION.md"
PROGRESSION_PHASES_DIR = "product/progression"
EVOLUTIONS_DIR = "product/evolutions"
PRODUCT_CHANGE_FILENAME = "PRODUCT-CHANGE.md"
EVOLUTION_TECHNICAL_DIRECTION_FILENAME = "TECHNICAL-DIRECTION.md"
EVOLUTION_PROGRESSION_FILENAME = "PRODUCT-PROGRESSION.md"
EVOLUTION_PHASES_DIRNAME = "progression"
EVOLUTION_RECOGNIZED_ENTRY_NAMES = frozenset(
    {
        PRODUCT_CHANGE_FILENAME,
    }
)
CANONICAL_ARTIFACTS_V04 = {
    "product_vision": PROTOTYPE_PATH,
    "product_progression": PROGRESSION_PATH,
}
CANONICAL_ARTIFACTS_V05 = {
    "product_vision": PROTOTYPE_PATH,
    "technical_direction": TECHNICAL_DIRECTION_PATH,
    "product_progression": PROGRESSION_PATH,
}
CANONICAL_ARTIFACTS = CANONICAL_ARTIFACTS_V05
REQUIRED_PRODUCT_PATHS = (
    "product/AGENTS.md",
    "product/README.md",
    PROTOTYPE_PATH,
)
REQUIRED_RUNTIME_PATHS = (
    ".agents/skills/product-decision-shaping/SKILL.md",
    ".agents/skills/product-evidence-research/SKILL.md",
    ".agents/skills/product-technical-feasibility/SKILL.md",
    ".agents/skills/product-prototype-assurance/SKILL.md",
    ".codex/agents/evidence-scout.toml",
    ".codex/agents/distinguished-product-engineer.toml",
    ".codex/agents/product-prototype-reviewer.toml",
    ".shipflow/product-discovery-capabilities.json",
)
PRODUCT_RUNTIME_TREES = (
    ".agents/skills/product-decision-shaping",
    ".agents/skills/product-evidence-research",
    ".agents/skills/product-technical-feasibility",
    ".agents/skills/product-prototype-assurance",
)
PRODUCT_RUNTIME_FILES = {
    ".codex/agents/evidence-scout.toml",
    ".codex/agents/distinguished-product-engineer.toml",
    ".codex/agents/product-prototype-reviewer.toml",
    ".shipflow/product-discovery-capabilities.json",
}
PRODUCT_CREATE_ONLY_PATHS = {
    ".gitattributes",
    "product/AGENTS.md",
    "product/README.md",
    PROTOTYPE_PATH,
    PROGRESSION_PATH,
}
PRODUCT_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
SHA256 = re.compile(r"^sha256:[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
SEMVER = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$")
RFC3339 = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$"
)
STATUSES = {"discovery", "ready", "ready_with_risks", "paused", "stopped"}
OWNER_DECISIONS = {"pending", "proceed", "investigate", "reframe", "pause", "stop"}
FRONTMATTER_KEYS = {
    "schema_version",
    "product_id",
    "product_name",
    "status",
    "owner_decision",
    "updated_at",
}
LEGACY_PROGRESSION_STATUSES = {"not_started", "active", "completed"}
PROGRESSION_LIFECYCLE_STATUSES = {
    "shaping",
    "ready_for_development",
    "in_development",
    "ready_for_deploy",
    "in_production",
    "paused",
    "stopped",
}
PROGRESSION_STATUSES = LEGACY_PROGRESSION_STATUSES | PROGRESSION_LIFECYCLE_STATUSES
PROGRESSION_SCHEMA_VERSIONS = {"product-progression/1"}
PROGRESSION_FRONTMATTER_KEYS = {
    "schema_version",
    "product_id",
    "status",
    "updated_at",
}
TECHNICAL_DIRECTION_FRONTMATTER_KEYS = {
    "schema_version",
    "product_id",
    "execution_policy",
    "updated_at",
}
PRODUCT_CHANGE_FRONTMATTER_KEYS = {
    "schema_version",
    "product_id",
    "evolution_id",
    "updated_at",
}
VALID_STATE_PAIRS = {
    ("discovery", "pending"),
    ("discovery", "investigate"),
    ("discovery", "reframe"),
    ("ready", "proceed"),
    ("ready_with_risks", "proceed"),
    ("paused", "pause"),
    ("stopped", "stop"),
}
SCAFFOLD_NOTE = """This is the living product model. Start with the idea in the Codex conversation; the Product Lead will replace this note with the smallest coherent synthesis and add only sections that become useful.

At the beginning, uncertainty is expected. A vague idea is valid input; it is not a requirement to complete a questionnaire before exploration begins."""
PROGRESSION_SCAFFOLD_NOTE_V04_V05 = """This living map stays inactive until the owner asks to shape product progression or accepts the Product Lead's recommendation to begin it.

`PRODUCT-PROTOTYPE.md` remains the authority for what the product is. When progression begins, this document will hold only the proposed or approved current product result or learning commitment, a conditional next move, useful directional horizons, and the evidence and owner decisions that change the path."""
PROGRESSION_SCAFFOLD_NOTE_V06 = """This living map stays inactive until the owner asks to shape Product Progression or accepts the Product Lead's recommendation to begin it.

`PRODUCT-PROTOTYPE.md` remains the authority for what the product is. When Progression begins, the Product Lead will replace this note with the complete ordered map of small cumulative phases and create one subordinate brief per mapped phase under `product/progression/`. While the map is `shaping`, no Development scope is authorized. After the owner reviews the complete map, selects a current phase, and the map becomes `active`, only that phase authorizes Development scope; future phases stay concrete and revisable."""
PROGRESSION_SCAFFOLD_NOTE_V07 = """This living map stays inactive until the owner asks to shape Product Progression or accepts the Product Lead's recommendation to begin it.

`PRODUCT-PROTOTYPE.md` remains the authority for what the product is. When Progression begins, the Product Lead will replace this note with the complete ordered map of small cumulative phases and create one subordinate brief per mapped phase under `product/progression/`. While the map is `shaping`, every phase is `planned`. After the owner selects the next target, the map and that phase become `ready_for_development`. Development and deployment flows may later record `in_development`, `delivered`, `ready_for_deploy`, and `in_production` facts; future phases stay concrete and revisable."""
PROGRESSION_SCAFFOLD_NOTE_V071 = """This living map stays inactive until the owner asks to shape Product Progression or accepts the Product Lead's recommendation to begin it.

`PRODUCT-PROTOTYPE.md` remains the authority for what the product is. When Progression begins, the Product Lead will replace this note with the complete ordered map of small cumulative phases, create one subordinate brief per mapped phase under `product/progression/`, and link one proposed next target. While the map is `shaping`, every phase remains `planned`. After the owner selects or adjusts the proposed target, the map and selected phase become `ready_for_development`; an earlier unambiguous instruction tied to that target counts without another checkpoint or blanket map approval. Development and deployment flows may later record `in_development`, `delivered`, `ready_for_deploy`, and `in_production` facts; future phases stay concrete and revisable."""
SUPPORTED_PROGRESSION_SCAFFOLD_NOTES = frozenset(
    {
        PROGRESSION_SCAFFOLD_NOTE_V04_V05,
        PROGRESSION_SCAFFOLD_NOTE_V06,
        PROGRESSION_SCAFFOLD_NOTE_V07,
        PROGRESSION_SCAFFOLD_NOTE_V071,
    }
)
SUPPORTED_BASE_PRODUCT_VERSIONS = {
    "0.5.0-dev",
    "0.6.0-dev",
    "0.7.0-dev",
    "0.7.1-dev",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_product_runtime_path(relative: object) -> bool:
    return isinstance(relative, str) and (
        relative in PRODUCT_RUNTIME_FILES
        or any(relative.startswith(tree + "/") for tree in PRODUCT_RUNTIME_TREES)
    )


def valid_datetime(value: object) -> bool:
    if not isinstance(value, str) or RFC3339.fullmatch(value) is None:
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def parsed_version(value: object) -> tuple[int, int, int] | None:
    if not isinstance(value, str):
        return None
    match = SEMVER.fullmatch(value)
    if match is None:
        return None
    return tuple(int(part) for part in match.groups())


def git_output(root: Path, *args: str) -> tuple[int, str]:
    completed = subprocess.run(
        ["git", "-C", str(root), *args],
        check=False,
        capture_output=True,
        text=True,
    )
    return completed.returncode, completed.stdout.strip() or completed.stderr.strip()


def resolve_root(value: str, errors: list[str]) -> Path | None:
    root = Path(value).expanduser().resolve()
    if not root.is_dir():
        errors.append(f"product root is not an existing directory: {root}")
        return None
    code, output = git_output(root, "rev-parse", "--show-toplevel")
    if code != 0:
        errors.append(f"product root is not a Git worktree: {output}")
        return None
    discovered = Path(output).resolve()
    if discovered != root:
        errors.append(f"product root must equal Git worktree root: {root}")
        return None
    return root


def safe_file(root: Path, value: object, errors: list[str]) -> Path | None:
    if not isinstance(value, str) or not value:
        errors.append(f"invalid relative path: {value!r}")
        return None
    relative = Path(value)
    if relative.is_absolute() or ".." in relative.parts or not relative.parts:
        errors.append(f"invalid relative path: {value!r}")
        return None
    current = root
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            errors.append(f"symlinks are not allowed in managed paths: {value}")
            return None
    try:
        current.resolve(strict=False).relative_to(root.resolve())
    except (OSError, ValueError):
        errors.append(f"path escapes product root: {value}")
        return None
    if not current.is_file():
        errors.append(f"missing regular file: {value}")
        return None
    return current


def scalar(value: str) -> object:
    value = value.strip()
    if value == "null":
        return None
    if value in {"true", "false"}:
        return value == "true"
    if value.startswith('"'):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid quoted scalar: {value}") from exc
        if not isinstance(parsed, str):
            raise ValueError(f"frontmatter scalar must be a string: {value}")
        return parsed
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./-]*", value):
        return value
    raise ValueError(f"frontmatter value must be quoted: {value}")


def parse_frontmatter(
    path: Path,
    relative: str,
    errors: list[str],
) -> tuple[dict[str, object], str] | None:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        errors.append(f"cannot read {relative}: {exc}")
        return None
    lines = text.splitlines()
    if not lines or lines[0] != "---":
        errors.append(f"{relative}: must begin with YAML frontmatter")
        return None
    try:
        end = lines.index("---", 1)
    except ValueError:
        errors.append(f"{relative}: frontmatter is not closed")
        return None
    metadata: dict[str, object] = {}
    for index, line in enumerate(lines[1:end], start=2):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith((" ", "\t")) or ":" not in line:
            errors.append(f"{relative}:{index}: only flat key/value frontmatter is supported")
            continue
        key, raw = line.split(":", 1)
        if not re.fullmatch(r"[a-z][a-z0-9_]*", key) or key in metadata:
            errors.append(f"{relative}:{index}: invalid or duplicate key {key!r}")
            continue
        try:
            metadata[key] = scalar(raw)
        except ValueError as exc:
            errors.append(f"{relative}:{index}: {exc}")
    return metadata, "\n".join(lines[end + 1 :]).strip()


def untouched_scaffold(metadata: dict[str, object], body: str) -> bool:
    product_name = metadata.get("product_name")
    if not isinstance(product_name, str):
        return False
    expected = f"# Product Prototype — {product_name}\n\n{SCAFFOLD_NOTE}"
    return (
        metadata.get("status") == "discovery"
        and metadata.get("owner_decision") == "pending"
        and body == expected
    )


def validate_prototype(path: Path, errors: list[str]) -> dict[str, object] | None:
    parsed = parse_frontmatter(path, PROTOTYPE_PATH, errors)
    if parsed is None:
        return None
    metadata, body = parsed
    missing = sorted(FRONTMATTER_KEYS - set(metadata))
    if missing:
        errors.append(f"{PROTOTYPE_PATH}: missing frontmatter keys: {', '.join(missing)}")
    unexpected = sorted(set(metadata) - FRONTMATTER_KEYS)
    if unexpected:
        errors.append(f"{PROTOTYPE_PATH}: unexpected frontmatter keys: {', '.join(unexpected)}")
    if metadata.get("schema_version") != "product-prototype/1":
        errors.append(f"{PROTOTYPE_PATH}: unsupported schema_version")
    if not isinstance(metadata.get("product_id"), str) or PRODUCT_ID.fullmatch(metadata["product_id"]) is None:
        errors.append(f"{PROTOTYPE_PATH}: invalid product_id")
    if not isinstance(metadata.get("product_name"), str) or not metadata["product_name"].strip():
        errors.append(f"{PROTOTYPE_PATH}: product_name must be non-empty")
    if metadata.get("status") not in STATUSES:
        errors.append(f"{PROTOTYPE_PATH}: invalid status")
    if metadata.get("owner_decision") not in OWNER_DECISIONS:
        errors.append(f"{PROTOTYPE_PATH}: invalid owner_decision")
    state_pair = (metadata.get("status"), metadata.get("owner_decision"))
    if state_pair[0] in STATUSES and state_pair[1] in OWNER_DECISIONS and state_pair not in VALID_STATE_PAIRS:
        errors.append(
            f"{PROTOTYPE_PATH}: inconsistent status/owner_decision pair: "
            f"{state_pair[0]}/{state_pair[1]}"
        )
    updated = metadata.get("updated_at")
    if updated is not None and not valid_datetime(updated):
        errors.append(f"{PROTOTYPE_PATH}: updated_at must be null or RFC3339 with timezone")
    if updated is None and not untouched_scaffold(metadata, body):
        errors.append(f"{PROTOTYPE_PATH}: updated_at may be null only for the untouched bootstrap scaffold")
    if not body or not re.search(r"(?m)^# Product Prototype\b", body):
        errors.append(f"{PROTOTYPE_PATH}: body must contain a Product Prototype title")
    return metadata


def untouched_progression_scaffold(
    metadata: dict[str, object],
    body: str,
) -> bool:
    return metadata.get("status") == "not_started" and progression_scaffold_body(body)


def progression_scaffold_body(body: str) -> bool:
    return body in {
        f"# Product Progression\n\n{note}"
        for note in SUPPORTED_PROGRESSION_SCAFFOLD_NOTES
    }


def validate_progression(
    path: Path,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
    *,
    relative: str = PROGRESSION_PATH,
    allow_untouched_scaffold: bool = True,
    allowed_statuses: frozenset[str] | set[str] = PROGRESSION_STATUSES,
) -> dict[str, object] | None:
    parsed = parse_frontmatter(path, relative, errors)
    if parsed is None:
        return None
    metadata, body = parsed
    missing = sorted(PROGRESSION_FRONTMATTER_KEYS - set(metadata))
    if missing:
        errors.append(f"{relative}: missing frontmatter keys: {', '.join(missing)}")
    unexpected = sorted(set(metadata) - PROGRESSION_FRONTMATTER_KEYS)
    if unexpected:
        errors.append(f"{relative}: unexpected frontmatter keys: {', '.join(unexpected)}")
    if metadata.get("schema_version") not in PROGRESSION_SCHEMA_VERSIONS:
        errors.append(f"{relative}: unsupported schema_version")
    progression_id = metadata.get("product_id")
    if not isinstance(progression_id, str) or PRODUCT_ID.fullmatch(progression_id) is None:
        errors.append(f"{relative}: invalid product_id")
    prototype_id = prototype_metadata.get("product_id") if prototype_metadata else None
    if isinstance(progression_id, str) and isinstance(prototype_id, str) and progression_id != prototype_id:
        errors.append(f"{relative}: product_id differs from {PROTOTYPE_PATH}")
    if metadata.get("status") not in allowed_statuses:
        errors.append(f"{relative}: invalid status")
    updated = metadata.get("updated_at")
    is_untouched = allow_untouched_scaffold and untouched_progression_scaffold(metadata, body)
    scaffold_body = allow_untouched_scaffold and progression_scaffold_body(body)
    if updated is not None and not valid_datetime(updated):
        errors.append(f"{relative}: updated_at must be null or RFC3339 with timezone")
    if updated is None and not is_untouched:
        errors.append(
            f"{relative}: updated_at may be null only for the untouched bootstrap scaffold"
        )
    if metadata.get("status") == "not_started" and (updated is not None or not is_untouched):
        errors.append(
            f"{relative}: status not_started is reserved for the untouched bootstrap scaffold"
        )
    if metadata.get("status") != "not_started" and scaffold_body:
        errors.append(
            f"{relative}: untouched bootstrap scaffold body requires status not_started"
        )
    if not body or not re.search(r"(?m)^# Product Progression\b", body):
        errors.append(f"{relative}: body must contain a Product Progression title")
    return metadata


def validate_progression_phase_briefs(
    root: Path,
    errors: list[str],
    directory_relative: str = PROGRESSION_PHASES_DIR,
) -> None:
    """Validate filesystem safety and the non-authoritative shape of phase briefs."""
    directory = root / directory_relative
    if not directory.exists() and not directory.is_symlink():
        return
    if directory.is_symlink():
        errors.append(f"symlinks are not allowed for progression phase briefs: {directory_relative}")
        return
    if not directory.is_dir():
        errors.append(f"{directory_relative}: must be a directory when present")
        return
    try:
        entries = sorted(directory.iterdir(), key=lambda item: item.name)
    except OSError as exc:
        errors.append(f"cannot read {directory_relative}: {exc}")
        return
    for path in entries:
        relative = f"{directory_relative}/{path.name}"
        if path.is_symlink():
            errors.append(f"symlinks are not allowed in progression phase briefs: {relative}")
            continue
        if path.suffix != ".md":
            continue
        if not path.is_file():
            errors.append(f"progression phase brief must be a regular file: {relative}")
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as exc:
            errors.append(f"cannot read progression phase brief {relative}: {exc}")
            continue
        if not text.strip():
            errors.append(f"progression phase brief must be non-empty: {relative}")
            continue
        if text.splitlines()[0] == "---":
            errors.append(
                f"progression phase brief must not contain YAML frontmatter: {relative}"
            )


def validate_technical_direction(
    path: Path,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
    *,
    relative: str = TECHNICAL_DIRECTION_PATH,
) -> dict[str, object] | None:
    parsed = parse_frontmatter(path, relative, errors)
    if parsed is None:
        return None
    metadata, body = parsed
    missing = sorted(TECHNICAL_DIRECTION_FRONTMATTER_KEYS - set(metadata))
    if missing:
        errors.append(
            f"{relative}: missing frontmatter keys: {', '.join(missing)}"
        )
    unexpected = sorted(set(metadata) - TECHNICAL_DIRECTION_FRONTMATTER_KEYS)
    if unexpected:
        errors.append(
            f"{relative}: unexpected frontmatter keys: {', '.join(unexpected)}"
        )
    if metadata.get("schema_version") != "technical-direction/1":
        errors.append(f"{relative}: unsupported schema_version")
    direction_id = metadata.get("product_id")
    if not isinstance(direction_id, str) or PRODUCT_ID.fullmatch(direction_id) is None:
        errors.append(f"{relative}: invalid product_id")
    prototype_id = prototype_metadata.get("product_id") if prototype_metadata else None
    if isinstance(direction_id, str) and isinstance(prototype_id, str) and direction_id != prototype_id:
        errors.append(f"{relative}: product_id differs from {PROTOTYPE_PATH}")
    if metadata.get("execution_policy") != "advisory_non_blocking":
        errors.append(
            f"{relative}: execution_policy must be advisory_non_blocking"
        )
    if not valid_datetime(metadata.get("updated_at")):
        errors.append(f"{relative}: updated_at must be RFC3339 with timezone")
    if not body or not re.search(r"(?m)^# Technical Direction\b", body):
        errors.append(f"{relative}: body must contain a Technical Direction title")
    return metadata


def validate_product_change(
    path: Path,
    relative: str,
    evolution_id: str,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
) -> dict[str, object] | None:
    """Validate only the stable identity envelope of an evolution delta."""
    parsed = parse_frontmatter(path, relative, errors)
    if parsed is None:
        return None
    metadata, body = parsed
    missing = sorted(PRODUCT_CHANGE_FRONTMATTER_KEYS - set(metadata))
    if missing:
        errors.append(f"{relative}: missing frontmatter keys: {', '.join(missing)}")
    unexpected = sorted(set(metadata) - PRODUCT_CHANGE_FRONTMATTER_KEYS)
    if unexpected:
        errors.append(f"{relative}: unexpected frontmatter keys: {', '.join(unexpected)}")
    if metadata.get("schema_version") != "product-change/1":
        errors.append(f"{relative}: unsupported schema_version")
    change_product_id = metadata.get("product_id")
    if not isinstance(change_product_id, str) or PRODUCT_ID.fullmatch(change_product_id) is None:
        errors.append(f"{relative}: invalid product_id")
    prototype_id = prototype_metadata.get("product_id") if prototype_metadata else None
    if (
        isinstance(change_product_id, str)
        and isinstance(prototype_id, str)
        and change_product_id != prototype_id
    ):
        errors.append(f"{relative}: product_id differs from {PROTOTYPE_PATH}")
    if metadata.get("evolution_id") != evolution_id:
        errors.append(f"{relative}: evolution_id must match its directory name {evolution_id!r}")
    if not valid_datetime(metadata.get("updated_at")):
        errors.append(f"{relative}: updated_at must be RFC3339 with timezone")
    if not body or not re.search(r"(?m)^# Product Change(?: Prototype)?\b", body):
        errors.append(f"{relative}: body must contain a Product Change title")
    return metadata


def validate_evolutions(
    root: Path,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
) -> None:
    """Validate independent evolution packages without interpreting their content."""
    directory = root / EVOLUTIONS_DIR
    if not directory.exists() and not directory.is_symlink():
        return
    if directory.is_symlink():
        errors.append(f"symlinks are not allowed for product evolutions: {EVOLUTIONS_DIR}")
        return
    if not directory.is_dir():
        errors.append(f"{EVOLUTIONS_DIR}: must be a directory when present")
        return
    try:
        entries = sorted(directory.iterdir(), key=lambda item: item.name)
    except OSError as exc:
        errors.append(f"cannot read {EVOLUTIONS_DIR}: {exc}")
        return
    for package in entries:
        package_relative = f"{EVOLUTIONS_DIR}/{package.name}"
        if package.is_symlink():
            errors.append(f"symlinks are not allowed for product evolution packages: {package_relative}")
            continue
        if not package.is_dir():
            continue
        # Product 0.6 did not reserve product/evolutions/. A repository may
        # therefore already contain arbitrary user-owned directories here.
        # Claim a directory as a Shipflow evolution package only when it has the
        # defining Product Change. Product 0.6 could already contain arbitrary
        # directories and even files with later-reserved names under this path.
        # Current authoring always creates Product Change first, so this keeps
        # the namespace additive without weakening recognized packages.
        recognized_entries = [
            package / name for name in EVOLUTION_RECOGNIZED_ENTRY_NAMES
        ]
        if not any(path.exists() or path.is_symlink() for path in recognized_entries):
            continue
        if PRODUCT_ID.fullmatch(package.name) is None:
            errors.append(f"invalid evolution_id directory name: {package_relative}")
            continue

        change_relative = f"{package_relative}/{PRODUCT_CHANGE_FILENAME}"
        change = safe_file(root, change_relative, errors)
        if change is not None:
            validate_product_change(
                change,
                change_relative,
                package.name,
                prototype_metadata,
                errors,
            )

        direction_relative = (
            f"{package_relative}/{EVOLUTION_TECHNICAL_DIRECTION_FILENAME}"
        )
        direction_target = root / direction_relative
        if direction_target.exists() or direction_target.is_symlink():
            direction = safe_file(root, direction_relative, errors)
            if direction is not None:
                validate_technical_direction(
                    direction,
                    prototype_metadata,
                    errors,
                    relative=direction_relative,
                )

        progression_relative = f"{package_relative}/{EVOLUTION_PROGRESSION_FILENAME}"
        progression_target = root / progression_relative
        if progression_target.exists() or progression_target.is_symlink():
            progression = safe_file(root, progression_relative, errors)
            if progression is not None:
                validate_progression(
                    progression,
                    prototype_metadata,
                    errors,
                    relative=progression_relative,
                    allow_untouched_scaffold=False,
                    allowed_statuses=PROGRESSION_LIFECYCLE_STATUSES,
                )
        validate_progression_phase_briefs(
            root,
            errors,
            f"{package_relative}/{EVOLUTION_PHASES_DIRNAME}",
        )


def load_lock(path: Path, errors: list[str]) -> dict[str, object] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        errors.append(f"invalid runtime lock {LOCK_PATH}: {exc}")
        return None
    if not isinstance(value, dict):
        errors.append(f"{LOCK_PATH}: lock must be an object")
        return None
    return value


def validate_product_identity(
    source: str,
    identity: object,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
) -> None:
    if not isinstance(identity, dict):
        errors.append(f"{source}: product_identity must be an object")
        return
    if set(identity) != {"product_id", "initial_product_name"}:
        errors.append(
            f"{source}: product_identity must contain exactly product_id and initial_product_name"
        )
        return
    product_id = identity.get("product_id")
    initial_name = identity.get("initial_product_name")
    if not isinstance(product_id, str) or PRODUCT_ID.fullmatch(product_id) is None:
        errors.append(f"{source}: product_identity.product_id is invalid")
    if not isinstance(initial_name, str) or not initial_name.strip():
        errors.append(f"{source}: product_identity.initial_product_name must be non-empty")
    if (
        prototype_metadata is not None
        and isinstance(product_id, str)
        and prototype_metadata.get("product_id") != product_id
    ):
        errors.append(
            f"{PROTOTYPE_PATH}: product_id differs from installed identity in {source}"
        )


def validate_runtime_lock(
    root: Path,
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
) -> None:
    lock_path = safe_file(root, LOCK_PATH, errors)
    if lock_path is None:
        return
    lock = load_lock(lock_path, errors)
    if lock is None:
        return
    if lock.get("schema_version") != "1.0" or lock.get("flow") != "product-decision-and-shaping":
        errors.append(f"{LOCK_PATH}: unsupported lock identity")
    if lock.get("canonical_artifact") != PROTOTYPE_PATH:
        errors.append(f"{LOCK_PATH}: canonical_artifact must be {PROTOTYPE_PATH}")
    framework_version = lock.get("framework_version")
    version = parsed_version(framework_version)
    if version is None:
        errors.append(f"{LOCK_PATH}: framework_version must be a semantic version")
    canonical_artifacts = lock.get("canonical_artifacts")
    current_artifact_map_is_required = version is not None and version >= (0, 4, 0)
    if current_artifact_map_is_required and canonical_artifacts is None:
        errors.append(
            f"{LOCK_PATH}: canonical_artifacts is required for Product 0.4 and later"
        )
    if canonical_artifacts is not None:
        expected_artifacts = (
            CANONICAL_ARTIFACTS_V05
            if version is not None and version >= (0, 5, 0)
            else CANONICAL_ARTIFACTS_V04
        )
        if canonical_artifacts != expected_artifacts:
            errors.append(
                f"{LOCK_PATH}: canonical_artifacts do not match Product {framework_version}"
            )
        elif version is not None and version >= (0, 4, 0):
            safe_file(root, PROGRESSION_PATH, errors)
    validate_product_identity(
        LOCK_PATH,
        lock.get("product_identity"),
        prototype_metadata,
        errors,
    )
    if not isinstance(lock.get("source_dirty"), bool):
        errors.append(f"{LOCK_PATH}: source_dirty must be boolean")
    if not isinstance(lock.get("source_repository"), str):
        errors.append(f"{LOCK_PATH}: source_repository must be a string")
    if not isinstance(lock.get("source_commit"), str) or COMMIT.fullmatch(lock["source_commit"]) is None:
        errors.append(f"{LOCK_PATH}: source_commit must be a full Git SHA")
    if not valid_datetime(lock.get("installed_at")):
        errors.append(f"{LOCK_PATH}: installed_at must be RFC3339 with timezone")
    runtime_files = lock.get("runtime_files")
    if not isinstance(runtime_files, dict) or not runtime_files:
        errors.append(f"{LOCK_PATH}: runtime_files must be a non-empty object")
        return
    if not all(isinstance(key, str) for key in runtime_files):
        errors.append(f"{LOCK_PATH}: runtime file paths must be strings")
        return
    missing_runtime = sorted(set(REQUIRED_RUNTIME_PATHS) - set(runtime_files))
    if missing_runtime:
        errors.append(f"{LOCK_PATH}: missing required runtime paths: {', '.join(missing_runtime)}")
    for relative, expected in runtime_files.items():
        if not is_product_runtime_path(relative):
            errors.append(f"{LOCK_PATH}: non-Product runtime path is not allowed: {relative}")
            continue
        target = safe_file(root, relative, errors)
        if not isinstance(expected, str) or SHA256.fullmatch(expected) is None:
            errors.append(f"{LOCK_PATH}: invalid hash for {relative}")
            continue
        if target is not None:
            observed = "sha256:" + sha256(target)
            if observed != expected:
                errors.append(f"runtime hash mismatch: {relative}")


def load_base_files(path: Path, errors: list[str]) -> dict[str, object] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        errors.append(f"invalid runtime manifest {BASE_FILES_PATH}: {exc}")
        return None
    if not isinstance(value, dict):
        errors.append(f"{BASE_FILES_PATH}: manifest must be an object")
        return None
    return value


def base_files_claims_product(manifest: dict[str, object]) -> bool:
    """Return whether a shared manifest claims authority over Product runtime."""
    versions = manifest.get("versions")
    if isinstance(versions, dict) and "product" in versions:
        return True
    if "product_identity" in manifest:
        return True
    managed = manifest.get("managed")
    if not isinstance(managed, dict):
        return False
    product_paths = set(REQUIRED_RUNTIME_PATHS) | {
        "product/AGENTS.md",
        "product/README.md",
        PROTOTYPE_PATH,
        PROGRESSION_PATH,
    }
    return any(
        isinstance(relative, str)
        and (
            relative in product_paths
            or (isinstance(entry, dict) and entry.get("component") == "product")
        )
        for relative, entry in managed.items()
    )


def validate_base_files_runtime(
    root: Path,
    manifest: dict[str, object],
    prototype_metadata: dict[str, object] | None,
    errors: list[str],
) -> None:
    versions = manifest.get("versions")
    if (
        not isinstance(versions, dict)
        or versions.get("product") not in SUPPORTED_BASE_PRODUCT_VERSIONS
    ):
        supported = ", ".join(sorted(SUPPORTED_BASE_PRODUCT_VERSIONS))
        errors.append(f"{BASE_FILES_PATH}: versions.product must be one of: {supported}")
    validate_product_identity(
        BASE_FILES_PATH,
        manifest.get("product_identity"),
        prototype_metadata,
        errors,
    )
    managed = manifest.get("managed")
    if not isinstance(managed, dict):
        errors.append(f"{BASE_FILES_PATH}: managed must be an object")
        return
    missing = sorted(set(REQUIRED_RUNTIME_PATHS) - set(managed))
    if missing:
        errors.append(f"{BASE_FILES_PATH}: missing required runtime paths: {', '.join(missing)}")
    product_runtime_paths: set[str] = set()
    for relative, entry in managed.items():
        if not isinstance(relative, str) or not isinstance(entry, dict):
            continue
        if entry.get("component") != "product":
            continue
        strategy = entry.get("strategy")
        if strategy == "managed_file":
            if entry.get("group") != "product-runtime":
                errors.append(
                    f"{BASE_FILES_PATH}: {relative} must belong to product-runtime"
                )
            if not is_product_runtime_path(relative):
                errors.append(
                    f"{BASE_FILES_PATH}: non-Product runtime path is not allowed: {relative}"
                )
            else:
                product_runtime_paths.add(relative)
        elif strategy == "create_only":
            if entry.get("group") != "product-starter":
                errors.append(
                    f"{BASE_FILES_PATH}: {relative} must belong to product-starter"
                )
            if relative not in PRODUCT_CREATE_ONLY_PATHS:
                errors.append(
                    f"{BASE_FILES_PATH}: unknown Product create_only path: {relative}"
                )
        else:
            errors.append(
                f"{BASE_FILES_PATH}: unsupported Product strategy for {relative}"
            )
    progression_entry = managed.get(PROGRESSION_PATH)
    if progression_entry is not None:
        if not isinstance(progression_entry, dict):
            errors.append(f"{BASE_FILES_PATH}: invalid managed entry for {PROGRESSION_PATH}")
        else:
            if progression_entry.get("component") != "product":
                errors.append(f"{BASE_FILES_PATH}: {PROGRESSION_PATH} must be owned by product")
            if progression_entry.get("group") != "product-starter":
                errors.append(f"{BASE_FILES_PATH}: {PROGRESSION_PATH} must belong to product-starter")
            if progression_entry.get("strategy") != "create_only":
                errors.append(f"{BASE_FILES_PATH}: {PROGRESSION_PATH} must use create_only")
            safe_file(root, PROGRESSION_PATH, errors)
    paths_to_validate = set(REQUIRED_RUNTIME_PATHS) | product_runtime_paths
    for relative in sorted(paths_to_validate):
        entry = managed.get(relative)
        if not isinstance(entry, dict):
            errors.append(f"{BASE_FILES_PATH}: invalid managed entry for {relative}")
            continue
        if entry.get("component") != "product":
            errors.append(f"{BASE_FILES_PATH}: {relative} must be owned by product")
        if entry.get("strategy") != "managed_file":
            errors.append(f"{BASE_FILES_PATH}: {relative} must use managed_file integrity")
        expected = entry.get("installed_sha256")
        if not isinstance(expected, str) or re.fullmatch(r"[0-9a-f]{64}", expected) is None:
            errors.append(f"{BASE_FILES_PATH}: invalid installed_sha256 for {relative}")
            continue
        target = safe_file(root, relative, errors)
        if target is not None and sha256(target) != expected:
            errors.append(f"runtime hash mismatch: {relative}")


def validate(root: Path) -> list[str]:
    errors: list[str] = []
    prototype: Path | None = None
    prototype_metadata: dict[str, object] | None = None
    for relative in REQUIRED_PRODUCT_PATHS:
        path = safe_file(root, relative, errors)
        if relative == PROTOTYPE_PATH:
            prototype = path
    if prototype is not None:
        prototype_metadata = validate_prototype(prototype, errors)
    technical_target = root / TECHNICAL_DIRECTION_PATH
    if technical_target.exists() or technical_target.is_symlink():
        technical_direction = safe_file(root, TECHNICAL_DIRECTION_PATH, errors)
        if technical_direction is not None:
            validate_technical_direction(technical_direction, prototype_metadata, errors)
    progression_target = root / PROGRESSION_PATH
    if progression_target.exists() or progression_target.is_symlink():
        progression = safe_file(root, PROGRESSION_PATH, errors)
        if progression is not None:
            validate_progression(progression, prototype_metadata, errors)
    validate_progression_phase_briefs(root, errors)
    validate_evolutions(root, prototype_metadata, errors)
    lock_present = (root / LOCK_PATH).exists() or (root / LOCK_PATH).is_symlink()
    base_files_present = (root / BASE_FILES_PATH).exists() or (root / BASE_FILES_PATH).is_symlink()
    runtime_present = any((root / relative).exists() or (root / relative).is_symlink() for relative in REQUIRED_RUNTIME_PATHS)
    product_receipt_present = False
    if base_files_present:
        manifest_path = safe_file(root, BASE_FILES_PATH, errors)
        manifest = load_base_files(manifest_path, errors) if manifest_path is not None else None
        if manifest is not None:
            if (
                manifest.get("schema_version") != "1.0"
                or manifest.get("kind") != "shipflow.base-files"
            ):
                errors.append(f"{BASE_FILES_PATH}: unsupported manifest identity")
            elif not isinstance(manifest.get("versions"), dict) or not isinstance(
                manifest.get("managed"), dict
            ):
                errors.append(f"{BASE_FILES_PATH}: invalid shared manifest structure")
            elif base_files_claims_product(manifest):
                product_receipt_present = True
                validate_base_files_runtime(root, manifest, prototype_metadata, errors)
            elif lock_present:
                product_receipt_present = True
                validate_runtime_lock(root, prototype_metadata, errors)
    elif lock_present:
        product_receipt_present = True
        validate_runtime_lock(root, prototype_metadata, errors)
    if runtime_present and not product_receipt_present:
        errors.append(
            f"installed Product Discovery runtime requires {LOCK_PATH} or {BASE_FILES_PATH}"
        )
    return errors


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Validate Product Discovery, Prototype, Technical Direction & Progression repository integrity."
    )
    parser.add_argument("--product-root", required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    errors: list[str] = []
    root = resolve_root(args.product_root, errors)
    if root is not None:
        errors.extend(validate(root))
    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        print(f"FAILED: {len(errors)} error(s)", file=sys.stderr)
        return 1
    print("OK: product repository contract is valid")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
