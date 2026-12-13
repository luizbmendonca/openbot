#!/usr/bin/env python3
"""Deploy one immutable GHCR image to an existing Northflank service."""

from __future__ import annotations

import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable
from urllib.parse import urlsplit


API_BASE_URL = "https://api.northflank.com"
IMAGE = re.compile(
    r"^ghcr\.io/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)+"
    r"@sha256:[0-9a-f]{64}$"
)
RESOURCE_IDENTIFIER = re.compile(r"^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$")
REGISTRY_CREDENTIAL_IDENTIFIER = re.compile(r"^[A-Za-z0-9-]+$")
DEPLOYMENT_STATES = {"PENDING", "IN_PROGRESS", "COMPLETED", "FAILED"}
READINESS_PATH = re.compile(
    r"/(?!/)(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})*"
)
DNS_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


class NorthflankError(RuntimeError):
    """A validation, provider-contract or readiness failure."""


@dataclass(frozen=True)
class HttpResponse:
    status: int
    body: bytes


Transport = Callable[[str, str, dict[str, str], bytes | None, float], HttpResponse]


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Return redirect responses to the caller instead of following them."""

    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        return None


def urllib_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: bytes | None,
    timeout: float,
) -> HttpResponse:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    opener = urllib.request.build_opener(NoRedirectHandler())
    try:
        with opener.open(request, timeout=timeout) as response:
            return HttpResponse(status=response.status, body=response.read())
    except urllib.error.HTTPError as exc:
        return HttpResponse(status=exc.code, body=exc.read())


def validate_identifier(value: str, *, label: str) -> str:
    if not 3 <= len(value) <= 100 or RESOURCE_IDENTIFIER.fullmatch(value) is None:
        raise NorthflankError(
            f"{label} must be 3-100 alphanumeric characters or hyphen-separated segments"
        )
    return value


def validate_registry_credential_id(value: str) -> str:
    if not 1 <= len(value) <= 100 or REGISTRY_CREDENTIAL_IDENTIFIER.fullmatch(value) is None:
        raise NorthflankError("registry credential id must contain only alphanumeric characters or hyphens")
    return value


def validate_image(value: str) -> str:
    if IMAGE.fullmatch(value) is None:
        raise NorthflankError(
            "image must be a lowercase ghcr.io repository pinned by @sha256 and 64 lowercase hex characters"
        )
    return value


def valid_percent_encoding(value: str) -> bool:
    index = 0
    while index < len(value):
        if value[index] != "%":
            index += 1
            continue
        if index + 2 >= len(value) or re.fullmatch(r"[0-9A-Fa-f]{2}", value[index + 1 : index + 3]) is None:
            return False
        index += 3
    return True


def validate_readiness_path(value: str) -> str:
    if not isinstance(value, str) or READINESS_PATH.fullmatch(value) is None:
        raise NorthflankError("readiness path must be one absolute ASCII RFC3986 path")
    return value


def valid_dns_hostname(value: str) -> bool:
    if not value or len(value) > 253 or value.endswith("."):
        return False
    labels = value.split(".")
    return all(DNS_LABEL.fullmatch(label) is not None for label in labels)


def validate_readiness_url(value: str) -> tuple[str, str]:
    if (
        not isinstance(value, str)
        or not value
        or not value.isascii()
        or "\\" in value
        or "?" in value
        or "#" in value
        or any(character.isspace() or ord(character) < 32 or ord(character) == 127 for character in value)
        or not valid_percent_encoding(value)
    ):
        raise NorthflankError("readiness URL must be valid ASCII HTTPS without credentials, query, or fragment")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        port = parsed.port
    except (UnicodeError, ValueError) as exc:
        raise NorthflankError(
            "readiness URL must be valid ASCII HTTPS without credentials, query, or fragment"
        ) from exc
    if (
        parsed.scheme != "https"
        or not hostname
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or any(character in parsed.netloc for character in "%_[]")
        or not valid_dns_hostname(hostname)
        or parsed.netloc.endswith(":")
        or (port is not None and not 1 <= port <= 65535)
    ):
        raise NorthflankError("readiness URL must be valid ASCII HTTPS without credentials, query, or fragment")
    return value, parsed.path


def parse_json(response: HttpResponse, *, operation: str) -> dict[str, object]:
    if not 200 <= response.status < 300:
        raise NorthflankError(f"Northflank {operation} returned HTTP {response.status}")
    try:
        value = json.loads(response.body.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise NorthflankError(f"Northflank {operation} returned malformed JSON") from exc
    if not isinstance(value, dict):
        raise NorthflankError(f"Northflank {operation} returned an invalid object")
    return value


def deploy_image(
    project_id: str,
    service_id: str,
    image_path: str,
    readiness_path: str,
    readiness_url: str,
    token: str,
    *,
    registry_credential_id: str,
    transport: Transport = urllib_transport,
    base_url: str = API_BASE_URL,
    timeout_seconds: float = 300.0,
    request_timeout_seconds: float = 15.0,
    poll_interval_seconds: float = 2.0,
    monotonic: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, object]:
    project_id = validate_identifier(project_id, label="project id")
    service_id = validate_identifier(service_id, label="service id")
    image_path = validate_image(image_path)
    registry_credential_id = validate_registry_credential_id(registry_credential_id)
    readiness_path = validate_readiness_path(readiness_path)
    readiness_url, url_path = validate_readiness_url(readiness_url)
    if url_path != readiness_path:
        raise NorthflankError("readiness URL path does not match configured readiness path")
    if not token or any(character in token for character in "\r\n"):
        raise NorthflankError("NORTHFLANK_API_TOKEN is missing or invalid")
    if timeout_seconds <= 0 or request_timeout_seconds <= 0 or poll_interval_seconds < 0:
        raise NorthflankError("timeout and polling values are invalid")
    base_url = base_url.rstrip("/")
    patch_url = f"{base_url}/v1/projects/{project_id}/services/deployment/{service_id}"
    service_url = f"{base_url}/v1/projects/{project_id}/services/{service_id}"
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    deadline = monotonic() + timeout_seconds

    try:
        current = parse_json(
            transport("GET", service_url, headers, None, request_timeout_seconds),
            operation="current service read",
        )
        current_data = current.get("data")
        current_deployment = current_data.get("deployment") if isinstance(current_data, dict) else None
        instances = current_deployment.get("instances") if isinstance(current_deployment, dict) else None
        if isinstance(instances, bool) or not isinstance(instances, int) or instances < 1:
            raise NorthflankError("Northflank current service lacks a valid deployment.instances value")
        body = canonical_bytes(
            {
                "deployment": {
                    "instances": instances,
                    "external": {
                        "imagePath": image_path,
                        "credentials": registry_credential_id,
                    },
                }
            }
        )
        patch_response = transport("PATCH", patch_url, headers, body, request_timeout_seconds)
        if not 200 <= patch_response.status < 300:
            raise NorthflankError(f"Northflank patch returned HTTP {patch_response.status}")

        polls = 0
        while True:
            if monotonic() > deadline:
                raise NorthflankError("timed out waiting for Northflank deployment")
            polls += 1
            value = parse_json(
                transport("GET", service_url, headers, None, request_timeout_seconds),
                operation="service poll",
            )
            data = value.get("data")
            if not isinstance(data, dict):
                raise NorthflankError("Northflank service poll lacks data")
            deployment = data.get("deployment")
            status_root = data.get("status")
            external = deployment.get("external") if isinstance(deployment, dict) else None
            status_value = status_root.get("deployment") if isinstance(status_root, dict) else None
            observed_image = external.get("imagePath") if isinstance(external, dict) else None
            observed_status = status_value.get("status") if isinstance(status_value, dict) else None
            if observed_status not in DEPLOYMENT_STATES or not isinstance(observed_image, str):
                raise NorthflankError("Northflank service poll lacks deployment image or status")
            if observed_status == "FAILED" and observed_image == image_path:
                raise NorthflankError("Northflank deployment failed")
            if observed_status == "COMPLETED" and observed_image == image_path:
                break
            sleep(poll_interval_seconds)

        readiness_attempts = 0
        while True:
            if monotonic() > deadline:
                raise NorthflankError("timed out waiting for HTTPS readiness")
            readiness_attempts += 1
            try:
                response = transport(
                    "GET",
                    readiness_url,
                    {"Accept": "application/json"},
                    None,
                    request_timeout_seconds,
                )
                ready = 200 <= response.status < 300
            except Exception:
                # Readiness starts only after the provider has confirmed the
                # exact digest. DNS, reset, connect, and request timeouts can be
                # transient while ingress converges; never echo their details.
                ready = False
            if ready:
                return {
                    "schema_version": "1.0",
                    "status": "deployed",
                    "environment": "sandbox",
                    "image_path": image_path,
                    "deployment_status": "COMPLETED",
                    "readiness_path": readiness_path,
                    "readiness_url": readiness_url,
                    "polls": polls,
                    "readiness_attempts": readiness_attempts,
                }
            sleep(poll_interval_seconds)
    except NorthflankError:
        raise
    except Exception as exc:
        safe = str(exc).replace(token, "[REDACTED]")
        raise NorthflankError(f"Northflank transport failed: {safe}") from exc


def canonical_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-id", required=True)
    parser.add_argument("--service-id", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--registry-credential-id", required=True)
    parser.add_argument("--readiness-path", required=True)
    parser.add_argument("--readiness-url", required=True)
    return parser.parse_args()


def main() -> int:
    arguments = parse_arguments()
    token = os.environ.get("NORTHFLANK_API_TOKEN", "")
    try:
        result = deploy_image(
            arguments.project_id,
            arguments.service_id,
            arguments.image,
            arguments.readiness_path,
            arguments.readiness_url,
            token,
            registry_credential_id=arguments.registry_credential_id,
        )
    except (NorthflankError, OSError, UnicodeError, ValueError) as exc:
        safe = str(exc).replace(token, "[REDACTED]") if token else str(exc)
        print(json.dumps({"status": "failed", "error": safe}, ensure_ascii=False), file=os.sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
