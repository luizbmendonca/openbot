#!/usr/bin/env python3
"""Install the Product Discovery, Prototype, Technical Direction & Progression runtime safely."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit


SKILL_ROOT = Path(__file__).resolve().parents[1]
FRAMEWORK_ROOT = SKILL_ROOT.parents[2]
TEMPLATE_ROOT = SKILL_ROOT / "assets" / "product-repository-template"
SKILL_NAMES = (
    "product-decision-shaping",
    "product-evidence-research",
    "product-technical-feasibility",
    "product-prototype-assurance",
)
AGENT_FILES = (
    "evidence-scout.toml",
    "distinguished-product-engineer.toml",
    "product-prototype-reviewer.toml",
)
SHARED_RUNTIME_FILES = {
    Path("runtime/product-repository-capabilities.json"): Path(
        ".shipflow/product-discovery-capabilities.json"
    )
}
LOCK_PATH = Path(".shipflow/product-decision-shaping.lock.json")
PRODUCT_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
PRODUCT_NAME_MAX_LENGTH = 120


class BootstrapError(RuntimeError):
    """A controlled, user-actionable bootstrap failure."""


def git_environment() -> dict[str, str]:
    environment = os.environ.copy()
    environment["GIT_TERMINAL_PROMPT"] = "0"
    environment["GCM_INTERACTIVE"] = "Never"
    blocked = {
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_COMMON_DIR",
        "GIT_NAMESPACE",
        "GIT_SSH_COMMAND",
        "GIT_CURL_VERBOSE",
        "GIT_TEMPLATE_DIR",
        "GIT_EXEC_PATH",
        "GIT_ASKPASS",
        "SSH_ASKPASS",
        "SSH_ASKPASS_REQUIRE",
        "GIT_CONFIG_GLOBAL",
        "GIT_CONFIG_SYSTEM",
        "GIT_CONFIG_PARAMETERS",
        "GIT_PROXY_COMMAND",
        "GIT_SSH",
        "GIT_ATTR_SOURCE",
    }
    for key in list(environment):
        if key in blocked or key.startswith(("GIT_TRACE", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_")):
            environment.pop(key, None)
    environment.pop("GIT_CONFIG_COUNT", None)
    return environment


def run_git(root: Path, *args: str, binary: bool = False) -> str | bytes:
    completed = subprocess.run(
        [
            "git",
            "-C",
            str(root),
            "-c",
            f"core.attributesFile={os.devnull}",
            "-c",
            "core.fsmonitor=false",
            "-c",
            f"core.hooksPath={os.devnull}",
            *args,
        ],
        env=git_environment(),
        check=False,
        capture_output=True,
        text=not binary,
    )
    if completed.returncode != 0:
        if binary:
            detail = (completed.stderr or completed.stdout).decode("utf-8", errors="replace").strip()
        else:
            detail = (completed.stderr or completed.stdout).strip()
        raise BootstrapError(f"git {' '.join(args)} failed for {root}: {detail}")
    return completed.stdout if binary else completed.stdout.strip()


def git_root() -> Path:
    return Path(str(run_git(FRAMEWORK_ROOT, "rev-parse", "--show-toplevel"))).resolve()


def repository_relative(path: Path) -> str:
    try:
        return path.resolve(strict=False).relative_to(git_root()).as_posix()
    except ValueError as exc:
        raise BootstrapError(f"source path is outside the Shipflow repository: {path}") from exc


def head_blob(path: Path) -> bytes:
    root = git_root()
    relative = repository_relative(path)
    entry = run_git(root, "ls-tree", "-z", "HEAD", "--", relative, binary=True)
    records = [record for record in entry.split(b"\0") if record]
    if len(records) != 1:
        raise BootstrapError(f"source path is not one committed HEAD blob: {relative}")
    try:
        metadata, recorded = records[0].split(b"\t", 1)
        mode, kind, _oid = metadata.split(b" ", 2)
    except ValueError as exc:
        raise BootstrapError(f"invalid Git tree entry: {relative}") from exc
    if recorded.decode("utf-8") != relative or kind != b"blob" or mode not in {b"100644", b"100755"}:
        raise BootstrapError(f"source must be a regular committed file: {relative}")
    return run_git(root, "show", f"HEAD:{relative}", binary=True)


def tracked_files_under(path: Path) -> list[Path]:
    root = git_root()
    relative = repository_relative(path)
    payload = run_git(
        root,
        "ls-tree",
        "-r",
        "-z",
        "--name-only",
        "HEAD",
        "--",
        relative,
        binary=True,
    )
    files = [root / raw.decode("utf-8") for raw in payload.split(b"\0") if raw]
    if not files:
        raise BootstrapError(f"no committed source files found under: {relative}")
    for source in files:
        head_blob(source)
    return sorted(files)


def worktree_files_under(path: Path) -> list[Path]:
    if not path.is_dir() or path.is_symlink():
        raise BootstrapError(f"missing or unsafe source directory: {path}")
    files: list[Path] = []
    for source in sorted(path.rglob("*")):
        if any(part in {"__pycache__", ".pytest_cache"} for part in source.parts):
            continue
        if source.is_symlink():
            raise BootstrapError(f"source runtime may not contain symlinks: {source}")
        if source.is_file() and source.suffix not in {".pyc", ".pyo"}:
            files.append(source)
    if not files:
        raise BootstrapError(f"no source files found under: {path}")
    return files


def source_files_under(path: Path, allow_dirty: bool) -> list[Path]:
    return worktree_files_under(path) if allow_dirty else tracked_files_under(path)


def source_bytes(path: Path, allow_dirty: bool) -> bytes:
    if allow_dirty:
        if path.is_symlink() or not path.is_file():
            raise BootstrapError(f"source must be a regular file: {path}")
        return path.read_bytes()
    return head_blob(path)


def validate_product_name(value: str) -> str:
    if not value or value != value.strip():
        raise BootstrapError("--product-name must be non-empty without surrounding whitespace")
    if len(value) > PRODUCT_NAME_MAX_LENGTH:
        raise BootstrapError(f"--product-name must be at most {PRODUCT_NAME_MAX_LENGTH} characters")
    if any(ord(char) < 32 or ord(char) == 127 or char in "\u2028\u2029" for char in value):
        raise BootstrapError("--product-name cannot contain line breaks or control characters")
    return value


def sanitize_repository_url(value: str | None) -> str | None:
    if not value:
        return value
    try:
        parsed = urlsplit(value)
        if parsed.scheme and parsed.netloc:
            hostname = parsed.hostname or ""
            if parsed.port:
                hostname = f"{hostname}:{parsed.port}"
            return urlunsplit((parsed.scheme, hostname, parsed.path, "", ""))
    except ValueError:
        return None
    match = re.fullmatch(r"[^/@:]+@([^:]+):(.+)", value)
    return f"ssh://{match.group(1)}/{match.group(2)}" if match else value


def require_product_root(value: str) -> Path:
    root = Path(value).expanduser().resolve()
    if not root.is_dir():
        raise BootstrapError(f"product root is not an existing directory: {root}")
    discovered = Path(str(run_git(root, "rev-parse", "--show-toplevel"))).resolve()
    if discovered != root:
        raise BootstrapError(f"--product-root must be the Git worktree root: {root}")
    framework_worktree = git_root()
    framework_common = Path(str(run_git(FRAMEWORK_ROOT, "rev-parse", "--git-common-dir")))
    product_common = Path(str(run_git(root, "rev-parse", "--git-common-dir")))
    if not framework_common.is_absolute():
        framework_common = (framework_worktree / framework_common).resolve()
    if not product_common.is_absolute():
        product_common = (root / product_common).resolve()
    if root == framework_worktree or product_common == framework_common:
        raise BootstrapError("refusing to install into the Shipflow source or one of its linked worktrees")
    return root


def render_template(source: Path, variables: dict[str, str], allow_dirty: bool) -> bytes:
    data = source_bytes(source, allow_dirty)
    if source.suffix not in {".md", ".json", ".yaml", ".yml"}:
        return data
    text = data.decode("utf-8")
    placeholders = set(re.findall(r"\{\{([A-Z][A-Z0-9_]*)\}\}", text))
    unknown = sorted(placeholders - set(variables))
    if unknown:
        raise BootstrapError(f"unknown template variables in {source}: {unknown}")
    for key, value in variables.items():
        replacement = value if source.suffix == ".md" else json.dumps(value, ensure_ascii=False)[1:-1]
        text = text.replace("{{" + key + "}}", replacement)
    residual = re.findall(r"\{\{[A-Z][A-Z0-9_]*\}\}", text)
    if residual:
        raise BootstrapError(f"unresolved template variables in {source}: {sorted(set(residual))}")
    return text.encode("utf-8")


def collect_template_files(variables: dict[str, str], allow_dirty: bool) -> dict[Path, bytes]:
    files: dict[Path, bytes] = {}
    for source in source_files_under(TEMPLATE_ROOT, allow_dirty):
        files[source.relative_to(TEMPLATE_ROOT)] = render_template(source, variables, allow_dirty)
    return files


def collect_runtime_files(allow_dirty: bool) -> dict[Path, bytes]:
    files: dict[Path, bytes] = {}
    for name in SKILL_NAMES:
        root = FRAMEWORK_ROOT / ".agents" / "skills" / name
        for source in source_files_under(root, allow_dirty):
            target = Path(".agents") / "skills" / name / source.relative_to(root)
            files[target] = source_bytes(source, allow_dirty)
    for filename in AGENT_FILES:
        source = FRAMEWORK_ROOT / ".codex" / "agents" / filename
        files[Path(".codex") / "agents" / filename] = source_bytes(source, allow_dirty)
    for source_relative, target in SHARED_RUNTIME_FILES.items():
        files[target] = source_bytes(FRAMEWORK_ROOT / source_relative, allow_dirty)
    return files


def source_metadata(allow_dirty: bool) -> dict[str, object]:
    root = git_root()
    commit = str(run_git(root, "rev-parse", "HEAD"))
    dirty = bool(str(run_git(root, "status", "--porcelain=v1", "--untracked-files=all")))
    if dirty and not allow_dirty:
        raise BootstrapError("Shipflow source is dirty; commit it before vendoring")
    if not allow_dirty:
        try:
            upstream = str(run_git(root, "rev-parse", "@{upstream}"))
        except BootstrapError as exc:
            raise BootstrapError("clean Shipflow source requires a configured upstream") from exc
        if upstream != commit:
            raise BootstrapError("Shipflow HEAD is not published at its configured upstream")
    try:
        raw_repository = str(run_git(root, "remote", "get-url", "origin"))
    except BootstrapError:
        raw_repository = ""
    version = source_bytes(FRAMEWORK_ROOT / "VERSION", allow_dirty).decode("utf-8").strip()
    return {
        "source_repository": sanitize_repository_url(raw_repository),
        "source_commit": commit,
        "framework_version": version,
        "source_dirty": dirty,
    }


def safe_target(root: Path, relative: Path) -> Path:
    if relative.is_absolute() or not relative.parts or ".." in relative.parts:
        raise BootstrapError(f"invalid target path: {relative}")
    target = root / relative
    try:
        target.resolve(strict=False).relative_to(root.resolve())
    except (OSError, ValueError) as exc:
        raise BootstrapError(f"target escapes product repository: {relative}") from exc
    current = root
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            raise BootstrapError(f"refusing to write through symlink: {relative}")
    return target


def ensure_no_conflicts(root: Path, files: dict[Path, bytes]) -> None:
    conflicts: list[str] = []
    for relative, content in files.items():
        target = safe_target(root, relative)
        if target.exists() and (not target.is_file() or target.read_bytes() != content):
            conflicts.append(relative.as_posix())
    if conflicts:
        raise BootstrapError("refusing to overwrite conflicting paths: " + ", ".join(sorted(conflicts)))


def write_files(root: Path, files: dict[Path, bytes]) -> list[str]:
    written: list[str] = []
    for relative, content in sorted(files.items(), key=lambda item: item[0].as_posix()):
        target = safe_target(root, relative)
        if target.is_file() and target.read_bytes() == content:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        written.append(relative.as_posix())
    return written


def lock_bytes(
    root: Path,
    metadata: dict[str, object],
    runtime_files: dict[Path, bytes],
    product_id: str,
    product_name: str,
) -> bytes:
    stable = {
        "schema_version": "1.0",
        "flow": "product-decision-and-shaping",
        **metadata,
        "canonical_artifact": "product/PRODUCT-PROTOTYPE.md",
        "canonical_artifacts": {
            "product_vision": "product/PRODUCT-PROTOTYPE.md",
            "technical_direction": "technical/TECHNICAL-DIRECTION.md",
            "product_progression": "product/PRODUCT-PROGRESSION.md",
        },
        "product_identity": {
            "product_id": product_id,
            "initial_product_name": product_name,
        },
        "runtime_files": {
            path.as_posix(): "sha256:" + hashlib.sha256(content).hexdigest()
            for path, content in sorted(runtime_files.items(), key=lambda item: item[0].as_posix())
        },
    }
    installed_at: str | None = None
    target = safe_target(root, LOCK_PATH)
    if target.is_file() and not target.is_symlink():
        try:
            existing = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError):
            existing = None
        if isinstance(existing, dict):
            candidate = dict(existing)
            timestamp = candidate.pop("installed_at", None)
            if candidate == stable and isinstance(timestamp, str):
                installed_at = timestamp
    if installed_at is None:
        installed_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    return (json.dumps({**stable, "installed_at": installed_at}, ensure_ascii=False, indent=2) + "\n").encode()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Install the Product Discovery, Prototype, Technical Direction & Progression contract in an explicit product Git repository."
    )
    parser.add_argument("--product-root", required=True)
    parser.add_argument("--product-id", required=True)
    parser.add_argument("--product-name", required=True)
    parser.add_argument("--runtime-mode", choices=("vendor", "none"), default="vendor")
    parser.add_argument(
        "--allow-dirty-source",
        action="store_true",
        help="Use worktree bytes only in an isolated test; the dirty state is recorded.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        if not PRODUCT_ID.fullmatch(args.product_id):
            raise BootstrapError(
                "--product-id must use 2-63 lowercase letters, digits, or hyphens and start alphanumeric"
            )
        product_name = validate_product_name(args.product_name)
        root = require_product_root(args.product_root)
        files = collect_template_files(
            {
                "PRODUCT_ID": args.product_id,
                "PRODUCT_NAME": product_name,
                "PRODUCT_NAME_JSON": json.dumps(product_name, ensure_ascii=False),
            },
            args.allow_dirty_source,
        )
        if args.runtime_mode == "vendor":
            metadata = source_metadata(args.allow_dirty_source)
            runtime_files = collect_runtime_files(args.allow_dirty_source)
            files.update(runtime_files)
            files[LOCK_PATH] = lock_bytes(
                root,
                metadata,
                runtime_files,
                args.product_id,
                product_name,
            )
        ensure_no_conflicts(root, files)
        written = write_files(root, files)
        print(f"OK: initialized Product Discovery, Prototype, Technical Direction & Progression in {root}")
        print(f"product_id: {args.product_id}")
        print(f"runtime_mode: {args.runtime_mode}")
        print(f"files_written: {len(written)}")
        for path in written:
            print(path)
        return 0
    except (BootstrapError, OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
