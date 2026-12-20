#!/usr/bin/env python3
"""
Supabox Google Colab Compute & Drive Storage Worker.

Mounts Google Drive (when running in Colab), stores all files under
`/content/drive/MyDrive/Colab/supabox/` (`inputs/`, `outputs/`, `models/`),
serves a Bearer-authenticated FastAPI API (`/health`, `/process`, `/files`),
and exposes it over a Cloudflare Quick Tunnel (`cloudflared tunnel --url http://localhost:8000`).

Usage in Colab:
  Open `colab_worker.ipynb` and run all cells, or run `python colab_worker.py`.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

# ---------------------------------------------------------------------------
# Storage layout & configuration
# ---------------------------------------------------------------------------

DEFAULT_DRIVE_ROOT = "/content/drive/MyDrive/Colab/supabox"
CATEGORIES = ("inputs", "labels", "outputs", "models")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def detect_storage_root() -> tuple[Path, bool]:
    """Use mounted Google Drive root when available, or fall back to env / local directory."""
    env_root = os.environ.get("SUPABOX_STORAGE_ROOT")
    if env_root:
        root = Path(env_root).expanduser().resolve()
        return root, str(root).startswith("/content/drive")

    drive_mount = Path("/content/drive/MyDrive")
    if drive_mount.exists():
        return Path(DEFAULT_DRIVE_ROOT), True

    # Local fallback if running outside Colab for development/testing
    return (Path.cwd() / "colab_storage").resolve(), False


STORAGE_ROOT, DRIVE_MOUNTED = detect_storage_root()
for _cat in CATEGORIES:
    (STORAGE_ROOT / _cat).mkdir(parents=True, exist_ok=True)


def load_or_create_token() -> str:
    """Read SUPABOX_API_TOKEN or generate a high-entropy Bearer token for this session."""
    env_token = os.environ.get("SUPABOX_API_TOKEN", "").strip()
    if env_token:
        return env_token
    return secrets.token_urlsafe(32)


API_TOKEN = load_or_create_token()

# Track active background training subprocesses by dataset_id
_ACTIVE_PROCS: dict[str, subprocess.Popen[Any]] = {}
_PROCS_LOCK = threading.Lock()
_DB_LOCK = threading.Lock()
SHARE_TOKEN_TTL_SECONDS = 60 * 60 * 24  # 24 hours
HEX_COLOR_RE = re.compile(r"^#[0-9a-f]{6}$", re.I)
VALID_IMAGE_STATUSES = ("unlabeled", "in_progress", "done", "skipped")


class _RateLimiter:
    """In-memory sliding-window rate limiter to protect Colab & Drive from spam and brute-force."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, list[float]] = {}

    def check(self, key: str, limit: int, window_seconds: float, detail: str) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            hits = [ts for ts in self._buckets.get(key, []) if ts > cutoff]
            if len(hits) >= limit:
                retry_after = max(1, int(hits[0] + window_seconds - now))
                self._buckets[key] = hits
                raise HTTPException(
                    status_code=429,
                    detail=detail,
                    headers={"Retry-After": str(retry_after)},
                )
            hits.append(now)
            self._buckets[key] = hits
            # Opportunistic cleanup to keep memory bounded
            if len(self._buckets) > 2000:
                stale = [k for k, v in self._buckets.items() if not v or v[-1] <= cutoff]
                for k in stale[:500]:
                    self._buckets.pop(k, None)

    def record_failure(self, key: str, limit: int, window_seconds: float) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            hits = [ts for ts in self._buckets.get(key, []) if ts > cutoff]
            hits.append(now)
            self._buckets[key] = hits

    def is_locked(self, key: str, limit: int, window_seconds: float) -> int:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            hits = [ts for ts in self._buckets.get(key, []) if ts > cutoff]
            self._buckets[key] = hits
            if len(hits) >= limit:
                return max(1, int(hits[0] + window_seconds - now))
            return 0

    def reset(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)


_RATE_LIMITER = _RateLimiter()


def _client_key(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for") or request.headers.get("cf-connecting-ip") or ""
    if fwd:
        return fwd.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]


# ---------------------------------------------------------------------------
# Security & path confinement helpers
# ---------------------------------------------------------------------------

_bearer = HTTPBearer(auto_error=False)


def verify_token(credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> str:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Missing Authorization: Bearer <token> header")
    if not secrets.compare_digest(credentials.credentials, API_TOKEN):
        raise HTTPException(status_code=401, detail="Invalid API token")
    return credentials.credentials


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64url_decode(encoded: str) -> bytes:
    pad = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + pad)


def verify_scrypt_password(password: str, stored_hash: str) -> bool:
    """Verifies a salted scrypt hash formatted as `scrypt$<salt_hex>$<hash_hex>`."""
    if not isinstance(password, str) or not isinstance(stored_hash, str):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    if len(salt) < 8 or len(expected) != 32:
        return False
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return hmac.compare_digest(derived, expected)


def sign_share_token(payload: dict[str, Any]) -> str:
    body = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(API_TOKEN.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64url_encode(sig)}"


def verify_share_token(token: str) -> dict[str, Any] | None:
    if not token or "." not in token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    body, sig_b64 = parts
    expected_sig = hmac.new(API_TOKEN.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    try:
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(actual_sig, expected_sig):
            return None
        payload = json.loads(_b64url_decode(body).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or time.time() > exp:
        return None
    return payload


def load_drive_db() -> dict[str, Any]:
    db_file = (STORAGE_ROOT / "supabox.json").resolve()
    if not db_file.is_relative_to(STORAGE_ROOT.resolve()):
        raise HTTPException(status_code=400, detail="Invalid database path")
    data = read_json(db_file)
    if not isinstance(data, dict):
        return {
            "profiles": [],
            "datasets": [],
            "classes": [],
            "images": [],
            "annotations": [],
            "dataset_shares": [],
            "folders": {},
        }
    for key in ("profiles", "datasets", "classes", "images", "annotations", "dataset_shares"):
        if not isinstance(data.get(key), list):
            data[key] = []
    if not isinstance(data.get("folders"), dict):
        data["folders"] = {}
    return data


def save_drive_db(db: dict[str, Any]) -> int:
    db_file = (STORAGE_ROOT / "supabox.json").resolve()
    if not db_file.is_relative_to(STORAGE_ROOT.resolve()):
        raise HTTPException(status_code=400, detail="Invalid database path")
    write_json(db_file, db)
    return sync_yolo_labels_from_db(db)


def require_share_access(
    dataset_id: str,
    credentials: HTTPAuthorizationCredentials | None,
    allowed_roles: tuple[str, ...],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Validates a guest Bearer token, checks role + dataset scope, and confirms the share is still active."""
    ds_id = validate_dataset_id(dataset_id)
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Sign in required")
    claims = verify_share_token(credentials.credentials)
    if not claims:
        raise HTTPException(status_code=401, detail="Session expired or invalid. Please sign in again.")
    if str(claims.get("d") or "").lower() != ds_id:
        raise HTTPException(status_code=403, detail="Access denied for this dataset")
    role = str(claims.get("r") or "")
    if role not in allowed_roles:
        raise HTTPException(status_code=403, detail="Your role does not allow this action")

    db = load_drive_db()
    sub = str(claims.get("sub") or "")
    share_row = next(
        (
            row
            for row in db["dataset_shares"]
            if isinstance(row, dict)
            and str(row.get("id") or "") == sub
            and str(row.get("dataset_id") or "").lower() == ds_id
            and row.get("active", True) is True
            and str(row.get("role") or "") == role
        ),
        None,
    )
    if share_row is None:
        raise HTTPException(status_code=401, detail="Your access was revoked by the dataset owner")
    return claims, db


def safe_resolve(category: str, relative_path: str) -> Path:
    if category not in CATEGORIES:
        raise HTTPException(status_code=400, detail=f"Invalid category: {category}")
    base = (STORAGE_ROOT / category).resolve()
    cleaned = relative_path.strip().lstrip("/").replace("\\", "/")
    if not cleaned:
        raise HTTPException(status_code=400, detail="File path is required")
    target = (base / cleaned).resolve()
    if target != base and not target.is_relative_to(base):
        raise HTTPException(status_code=400, detail="Path escapes storage directory")
    return target


def validate_dataset_id(dataset_id: Any) -> str:
    if not isinstance(dataset_id, str) or not UUID_RE.match(dataset_id):
        raise HTTPException(status_code=422, detail="Valid dataset_id UUID is required")
    return dataset_id.lower()


def gpu_info() -> tuple[str, bool]:
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            return torch.cuda.get_device_name(0), True
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "Apple MPS", True
        return "CPU", False
    except Exception:
        return "CPU (torch not loaded)", False


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def read_json(path: Path) -> dict[str, Any] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.replace(path)


def list_category_files(category: str, prefix: str | None = None) -> list[dict[str, Any]]:
    base = (STORAGE_ROOT / category).resolve()
    if not base.exists():
        return []
    entries: list[dict[str, Any]] = []
    norm_prefix = prefix.strip().lstrip("/") if prefix else ""
    for p in sorted(base.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(base).as_posix()
        if norm_prefix and not rel.startswith(norm_prefix):
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        entries.append(
            {
                "category": category,
                "path": rel,
                "name": p.name,
                "bytes": st.st_size,
                "updated_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    entries.sort(key=lambda item: item["updated_at"], reverse=True)
    return entries


def _clamp01(value: float) -> float:
    return min(1.0, max(0.0, value))


def _format_yolo_line(box: dict[str, Any], class_idx: int) -> str | None:
    try:
        x = float(box["x"])
        y = float(box["y"])
        w = float(box["w"])
        h = float(box["h"])
    except (KeyError, TypeError, ValueError):
        return None
    if not all(isinstance(v, float) and v == v for v in (x, y, w, h)):
        return None
    x1 = _clamp01(x - w / 2.0)
    x2 = _clamp01(x + w / 2.0)
    y1 = _clamp01(y - h / 2.0)
    y2 = _clamp01(y + h / 2.0)
    bw = x2 - x1
    bh = y2 - y1
    if bw <= 0.0 or bh <= 0.0:
        return None
    cx = (x1 + x2) / 2.0
    cy = (y1 + y2) / 2.0
    if round(bw, 6) == 0.0 or round(bh, 6) == 0.0:
        return None
    return f"{class_idx} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}"


def sync_yolo_labels_from_db(db: dict[str, Any]) -> int:
    """
    Mirrors bounding boxes from supabox.json into standard YOLOv8 `.txt` label files
    and `classes.txt` under `<STORAGE_ROOT>/labels/<dataset_id>/`.
    """
    datasets = db.get("datasets") if isinstance(db.get("datasets"), list) else []
    classes = db.get("classes") if isinstance(db.get("classes"), list) else []
    images = db.get("images") if isinstance(db.get("images"), list) else []
    annotations = db.get("annotations") if isinstance(db.get("annotations"), list) else []

    classes_by_ds: dict[str, list[dict[str, Any]]] = {}
    for cls in classes:
        if isinstance(cls, dict) and isinstance(cls.get("dataset_id"), str):
            classes_by_ds.setdefault(cls["dataset_id"].lower(), []).append(cls)

    ann_by_image: dict[str, list[dict[str, Any]]] = {}
    for ann in annotations:
        if isinstance(ann, dict) and isinstance(ann.get("image_id"), str):
            ann_by_image.setdefault(ann["image_id"], []).append(ann)

    images_by_ds: dict[str, list[dict[str, Any]]] = {}
    for img in images:
        if isinstance(img, dict) and isinstance(img.get("dataset_id"), str):
            images_by_ds.setdefault(img["dataset_id"].lower(), []).append(img)

    written = 0
    for ds in datasets:
        if not isinstance(ds, dict) or not isinstance(ds.get("id"), str):
            continue
        ds_id = ds["id"].lower()
        if not UUID_RE.match(ds_id):
            continue
        ds_dir = safe_resolve("labels", ds_id)
        ds_dir.mkdir(parents=True, exist_ok=True)

        ds_classes = sorted(
            classes_by_ds.get(ds_id, []),
            key=lambda c: int(c.get("idx", 0)) if isinstance(c.get("idx"), (int, float)) else 0,
        )
        class_idx_by_id: dict[str, int] = {}
        class_names: list[str] = []
        for idx, cls in enumerate(ds_classes):
            cid = str(cls.get("id") or "")
            raw_idx = cls.get("idx")
            c_idx = int(raw_idx) if isinstance(raw_idx, int) and raw_idx >= 0 else idx
            if cid:
                class_idx_by_id[cid] = c_idx
            class_names.append(str(cls.get("name") or f"class_{c_idx}"))

        expected_files: set[str] = set()
        if class_names:
            classes_txt = ds_dir / "classes.txt"
            classes_txt.write_text("\n".join(class_names) + "\n", encoding="utf-8")
            expected_files.add("classes.txt")

        for img in images_by_ds.get(ds_id, []):
            img_id = str(img.get("id") or "")
            img_boxes = ann_by_image.get(img_id, [])
            status = str(img.get("status") or "unlabeled")
            if status not in ("done", "labeled") and not img_boxes:
                continue
            raw_name = Path(str(img.get("name") or img_id)).stem
            safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_name).strip("_") or img_id
            filename = f"{safe_stem}.txt"
            lines: list[str] = []
            for box in img_boxes:
                cid = str(box.get("class_id") or "")
                if cid not in class_idx_by_id:
                    continue
                line = _format_yolo_line(box, class_idx_by_id[cid])
                if line:
                    lines.append(line)
            target = (ds_dir / filename).resolve()
            if not target.is_relative_to(ds_dir):
                continue
            target.write_text(("\n".join(lines) + "\n") if lines else "", encoding="utf-8")
            expected_files.add(filename)
            written += 1

        # Remove stale label files for images deleted or reset to unlabeled
        for existing in ds_dir.glob("*.txt"):
            if existing.name not in expected_files:
                existing.unlink(missing_ok=True)

    return written


# ---------------------------------------------------------------------------
# Background YOLOv8 trainer runner (executed as a child process so it can be stopped)
# ---------------------------------------------------------------------------

TRAIN_RUNNER_SCRIPT = r'''
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path


def write_status(status_file: Path, **fields):
    cur = {}
    try:
        cur = json.loads(status_file.read_text(encoding="utf-8"))
    except Exception:
        pass
    cur.update(fields, updatedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    tmp = status_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(cur), encoding="utf-8")
    tmp.replace(status_file)


def main():
    config_path = Path(sys.argv[1]).resolve()
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    out_dir = Path(cfg["out_dir"]).resolve()
    data_dir = Path(cfg["data_dir"]).resolve()
    status_file = Path(cfg["status_file"]).resolve()
    epochs = int(cfg.get("epochs", 50))
    imgsz = int(cfg.get("imgsz", 640))
    base_model = cfg.get("base_model", "yolov8n.pt")

    try:
        import torch
        from ultralytics import YOLO
    except ImportError as exc:
        write_status(status_file, state="error", message=f"Missing Python package: {exc}")
        return 1

    device = "0" if torch.cuda.is_available() else ("mps" if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available() else "cpu")
    yaml_path = data_dir / "data.yaml"
    text = yaml_path.read_text(encoding="utf-8")
    text = re.sub(r"(?m)^path:.*$", f"path: {json.dumps(str(data_dir))}", text, count=1)
    yaml_path.write_text(text, encoding="utf-8")

    os.chdir(str(out_dir.parent))
    write_status(status_file, state="training", epoch=0, epochs=epochs, device=device, message=f"Training on {device}")
    model = YOLO(base_model)

    def on_epoch_end(trainer):
        metrics = getattr(trainer, "metrics", {}) or {}
        write_status(
            status_file,
            state="training",
            epoch=min(trainer.epoch + 1, trainer.epochs),
            epochs=trainer.epochs,
            mAP50=metrics.get("metrics/mAP50(B)"),
            message=f"Epoch {min(trainer.epoch + 1, trainer.epochs)}/{trainer.epochs}",
        )

    model.add_callback("on_fit_epoch_end", on_epoch_end)
    results = model.train(
        data=str(yaml_path),
        epochs=epochs,
        imgsz=imgsz,
        device=device,
        project=str(out_dir / "runs"),
        name="train",
        exist_ok=True,
        plots=False,
    )
    best = Path(model.trainer.best)
    write_status(status_file, state="exporting", message="Exporting best.onnx for browser inference")
    onnx_path = Path(YOLO(str(best)).export(format="onnx", imgsz=imgsz, opset=12, simplify=True))
    shutil.copyfile(onnx_path, out_dir / "best.onnx")

    trained = YOLO(str(best))
    names = [trained.names[i] for i in sorted(trained.names)]
    metrics = getattr(results, "results_dict", {}) or {}
    meta = {
        "names": names,
        "imgsz": imgsz,
        "baseModel": base_model,
        "epochs": epochs,
        "device": device,
        "trainedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "mAP50": metrics.get("metrics/mAP50(B)"),
        "mAP50_95": metrics.get("metrics/mAP50-95(B)"),
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    write_status(status_file, state="done", message="Model ready", mAP50=meta["mAP50"])
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except BaseException as exc:
        if len(sys.argv) > 1:
            try:
                cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
                write_status(Path(cfg["status_file"]), state="error", message=f"{type(exc).__name__}: {exc}"[:500])
            except Exception:
                pass
        raise
'''


def get_train_status_payload(dataset_id: str) -> dict[str, Any]:
    out_dir = (STORAGE_ROOT / "models" / dataset_id).resolve()
    status_file = out_dir / "train-status.json"
    train = read_json(status_file) or {"state": "idle"}

    with _PROCS_LOCK:
        proc = _ACTIVE_PROCS.get(dataset_id)
        if proc is not None and proc.poll() is not None:
            _ACTIVE_PROCS.pop(dataset_id, None)
            proc = None

    if train.get("state") in ("preparing", "training", "exporting") and proc is None:
        log_file = out_dir / "train.log"
        tail = ""
        if log_file.exists():
            lines = log_file.read_text(encoding="utf-8", errors="replace").strip().splitlines()
            tail = "\n".join(lines[-6:])
        train = {**train, "state": "error", "message": tail or "Training process exited unexpectedly"}
        write_json(status_file, train)

    onnx_file = out_dir / "best.onnx"
    meta_file = out_dir / "meta.json"
    if onnx_file.is_file():
        st = onnx_file.stat()
        model_info: dict[str, Any] = {
            "available": True,
            "path": f"{dataset_id}/best.onnx",
            "bytes": st.st_size,
            "updatedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            "meta": read_json(meta_file),
        }
    else:
        model_info = {"available": False}

    gpu_name, cuda_ok = gpu_info()
    return {
        "ok": True,
        "dataset_id": dataset_id,
        "gpu": gpu_name,
        "cuda_available": cuda_ok,
        "train": train,
        "model": model_info,
    }


def start_training_job(
    dataset_id: str,
    epochs: int,
    imgsz: int,
    base_model: str,
    entries: list[dict[str, Any]],
) -> dict[str, Any]:
    with _PROCS_LOCK:
        existing = _ACTIVE_PROCS.get(dataset_id)
        if existing is not None and existing.poll() is None:
            raise HTTPException(status_code=409, detail="Training is already running for this dataset")

    out_dir = (STORAGE_ROOT / "models" / dataset_id).resolve()
    data_dir = out_dir / "data"
    status_file = out_dir / "train-status.json"
    runner_file = out_dir / "_train_runner.py"
    cfg_file = out_dir / "_train_config.json"
    log_file = out_dir / "train.log"

    out_dir.mkdir(parents=True, exist_ok=True)
    started_at = iso_now()
    image_entries = [e for e in entries if e.get("source_path")]
    write_json(
        status_file,
        {
            "state": "preparing",
            "images": len(image_entries),
            "prepared": 0,
            "total": len(entries),
            "epochs": epochs,
            "startedAt": started_at,
            "updatedAt": started_at,
            "message": "Copying Drive images into YOLO dataset directory",
        },
    )

    if data_dir.exists():
        shutil.rmtree(data_dir, ignore_errors=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    prepared = 0
    for item in entries:
        zip_path = str(item.get("zip_path", "")).strip().lstrip("/")
        if not zip_path:
            continue
        dest = (data_dir / zip_path).resolve()
        if not dest.is_relative_to(data_dir.resolve()):
            raise HTTPException(status_code=400, detail=f"Invalid entry path: {zip_path}")
        dest.parent.mkdir(parents=True, exist_ok=True)

        if "source_path" in item and item["source_path"]:
            src = safe_resolve("inputs", str(item["source_path"]))
            if not src.is_file():
                raise HTTPException(status_code=404, detail=f"Missing Drive image: {item['source_path']}")
            shutil.copy2(src, dest)
        else:
            dest.write_text(str(item.get("text_content", "")), encoding="utf-8")

        prepared += 1
        if prepared % 10 == 0 or prepared == len(entries):
            write_json(
                status_file,
                {
                    "state": "preparing",
                    "images": len(image_entries),
                    "prepared": prepared,
                    "total": len(entries),
                    "epochs": epochs,
                    "startedAt": started_at,
                    "updatedAt": iso_now(),
                    "message": f"Prepared {prepared}/{len(entries)} files from Google Drive",
                },
            )

    runner_file.write_text(TRAIN_RUNNER_SCRIPT, encoding="utf-8")
    write_json(
        cfg_file,
        {
            "out_dir": str(out_dir),
            "data_dir": str(data_dir),
            "status_file": str(status_file),
            "epochs": epochs,
            "imgsz": imgsz,
            "base_model": base_model,
        },
    )

    log_fp = open(log_file, "w", encoding="utf-8")
    env = {**os.environ, "PYTHONUNBUFFERED": "1"}
    proc = subprocess.Popen(
        [sys.executable, str(runner_file), str(cfg_file)],
        stdout=log_fp,
        stderr=subprocess.STDOUT,
        env=env,
        start_new_session=True,
    )
    with _PROCS_LOCK:
        _ACTIVE_PROCS[dataset_id] = proc

    write_json(
        status_file,
        {
            "state": "training",
            "epoch": 0,
            "epochs": epochs,
            "images": len(image_entries),
            "startedAt": started_at,
            "updatedAt": iso_now(),
            "message": "Starting YOLOv8 trainer on Colab",
        },
    )
    return get_train_status_payload(dataset_id)


def stop_training_job(dataset_id: str) -> dict[str, Any]:
    with _PROCS_LOCK:
        proc = _ACTIVE_PROCS.pop(dataset_id, None)
    if proc is not None and proc.poll() is None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:
            try:
                proc.terminate()
            except Exception:
                pass
    out_dir = (STORAGE_ROOT / "models" / dataset_id).resolve()
    status_file = out_dir / "train-status.json"
    cur = read_json(status_file) or {}
    write_json(status_file, {**cur, "state": "stopped", "message": "Stopped by user", "updatedAt": iso_now()})
    return get_train_status_payload(dataset_id)


_MODEL_CACHE_DIR = Path("/tmp/supabox-model-cache")
_MODEL_CACHE_LOCK = threading.Lock()


def warm_local_ssd_copy(target: Path) -> Path:
    """
    Copies a Drive-mounted model file once into Colab's fast local /tmp SSD so parallel
    HTTP Range requests never stall on Google Drive FUSE read latency.
    """
    if not DRIVE_MOUNTED or not target.is_file():
        return target
    try:
        st = target.stat()
        key = hashlib.sha256(f"{target}:{st.st_size}:{int(st.st_mtime)}".encode("utf-8")).hexdigest()[:24]
        _MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cached = _MODEL_CACHE_DIR / f"{key}_{target.name}"
        if cached.is_file() and cached.stat().st_size == st.st_size:
            return cached
        with _MODEL_CACHE_LOCK:
            if cached.is_file() and cached.stat().st_size == st.st_size:
                return cached
            tmp = cached.with_suffix(".tmp")
            shutil.copyfile(target, tmp)
            tmp.replace(cached)
            # Prune old cached copies for this filename to keep /tmp tidy
            for old in _MODEL_CACHE_DIR.glob(f"*_{target.name}"):
                if old != cached:
                    old.unlink(missing_ok=True)
            return cached
    except Exception:
        return target


# ---------------------------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------------------------

app = FastAPI(title="Supabox Colab Compute Worker", version="1.2.0")

# Support browser requests from Vercel, AI Studio preview, or localhost using Bearer auth + Range downloads.
allowed_origins_env = os.environ.get("SUPABOX_ALLOWED_ORIGINS", "").strip()
if allowed_origins_env:
    origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Range"],
        expose_headers=["Content-Length", "Content-Range", "Accept-Ranges"],
    )
else:
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^https?://.*",
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Range"],
        expose_headers=["Content-Length", "Content-Range", "Accept-Ranges"],
    )


@app.get("/health")
def health(credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> dict[str, Any]:
    """
    Health check endpoint used by the web app's "Test Connection" button.
    - No Authorization header: returns 200 with authenticated=False.
    - Valid Bearer token: returns 200 with authenticated=True.
    - Invalid Bearer token: returns 401.
    """
    authenticated = False
    if credentials is not None:
        if credentials.scheme.lower() != "bearer" or not secrets.compare_digest(credentials.credentials, API_TOKEN):
            raise HTTPException(status_code=401, detail="Invalid API token")
        authenticated = True

    gpu_name, cuda_ok = gpu_info()
    return {
        "status": "ok",
        "service": "supabox-colab-worker",
        "version": "1.1.0",
        "share_api": True,
        "authenticated": authenticated,
        "gpu": gpu_name,
        "cuda_available": cuda_ok,
        "drive_mounted": DRIVE_MOUNTED,
        "storage_root": str(STORAGE_ROOT),
    }


@app.get("/files")
def list_files(
    category: str | None = None,
    prefix: str | None = None,
    _token: str = Depends(verify_token),
) -> dict[str, Any]:
    """Lists saved inputs, labels, outputs, and models stored in Google Drive."""
    if category and category not in CATEGORIES:
        raise HTTPException(status_code=400, detail=f"category must be one of {', '.join(CATEGORIES)}")

    inputs = list_category_files("inputs", prefix) if category in (None, "inputs") else []
    labels = list_category_files("labels", prefix) if category in (None, "labels") else []
    outputs = list_category_files("outputs", prefix) if category in (None, "outputs") else []
    models = list_category_files("models", prefix) if category in (None, "models") else []

    total_bytes = (
        sum(f["bytes"] for f in inputs)
        + sum(f["bytes"] for f in labels)
        + sum(f["bytes"] for f in outputs)
        + sum(f["bytes"] for f in models)
    )
    return {
        "storage_root": str(STORAGE_ROOT),
        "total_bytes": total_bytes,
        "counts": {
            "inputs": len(inputs),
            "labels": len(labels),
            "outputs": len(outputs),
            "models": len(models),
        },
        "inputs": inputs,
        "labels": labels,
        "outputs": outputs,
        "models": models,
    }


@app.get("/files/{category}/{file_path:path}")
def get_file(
    category: str,
    file_path: str,
    _token: str = Depends(verify_token),
) -> FileResponse:
    """Streams an authenticated file from inputs/, outputs/, or models/ in Google Drive."""
    target = safe_resolve(category, file_path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    served = warm_local_ssd_copy(target) if category == "models" else target
    return FileResponse(served, filename=target.name)


@app.post("/process")
async def process_request(
    request: Request,
    _token: str = Depends(verify_token),
) -> dict[str, Any]:
    """
    Unified compute & storage endpoint:
      - multipart/form-data: action=upload (saves file + optional thumbnail into Drive)
      - application/json:
          * action=delete          -> remove relative paths from Drive
          * action=delete_dataset  -> remove dataset inputs & models folders from Drive
          * action=export          -> package YOLOv8 .zip into Drive outputs/
          * action=train           -> train YOLOv8 on Colab GPU & export best.onnx to Drive models/
          * action=train_status    -> inspect live training progress & trained ONNX metadata
          * action=stop_train      -> terminate active training job
    """
    content_type = request.headers.get("content-type", "")

    # 1. Multipart file upload
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        action = str(form.get("action") or "upload")
        if action != "upload":
            raise HTTPException(status_code=400, detail=f"Unsupported multipart action: {action}")

        category = str(form.get("category") or "inputs")
        rel_path = str(form.get("path") or "").strip()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=422, detail="file field is required")
        if not rel_path:
            rel_path = getattr(upload, "filename", None) or f"upload_{int(time.time())}.bin"

        dest = safe_resolve(category, rel_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        raw_bytes = await upload.read()
        dest.write_bytes(raw_bytes)

        saved_thumb: str | None = None
        thumb = form.get("thumb")
        thumb_path = str(form.get("thumb_path") or "").strip()
        if thumb is not None and hasattr(thumb, "read") and thumb_path:
            thumb_dest = safe_resolve(category, thumb_path)
            thumb_dest.parent.mkdir(parents=True, exist_ok=True)
            thumb_dest.write_bytes(await thumb.read())
            saved_thumb = thumb_path

        return {
            "ok": True,
            "action": "upload",
            "category": category,
            "path": rel_path.lstrip("/"),
            "bytes": len(raw_bytes),
            "thumb_path": saved_thumb,
        }

    # 2. JSON actions
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Expected JSON or multipart/form-data body")

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object")

    action = str(body.get("action") or "")

    if action == "db_load":
        with _DB_LOCK:
            db_file = (STORAGE_ROOT / "supabox.json").resolve()
            if not db_file.is_relative_to(STORAGE_ROOT.resolve()):
                raise HTTPException(status_code=400, detail="Invalid database path")
            data = read_json(db_file)
        return {
            "ok": True,
            "action": "db_load",
            "exists": data is not None,
            "db": data,
        }

    if action == "db_save":
        db_payload = body.get("db")
        if not isinstance(db_payload, dict):
            raise HTTPException(status_code=422, detail="db object is required")
        with _DB_LOCK:
            label_files = save_drive_db(db_payload)
        return {
            "ok": True,
            "action": "db_save",
            "datasets": len(db_payload.get("datasets") or []) if isinstance(db_payload.get("datasets"), list) else 0,
            "images": len(db_payload.get("images") or []) if isinstance(db_payload.get("images"), list) else 0,
            "annotations": len(db_payload.get("annotations") or []) if isinstance(db_payload.get("annotations"), list) else 0,
            "label_files_written": label_files,
        }

    if action == "delete":
        category = str(body.get("category") or "inputs")
        paths = body.get("paths")
        if not isinstance(paths, list):
            raise HTTPException(status_code=422, detail="paths list is required")
        removed = 0
        for p in paths:
            if not isinstance(p, str) or not p.strip():
                continue
            target = safe_resolve(category, p)
            if target.is_file():
                target.unlink(missing_ok=True)
                removed += 1
        return {"ok": True, "action": "delete", "removed": removed}

    if action == "delete_dataset":
        dataset_id = validate_dataset_id(body.get("dataset_id"))
        removed = 0
        for cat in ("inputs", "labels", "models"):
            folder = safe_resolve(cat, dataset_id)
            if folder.exists() and folder.is_dir():
                for child in folder.rglob("*"):
                    if child.is_file():
                        removed += 1
                shutil.rmtree(folder, ignore_errors=True)
        return {"ok": True, "action": "delete_dataset", "dataset_id": dataset_id, "removed": removed}

    if action == "export":
        dataset_id = validate_dataset_id(body.get("dataset_id"))
        dataset_name = re.sub(r"[^A-Za-z0-9._-]+", "_", str(body.get("dataset_name") or "dataset")).strip("_") or "dataset"
        entries = body.get("entries")
        if not isinstance(entries, list) or len(entries) == 0:
            raise HTTPException(status_code=422, detail="entries list is required")

        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
        filename = f"{dataset_name}_{stamp}.zip"
        rel_out = f"{dataset_id}/{filename}"
        out_zip = safe_resolve("outputs", rel_out)
        out_zip.parent.mkdir(parents=True, exist_ok=True)

        image_count = 0
        label_count = 0
        with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_STORED) as zf:
            for item in entries:
                if not isinstance(item, dict):
                    continue
                zip_path = str(item.get("zip_path", "")).strip().lstrip("/")
                if not zip_path or ".." in Path(zip_path).parts:
                    continue
                if item.get("source_path"):
                    src = safe_resolve("inputs", str(item["source_path"]))
                    if not src.is_file():
                        raise HTTPException(status_code=404, detail=f"Missing Drive image: {item['source_path']}")
                    zf.write(src, arcname=zip_path)
                    image_count += 1
                else:
                    text = str(item.get("text_content", ""))
                    zf.writestr(zip_path, text.encode("utf-8"))
                    if zip_path.startswith("labels/") and text.strip():
                        label_count += len([ln for ln in text.splitlines() if ln.strip()])

        return {
            "ok": True,
            "action": "export",
            "file_path": rel_out,
            "filename": f"{dataset_name}.zip",
            "bytes": out_zip.stat().st_size,
            "image_count": image_count,
            "label_count": label_count,
        }

    if action == "train_status":
        dataset_id = validate_dataset_id(body.get("dataset_id"))
        return get_train_status_payload(dataset_id)

    if action == "stop_train":
        dataset_id = validate_dataset_id(body.get("dataset_id"))
        return stop_training_job(dataset_id)

    if action == "train":
        dataset_id = validate_dataset_id(body.get("dataset_id"))
        epochs = max(1, min(300, int(body.get("epochs", 50))))
        imgsz = max(160, min(1280, int(body.get("imgsz", 640))))
        base_model = str(body.get("base_model") or "yolov8n.pt")
        if base_model not in ("yolov8n.pt", "yolov8s.pt", "yolov8m.pt", "yolov8l.pt", "yolov8x.pt"):
            base_model = "yolov8n.pt"
        entries = body.get("entries")
        if not isinstance(entries, list) or len(entries) == 0:
            raise HTTPException(status_code=422, detail="entries list is required for training")
        return start_training_job(dataset_id, epochs, imgsz, base_model, entries)

    raise HTTPException(status_code=400, detail=f"Unknown action: {action}")


# ---------------------------------------------------------------------------
# Role-scoped Guest Share API (Testers & Labelers authenticate without API_TOKEN)
# ---------------------------------------------------------------------------


@app.post("/share/login")
async def share_login(request: Request) -> dict[str, Any]:
    """Authenticates an invited Tester or Labeler against salted scrypt hashes in supabox.json."""
    client_ip = _client_key(request)
    _RATE_LIMITER.check(
        f"login-ip:{client_ip}",
        limit=15,
        window_seconds=60,
        detail="Too many sign-in attempts. Please wait a minute and try again.",
    )

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object")

    ds_id = validate_dataset_id(body.get("dataset_id"))
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    if not username or not password:
        raise HTTPException(status_code=401, detail="Invalid username or password")

    fail_key = f"login-fail:{client_ip}:{ds_id}:{username}"
    lock_secs = _RATE_LIMITER.is_locked(fail_key, limit=5, window_seconds=300)
    if lock_secs > 0:
        raise HTTPException(
            status_code=429,
            detail=f"Too many failed sign-in attempts. Try again in {lock_secs}s.",
            headers={"Retry-After": str(lock_secs)},
        )

    with _DB_LOCK:
        db = load_drive_db()

    dataset = next(
        (d for d in db["datasets"] if isinstance(d, dict) and str(d.get("id") or "").lower() == ds_id),
        None,
    )
    if dataset is None:
        _RATE_LIMITER.record_failure(fail_key, limit=5, window_seconds=300)
        time.sleep(0.15)
        raise HTTPException(status_code=401, detail="Invalid username or password")

    share_row = next(
        (
            row
            for row in db["dataset_shares"]
            if isinstance(row, dict)
            and str(row.get("dataset_id") or "").lower() == ds_id
            and str(row.get("username") or "").strip().lower() == username
            and row.get("active", True) is True
        ),
        None,
    )
    if share_row is None or not verify_scrypt_password(password, str(share_row.get("password_hash") or "")):
        _RATE_LIMITER.record_failure(fail_key, limit=5, window_seconds=300)
        time.sleep(0.15)
        raise HTTPException(status_code=401, detail="Invalid username or password")

    _RATE_LIMITER.reset(fail_key)

    role = str(share_row.get("role") or "tester")
    if role not in ("tester", "labeler"):
        role = "tester"

    now = int(time.time())
    token = sign_share_token(
        {
            "sub": str(share_row["id"]),
            "u": str(share_row["username"]),
            "d": ds_id,
            "r": role,
            "iat": now,
            "exp": now + SHARE_TOKEN_TTL_SECONDS,
        }
    )
    return {
        "ok": True,
        "token": token,
        "user": {
            "id": str(share_row["id"]),
            "username": str(share_row["username"]),
            "role": role,
        },
        "dataset": {
            "id": ds_id,
            "name": str(dataset.get("name") or "Shared dataset"),
            "status": str(dataset.get("status") or "active"),
        },
    }


@app.get("/share/{dataset_id}/dataset")
def share_dataset_info(
    dataset_id: str,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """Returns role-scoped dataset metadata (testers see classes & model; labelers also see images & boxes)."""
    claims, db = require_share_access(dataset_id, credentials, ("tester", "labeler"))
    ds_id = validate_dataset_id(dataset_id)
    role = str(claims["r"])

    dataset = next(
        (d for d in db["datasets"] if isinstance(d, dict) and str(d.get("id") or "").lower() == ds_id),
        None,
    )
    if dataset is None:
        raise HTTPException(status_code=404, detail="Dataset not found")

    classes = sorted(
        [c for c in db["classes"] if isinstance(c, dict) and str(c.get("dataset_id") or "").lower() == ds_id],
        key=lambda c: int(c.get("idx", 0)) if isinstance(c.get("idx"), (int, float)) else 0,
    )
    train_status = get_train_status_payload(ds_id)

    payload: dict[str, Any] = {
        "ok": True,
        "role": role,
        "username": str(claims["u"]),
        "gpu": train_status["gpu"],
        "cuda_available": train_status["cuda_available"],
        "drive_mounted": DRIVE_MOUNTED,
        "dataset": {
            "id": ds_id,
            "name": str(dataset.get("name") or "Shared dataset"),
            "status": str(dataset.get("status") or "active"),
            "name_prefix": str(dataset.get("name_prefix") or "image"),
            "next_number": int(dataset.get("next_number") or 1),
            "number_pad": int(dataset.get("number_pad") or 0),
        },
        "classes": [
            {
                "id": str(c.get("id") or ""),
                "dataset_id": ds_id,
                "name": str(c.get("name") or ""),
                "idx": int(c.get("idx", i)),
                "color": str(c.get("color") or "#ff5a5f"),
            }
            for i, c in enumerate(classes)
        ],
        "model": train_status["model"],
    }

    if role == "labeler":
        images = sorted(
            [img for img in db["images"] if isinstance(img, dict) and str(img.get("dataset_id") or "").lower() == ds_id],
            key=lambda img: int(img.get("number", 0)) if isinstance(img.get("number"), (int, float)) else 0,
        )
        img_ids = {str(img.get("id") or "") for img in images}
        annotations = [
            a for a in db["annotations"] if isinstance(a, dict) and str(a.get("image_id") or "") in img_ids
        ]
        payload["images"] = images
        payload["annotations"] = annotations

    return payload


@app.get("/share/{dataset_id}/model")
def share_get_model(
    dataset_id: str,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> FileResponse:
    """Streams the trained best.onnx model (from local SSD cache when on Drive) for authorized Testers and Labelers."""
    require_share_access(dataset_id, credentials, ("tester", "labeler"))
    ds_id = validate_dataset_id(dataset_id)
    target = safe_resolve("models", f"{ds_id}/best.onnx")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="No trained model found for this dataset yet")
    served = warm_local_ssd_copy(target)
    return FileResponse(served, filename="best.onnx")


@app.get("/share/{dataset_id}/file/{file_path:path}")
def share_get_image_file(
    dataset_id: str,
    file_path: str,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> FileResponse:
    """Streams an image or thumbnail strictly within this dataset's inputs/ folder (Labelers only)."""
    require_share_access(dataset_id, credentials, ("labeler",))
    ds_id = validate_dataset_id(dataset_id)
    cleaned = file_path.strip().lstrip("/").replace("\\", "/")
    if not cleaned.lower().startswith(f"{ds_id}/"):
        raise HTTPException(status_code=403, detail="File does not belong to this dataset")
    ds_base = safe_resolve("inputs", ds_id)
    target = safe_resolve("inputs", cleaned)
    if not target.is_relative_to(ds_base):
        raise HTTPException(status_code=403, detail="Path escapes dataset directory")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(target, filename=target.name)


@app.post("/share/{dataset_id}/upload")
async def share_upload_image(
    dataset_id: str,
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """Uploads an image + optional thumbnail into the shared dataset and registers it in supabox.json (Labelers only)."""
    claims, _ = require_share_access(dataset_id, credentials, ("labeler",))
    ds_id = validate_dataset_id(dataset_id)
    _RATE_LIMITER.check(
        f"upload-min:{claims['sub']}",
        limit=30,
        window_seconds=60,
        detail="Upload limit reached (30 images/min). Pause briefly before uploading more.",
    )
    _RATE_LIMITER.check(
        f"upload-hr:{claims['sub']}",
        limit=200,
        window_seconds=3600,
        detail="Hourly guest upload limit reached (200 images/hour).",
    )

    form = await request.form()
    upload = form.get("file")
    if upload is None or not hasattr(upload, "read"):
        raise HTTPException(status_code=422, detail="file is required")

    raw_bytes = await upload.read()
    if len(raw_bytes) == 0:
        raise HTTPException(status_code=422, detail="Empty image upload")
    if len(raw_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Image exceeds 25 MB limit")

    try:
        width = max(1, min(20000, int(form.get("width") or 1)))
        height = max(1, min(20000, int(form.get("height") or 1)))
    except (TypeError, ValueError):
        width, height = 1, 1

    thumb = form.get("thumb")
    thumb_bytes = await thumb.read() if (thumb is not None and hasattr(thumb, "read")) else None

    with _DB_LOCK:
        db = load_drive_db()
        dataset = next(
            (d for d in db["datasets"] if isinstance(d, dict) and str(d.get("id") or "").lower() == ds_id),
            None,
        )
        if dataset is None:
            raise HTTPException(status_code=404, detail="Dataset not found")

        prefix = str(dataset.get("name_prefix") or "image")
        pad = max(0, int(dataset.get("number_pad") or 0))
        num = max(1, int(dataset.get("next_number") or 1))
        existing_names = {
            str(i.get("name") or "")
            for i in db["images"]
            if isinstance(i, dict) and str(i.get("dataset_id") or "").lower() == ds_id
        }
        while True:
            num_str = str(num).zfill(pad) if pad > 0 else str(num)
            name = f"{prefix}_{num_str}"
            if name not in existing_names:
                break
            num += 1

        rel_path = f"{ds_id}/{name}.jpg"
        thumb_rel = f"{ds_id}/_thumbs/{name}.jpg"
        dest = safe_resolve("inputs", rel_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw_bytes)

        if thumb_bytes:
            thumb_dest = safe_resolve("inputs", thumb_rel)
            thumb_dest.parent.mkdir(parents=True, exist_ok=True)
            thumb_dest.write_bytes(thumb_bytes)

        dataset["next_number"] = num + 1
        img_row = {
            "id": str(uuid.uuid4()),
            "dataset_id": ds_id,
            "name": name,
            "number": num,
            "storage_path": rel_path,
            "width": width,
            "height": height,
            "bytes": len(raw_bytes),
            "status": "unlabeled",
            "labeled_by": None,
            "labeled_at": None,
            "uploaded_by": f"guest:{claims['u']}",
            "created_at": iso_now(),
        }
        db["images"].append(img_row)
        save_drive_db(db)

    return {"ok": True, "image": img_row}


@app.post("/share/{dataset_id}/classes")
async def share_add_class(
    dataset_id: str,
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """Adds a new class to the shared dataset (Labelers only)."""
    claims, _ = require_share_access(dataset_id, credentials, ("labeler",))
    ds_id = validate_dataset_id(dataset_id)
    _RATE_LIMITER.check(
        f"class-add:{claims['sub']}",
        limit=15,
        window_seconds=600,
        detail="Too many classes added recently. Please wait a few minutes.",
    )

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object")

    name = str(body.get("name") or "").strip()
    color = str(body.get("color") or "#ff5a5f").strip()
    if not name or len(name) > 64:
        raise HTTPException(status_code=422, detail="Class name must be 1 to 64 characters")
    if not HEX_COLOR_RE.match(color):
        color = "#ff5a5f"

    with _DB_LOCK:
        db = load_drive_db()
        ds_classes = [
            c for c in db["classes"] if isinstance(c, dict) and str(c.get("dataset_id") or "").lower() == ds_id
        ]
        if len(ds_classes) >= 100:
            raise HTTPException(status_code=422, detail="Dataset reached the 100-class limit")
        if any(str(c.get("name") or "").strip().lower() == name.lower() for c in ds_classes):
            raise HTTPException(status_code=409, detail=f'Class "{name}" already exists')
        next_idx = max((int(c.get("idx", -1)) for c in ds_classes), default=-1) + 1
        cls_row = {
            "id": str(uuid.uuid4()),
            "dataset_id": ds_id,
            "name": name,
            "idx": next_idx,
            "color": color,
            "created_at": iso_now(),
        }
        db["classes"].append(cls_row)
        save_drive_db(db)

    return {"ok": True, "class": cls_row}


@app.post("/share/{dataset_id}/annotations")
async def share_save_annotations(
    dataset_id: str,
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """Saves bounding boxes and/or status for an image in the shared dataset (Labelers only)."""
    claims, _ = require_share_access(dataset_id, credentials, ("labeler",))
    ds_id = validate_dataset_id(dataset_id)
    _RATE_LIMITER.check(
        f"ann-save:{claims['sub']}",
        limit=120,
        window_seconds=60,
        detail="Too many rapid saves. Please slow down briefly.",
    )

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object")

    image_id = str(body.get("image_id") or "").strip()
    if not UUID_RE.match(image_id):
        raise HTTPException(status_code=422, detail="Valid image_id is required")

    with _DB_LOCK:
        db = load_drive_db()
        img_row = next(
            (
                i
                for i in db["images"]
                if isinstance(i, dict)
                and str(i.get("id") or "") == image_id
                and str(i.get("dataset_id") or "").lower() == ds_id
            ),
            None,
        )
        if img_row is None:
            raise HTTPException(status_code=404, detail="Image not found in this dataset")

        valid_class_ids = {
            str(c.get("id") or "")
            for c in db["classes"]
            if isinstance(c, dict) and str(c.get("dataset_id") or "").lower() == ds_id
        }

        if "boxes" in body:
            raw_boxes = body.get("boxes")
            if not isinstance(raw_boxes, list):
                raise HTTPException(status_code=422, detail="boxes must be a list")
            cleaned_boxes: list[dict[str, Any]] = []
            now_iso = iso_now()
            for b in raw_boxes:
                if not isinstance(b, dict):
                    continue
                cid = str(b.get("class_id") or b.get("classId") or "")
                if cid not in valid_class_ids:
                    raise HTTPException(status_code=422, detail="Invalid class_id for this dataset")
                try:
                    x = float(b["x"])
                    y = float(b["y"])
                    w = float(b["w"])
                    h = float(b["h"])
                except (KeyError, TypeError, ValueError):
                    raise HTTPException(status_code=422, detail="Invalid box coordinates")
                if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 and 0.0 < w <= 1.0 and 0.0 < h <= 1.0):
                    raise HTTPException(status_code=422, detail="Box coordinates out of range")
                bid = str(b.get("id") or "")
                cleaned_boxes.append(
                    {
                        "id": bid if UUID_RE.match(bid) else str(uuid.uuid4()),
                        "image_id": image_id,
                        "class_id": cid,
                        "x": x,
                        "y": y,
                        "w": w,
                        "h": h,
                        "created_by": f"guest:{claims['u']}",
                        "created_at": now_iso,
                    }
                )
            db["annotations"] = [
                a for a in db["annotations"] if not (isinstance(a, dict) and str(a.get("image_id") or "") == image_id)
            ]
            db["annotations"].extend(cleaned_boxes)
            if cleaned_boxes and img_row.get("status") == "unlabeled":
                img_row["status"] = "in_progress"

        if "status" in body and body["status"] is not None:
            status = str(body["status"])
            if status not in VALID_IMAGE_STATUSES:
                raise HTTPException(status_code=422, detail="Invalid image status")
            img_row["status"] = status
            if status in ("done", "skipped"):
                img_row["labeled_by"] = f"guest:{claims['u']}"
                img_row["labeled_at"] = iso_now()
            elif status == "unlabeled":
                img_row["labeled_by"] = None
                img_row["labeled_at"] = None

        save_drive_db(db)

    return {"ok": True, "image": img_row}


# ---------------------------------------------------------------------------
# Cloudflare Tunnel launcher (for direct CLI or Colab script execution)
# ---------------------------------------------------------------------------

def start_server_and_tunnel(port: int = 8000) -> None:
    import uvicorn

    server_thread = threading.Thread(
        target=lambda: uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning"),
        daemon=True,
    )
    server_thread.start()
    time.sleep(1.5)

    cloudflared = shutil.which("cloudflared") or "/usr/local/bin/cloudflared"
    if not Path(cloudflared).exists():
        print("cloudflared not found on PATH. Install it or run colab_worker.ipynb.")
        print(f"Local URL : http://127.0.0.1:{port}")
        print(f"API Token : {API_TOKEN}")
        server_thread.join()
        return

    proc = subprocess.Popen(
        [cloudflared, "tunnel", "--url", f"http://localhost:{port}", "--no-autoupdate"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    url_re = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")
    printed = False
    assert proc.stdout is not None
    try:
        for line in proc.stdout:
            match = url_re.search(line)
            if match and not printed:
                public_url = match.group(0)
                printed = True
                gpu_name, _ = gpu_info()
                bar = "=" * 72
                print(f"\n{bar}")
                print("  SUPABOX COLAB WORKER IS ONLINE")
                print(bar)
                print(f"  Colab Worker URL : {public_url}")
                print(f"  API Token        : {API_TOKEN}")
                print(f"  Storage Root     : {STORAGE_ROOT}")
                print(f"  Compute Device   : {gpu_name}")
                print(bar)
                print("  Paste the URL and API Token into Supabox -> Admin -> Colab Compute.")
                print("  Keep this cell running while using Supabox.\n")
                sys.stdout.flush()
    except KeyboardInterrupt:
        proc.terminate()


if __name__ == "__main__":
    start_server_and_tunnel(port=int(os.environ.get("PORT", "8000")))
