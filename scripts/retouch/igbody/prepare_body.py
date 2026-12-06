# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pillow"]
"""Build the IG-BODY NPZ from reviewed final labels; no detector output is consumed."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

BODY = Path(os.environ.get("IMGGEN2_BODY_DATA", os.path.expanduser("~/projects/imggen2-landmark-data/body")))
DATA_ROOT = BODY.parent
WIDTH, HEIGHT = 256, 384
SETS = ("body_soul", "soul2_far")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_label(path: Path) -> dict[str, Any]:
    record = json.loads(path.read_text())
    for key, count in (("joints", 23), ("contour", 72)):
        points = record.get(key)
        if not isinstance(points, list) or len(points) != count:
            raise ValueError(f"{path}: {key} must contain {count} points")
        for point in points:
            if not isinstance(point, list) or len(point) != 3 or not np.isfinite(point).all():
                raise ValueError(f"{path}: invalid {key} point {point}")
            if not 0 <= point[2] <= 1:
                raise ValueError(f"{path}: visibility outside 0..1")
            if point[2] > 0 and not all(0 <= value <= 1 for value in point[:2]):
                raise ValueError(f"{path}: visible coordinate outside 0..1")
    box = record.get("person_box")
    if not isinstance(box, list) or len(box) != 4 or not np.isfinite(box).all():
        raise ValueError(f"{path}: invalid person_box")
    x0, y0, x1, y1 = box
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
        raise ValueError(f"{path}: person_box must be normalized and ordered")
    return record


def crop_record(record: dict[str, Any], image: Image.Image) -> tuple[Image.Image, np.ndarray, np.ndarray, np.ndarray, float]:
    """Crop 1.25 person boxes and map original normalized points into crop coordinates."""
    width, height = image.size
    if list(record.get("image_size", [])) != [width, height]:
        raise ValueError(f"{record['id']}: image_size mismatch")
    x0, y0, x1, y1 = record["person_box"]
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    half_w, half_h = (x1 - x0) * 0.625, (y1 - y0) * 0.625
    left, top = max(0.0, cx - half_w), max(0.0, cy - half_h)
    right, bottom = min(1.0, cx + half_w), min(1.0, cy + half_h)
    crop_w, crop_h = right - left, bottom - top
    pixels = (round(left * width), round(top * height), round(right * width), round(bottom * height))
    cropped = image.crop(pixels).resize((WIDTH, HEIGHT), Image.Resampling.BILINEAR)
    visibility = np.asarray([point[2] for point in [*record["joints"], *record["contour"]]], dtype=np.float32)
    points = np.asarray([point[:2] for point in [*record["joints"], *record["contour"]]], dtype=np.float32)
    points[:, 0] = (points[:, 0] - left) / crop_w
    points[:, 1] = (points[:, 1] - top) / crop_h
    outside = (points[:, 0] < 0) | (points[:, 0] > 1) | (points[:, 1] < 0) | (points[:, 1] > 1)
    visibility[outside] = 0
    return cropped, points[:23], points[23:], visibility, 1.0


def split_of(identifier: str) -> int:
    bucket = hashlib.sha256(identifier.encode()).digest()[0] % 10
    return 0 if bucket < 8 else 1 if bucket == 8 else 2


def prepare() -> dict[str, Any]:
    images, joints, contours, visibilities, scores, splits, ids, items = [], [], [], [], [], [], [], []
    for set_name in SETS:
        for path in sorted((BODY / "labels" / set_name / "final").glob("*.json")):
            if path.name == "manifest.json":
                continue
            record = load_label(path)
            identifier = record["id"]
            image_path = DATA_ROOT / record["image"]
            with Image.open(image_path) as source:
                cropped, joint, contour, visibility, score = crop_record(record, source.convert("RGB"))
            images.append(np.asarray(cropped, dtype=np.float32).transpose(2, 0, 1) / 127.5 - 1)
            joints.append(joint)
            contours.append(contour)
            visibilities.append(visibility)
            scores.append(score)
            split = split_of(identifier)
            splits.append(split)
            ids.append(identifier)
            items.append({"id": identifier, "set": set_name, "label_sha256": sha256(path), "image_sha256": sha256(image_path), "split": split})
    if len(ids) < 245 or len(set(ids)) != len(ids):
        raise ValueError(f"expected at least 245 unique final labels, got {len(ids)}")
    dataset = BODY / "data" / "dataset_v1.npz"
    dataset.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(dataset, images=np.asarray(images, dtype=np.float32), joints=np.asarray(joints, dtype=np.float32),
                        contour=np.asarray(contours, dtype=np.float32), visibility=np.asarray(visibilities, dtype=np.float32),
                        person_score=np.asarray(scores, dtype=np.float32), split=np.asarray(splits, dtype=np.int64), ids=np.asarray(ids))
    manifest = {
        "contract": "ig-body-v1", "count": len(ids), "input": {"width": WIDTH, "height": HEIGHT, "normalization": "RGB/127.5-1", "crop": "person_box*1.25"},
        "split": "sha256(id)[0] % 10: 0..7 train, 8 val, 9 test; no identity-group metadata is available",
        "counts": {name: splits.count(index) for name, index in (("train", 0), ("val", 1), ("test", 2))},
        "dataset_sha256": sha256(dataset), "items": items,
    }
    (dataset.parent / "manifest_v1.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n")
    return manifest


if __name__ == "__main__":
    print(json.dumps(prepare(), ensure_ascii=False)[:1200])
