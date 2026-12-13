"""Exercise the macOS updater with two local packaged builds and an ephemeral signing identity."""
import argparse
import base64
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import plistlib
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import uuid


def run(*args, **options):
    return subprocess.run(args, check=True, **options)


def digest(path, algorithm):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()


class Feed(http.server.ThreadingHTTPServer):
    def server_bind(self):
        # Loopback only. A reverse DNS lookup is unnecessary for this file server.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address


class Files(http.server.SimpleHTTPRequestHandler):
    def list_directory(self, path):
        self.send_error(404)


def sign(root, bundle, signer, label):
    key, cert = root / (label + ".key"), root / (label + ".pem")
    if not key.exists():
        run("openssl", "req", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", "1",
            "-keyout", key, "-out", cert, "-subj", "/CN=OpenBot Local Update " + label,
            "-addext", "basicConstraints=critical,CA:FALSE", "-addext", "keyUsage=critical,digitalSignature",
            "-addext", "extendedKeyUsage=critical,codeSigning", stderr=subprocess.DEVNULL)
        key.chmod(0o600)
    run(signer, "sign", "--pem-file", key, "--pem-file", cert, "--timestamp-url", "none", bundle,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    run("codesign", "--verify", "--deep", "--strict", bundle)
    requirement = run("codesign", "-d", "-r-", bundle, capture_output=True, text=True).stdout
    if "certificate root =" not in requirement:
        raise RuntimeError("Expected the local certificate pin in the app requirement.")
    return requirement.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path, help="older .app or ZIP containing the corrected updater")
    parser.add_argument("newer", type=Path, help="newer .app or ZIP")
    parser.add_argument("--rcodesign", required=True, type=Path, help="rcodesign executable (tested with 0.29.0)")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("This test uses the native macOS updater.")
    signer = args.rcodesign.resolve(strict=True)
    harness = Path(__file__).resolve().with_name("installed-desktop.mjs")
    node = shutil.which("node")
    if not node:
        parser.error("Node 22.12 or newer is required.")
    # A version-manager shim may look for its runtime below the disposable home.
    node = run(node, "-p", "process.execPath", capture_output=True, text=True).stdout.strip()
    with tempfile.TemporaryDirectory(prefix="openbot-signed-update-") as temp:
        root = Path(temp).resolve()
        feed, home = root / "feed", root / "home"
        feed.mkdir()
        home.mkdir()
        profile = home / "Library/Application Support/OpenBot Operador"
        bundle_id = "br.com.luizbmendonca.openbot.operador.pilot." + uuid.uuid4().hex
        env = {
            "HOME": str(home), "CFFIXED_USER_HOME": str(home),
            "PATH": os.environ["PATH"], "TMPDIR": str(root) + "/",
            "OPENBOT_CODEX_PATH": str(root / "missing-codex"), "OPENBOT_CLAUDE_PATH": str(root / "missing-claude"),
        }
        with Feed(("127.0.0.1", 0), functools.partial(Files, directory=feed)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            port = server.server_port
            versions, bundles, requirements = [], [], []
            for label, source in (("previous", args.previous), ("candidate", args.newer)):
                directory = root / label
                directory.mkdir()
                if source.is_dir() and source.suffix == ".app":
                    run("ditto", source.resolve(), directory / source.name)
                elif source.suffix == ".zip":
                    run("ditto", "-x", "-k", source.resolve(), directory)
                else:
                    parser.error("Pass packaged .app directories or their ZIPs.")
                bundle, = directory.glob("*.app")
                info = bundle / "Contents/Info.plist"
                metadata = plistlib.loads(info.read_bytes())
                versions.append(metadata["CFBundleShortVersionString"])
                metadata.update(CFBundleIdentifier=bundle_id, LSEnvironment=env)
                info.write_bytes(plistlib.dumps(metadata, sort_keys=False))
                (bundle / "Contents/Resources/app-update.yml").write_text(
                    f"provider: generic\nurl: http://127.0.0.1:{port}/\nchannel: operador\nupdaterCacheDirName: {bundle_id}\n"
                )
                requirements.append(sign(root, bundle, signer, "primary"))
                bundles.append(bundle)
            if requirements[0] != requirements[1]:
                raise RuntimeError("The two test releases require different publishers.")
            installed, candidate = bundles
            good, foreign = feed / "update-arm64.zip", feed / "other-arm64.zip"
            run("ditto", "-c", "-k", "--keepParent", candidate, good)
            if sign(root, candidate, signer, "independent") == requirements[0]:
                raise RuntimeError("Negative fixture must have an independent publisher.")
            run("ditto", "-c", "-k", "--keepParent", candidate, foreign)
            for stage, artifact in (("bad-hash", good), ("other-signer", foreign), ("accepted", good), ("reopened", good)):
                app_info = plistlib.loads((installed / "Contents/Info.plist").read_bytes())
                executable = installed / "Contents/MacOS" / app_info["CFBundleExecutable"]
                checksum = bytes(64) if stage == "bad-hash" else digest(artifact, "sha512")
                sha512 = base64.b64encode(checksum).decode()
                manifest = {"version": versions[1], "files": [{"url": artifact.name, "sha512": sha512, "size": artifact.stat().st_size}],
                            "path": artifact.name, "sha512": sha512, "releaseDate": "2026-01-01T00:00:00Z"}
                (feed / "operador-mac.yml").write_text(json.dumps(manifest))
                expected = versions[1] if stage == "reopened" else versions[0]
                run(node, harness, "signed-feed", executable, profile, expected, stage, str(root), str(port), env=env)
                if stage == "accepted":
                    end = time.monotonic() + 90
                    while time.monotonic() < end:
                        info = installed / "Contents/Info.plist"
                        if info.exists() and plistlib.loads(info.read_bytes())["CFBundleShortVersionString"] == versions[1]:
                            break
                        time.sleep(0.2)
                    else:
                        raise RuntimeError("Squirrel did not install the new build after normal shutdown.")
            run("codesign", "--verify", "--deep", "--strict", installed)
            print("Signed ZIP SHA-256:", digest(good, "sha256").hex())
            server.shutdown()


if __name__ == "__main__":
    main()
