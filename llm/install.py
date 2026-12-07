#!/data/data/com.termux/files/usr/bin/env python3
"""Reproducible installer for standalone llama.cpp HTP0 runtime + GGUF model."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

LLM_DIR = Path(__file__).resolve().parent
MANIFEST = json.loads((LLM_DIR / "manifest.json").read_text())
RUNTIME_DIR = LLM_DIR / ".runtime"
MODEL_DIR = LLM_DIR / ".models"
RUN_DIR = LLM_DIR / ".run"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def fetch_verified(label: str, url: str, dest: Path, expected: str, verify_only: bool) -> None:
    if dest.is_file():
        actual = sha256_file(dest)
        if actual == expected:
            print(f"OK   {label} (sha256 verified: {dest})")
            return
        if verify_only:
            sys.exit(f"FAIL {label} sha256 mismatch: {dest} (got {actual})")
        print(f"WARN {label} checksum mismatch, removing stale file: {dest}", file=sys.stderr)
        dest.unlink()
    elif verify_only:
        sys.exit(f"FAIL {label} missing: {dest}")

    part = dest.with_name(dest.name + ".part")
    print(f"GET  {label} -> {dest}", flush=True)
    subprocess.run(
        ["curl", "-fL", "--retry", "3", "--retry-delay", "2", "--continue-at", "-", "-o", str(part), url],
        check=True,
    )
    actual = sha256_file(part)
    if actual != expected:
        part.unlink(missing_ok=True)
        sys.exit(f"FAIL {label} sha256 mismatch! expected={expected} actual={actual}")
    part.replace(dest)
    print(f"OK   {label} downloaded & verified ({actual})")


def main() -> None:
    ap = argparse.ArgumentParser(description="Install & verify pinned llama.cpp HTP0 runtime and GGUF model.")
    ap.add_argument("--verify-only", action="store_true", help="Verify existing artifacts without downloading/extracting")
    ap.add_argument("--force", action="store_true", help="Re-extract runtime archive even if already present")
    args = ap.parse_args()

    for tool in ("curl", "tar"):
        if shutil.which(tool) is None:
            sys.exit(f"ERROR: required tool missing: {tool}")

    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    RUN_DIR.mkdir(parents=True, exist_ok=True)

    rt = MANIFEST["runtime"]
    md = MANIFEST["model"]
    archive_path = RUNTIME_DIR / rt["archive"]
    model_path = MODEL_DIR / md["filename"]
    rt_home = RUNTIME_DIR / rt["subdir"]
    llama_bin = rt_home / "bin" / "llama-server"
    htp_lib = rt_home / "lib" / "libggml-htp-v75.so"

    fetch_verified(f"runtime ({rt['tag']})", rt["url"], archive_path, rt["sha256"], args.verify_only)
    fetch_verified(f"model ({md['alias']})", md["url"], model_path, md["sha256"], args.verify_only)

    if args.force or not os.access(llama_bin, os.X_OK) or not htp_lib.is_file():
        if args.verify_only:
            sys.exit(f"FAIL runtime not extracted cleanly at {rt_home}")
        print(f"EXTRACT {archive_path} -> {RUNTIME_DIR}", flush=True)
        tmp_dir = RUNTIME_DIR / f".extract-tmp.{os.getpid()}"
        shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True)
        try:
            subprocess.run(["tar", "-xzf", str(archive_path), "-C", str(tmp_dir)], check=True)
            extracted = tmp_dir / rt["subdir"]
            if not os.access(extracted / "bin" / "llama-server", os.X_OK):
                sys.exit(f"FAIL extracted archive missing {rt['subdir']}/bin/llama-server")
            shutil.rmtree(rt_home, ignore_errors=True)
            extracted.rename(rt_home)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    if not os.access(llama_bin, os.X_OK):
        sys.exit(f"FAIL missing executable: {llama_bin}")
    if not htp_lib.is_file():
        sys.exit(f"FAIL missing HTP v75 library: {htp_lib}")
    if not os.access("/vendor/lib64/libcdsprpc.so", os.R_OK):
        print("WARN /vendor/lib64/libcdsprpc.so not readable on this host", file=sys.stderr)

    print(f"OK   runtime binary: {llama_bin}")
    print(f"OK   HTP v75 library: {htp_lib}")
    print(f"OK   model ready: {model_path}")


if __name__ == "__main__":
    main()
