# /// script
# requires-python = ">=3.12"
# dependencies = ["torch", "numpy", "typer"]
"""Train and independently evaluate the IG-BODY 95-point model."""
from __future__ import annotations

import hashlib
import json
import math
import random
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor, nn
from torch.nn import functional as F
from torch.utils.data import DataLoader, TensorDataset
import typer


@dataclass(frozen=True, slots=True)
class Config:
    dataset: Path
    out: Path
    epochs: int = 100
    batch: int = 16
    seed: int = 95
    device: str = "cpu"
    limit: int = 0
    checkpoint: str = ""


@dataclass(frozen=True, slots=True)
class Data:
    images: Tensor
    joints: Tensor
    contour: Tensor
    visibility: Tensor
    person_score: Tensor
    split: np.ndarray
    ids: np.ndarray


class BodyCNN(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        blocks: list[nn.Module] = []
        for before, after in ((3, 16), (16, 32), (32, 48), (48, 64)):
            blocks.extend((nn.Conv2d(before, after, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2)))
        self.features = nn.Sequential(*blocks, nn.AdaptiveAvgPool2d((12, 8)))
        self.coordinates = nn.Linear(64 * 12 * 8, 95 * 2)
        self.visibility = nn.Linear(64 * 12 * 8, 95)
        self.score = nn.Linear(64 * 12 * 8, 1)

    def forward(self, images: Tensor) -> tuple[Tensor, Tensor, Tensor]:
        features = self.features(images).flatten(1)
        return (self.coordinates(features).reshape(-1, 95, 2).sigmoid(),
                self.visibility(features).sigmoid(), self.score(features).sigmoid().squeeze(1))


def load_dataset(path: Path) -> Data:
    with np.load(path, allow_pickle=False) as arrays:
        values = {key: arrays[key] for key in ("images", "joints", "contour", "visibility", "person_score", "split", "ids")}
    n = len(values["images"])
    if values["images"].shape != (n, 3, 384, 256) or values["images"].dtype != np.float32:
        raise ValueError("images must be float32 [N,3,384,256]")
    if values["joints"].shape != (n, 23, 2) or values["contour"].shape != (n, 72, 2):
        raise ValueError("joints/contour shape mismatch")
    if values["visibility"].shape != (n, 95) or values["person_score"].shape != (n,):
        raise ValueError("visibility/person_score shape mismatch")
    if values["split"].shape != (n,) or not np.isin(values["split"], (0, 1, 2)).all():
        raise ValueError("split must contain only train/val/test")
    if len(set(values["ids"].tolist())) != n:
        raise ValueError("ids must be unique")
    for key in ("joints", "contour"):
        mask = values["visibility"][:, :23] > 0 if key == "joints" else values["visibility"][:, 23:] > 0
        selected = values[key][np.where(mask)]
        if not np.isfinite(selected).all() or not ((selected >= 0) & (selected <= 1)).all():
            raise ValueError(f"visible {key} must be finite and inside 0..1")
    return Data(torch.from_numpy(values["images"]), torch.from_numpy(values["joints"]), torch.from_numpy(values["contour"]),
                torch.from_numpy(values["visibility"]), torch.from_numpy(values["person_score"]),
                torch.from_numpy(values["split"].astype(np.int64)), values["ids"])


def masked_coordinate_loss(prediction: Tensor, target: Tensor, visibility: Tensor) -> Tensor:
    mask = visibility > 0
    selected = prediction[mask]
    if selected.numel() == 0:
        return selected.sum()
    return F.smooth_l1_loss(selected, target[mask], beta=1.0, reduction="mean")


def train_mean_shape(data: Data) -> tuple[Tensor, Tensor]:
    mask = (data.split == 0).unsqueeze(-1).unsqueeze(-1) & (data.visibility > 0).unsqueeze(-1)
    points = torch.cat((data.joints, data.contour), dim=1)
    counts = mask.sum(dim=0)
    mean = (points * mask).sum(dim=0) / counts.clamp_min(1)
    return torch.where(counts > 0, mean, 0.5), counts


def distance_metrics(prediction: Tensor, target: Tensor, visibility: Tensor) -> dict[str, Any]:
    mask = visibility > 0
    delta = prediction[mask].double() - target[mask].double()
    distances = torch.linalg.vector_norm(delta, dim=-1) / math.sqrt(2)
    return {"mean_distance": float(distances.mean()) if len(distances) else None, "visible_points": len(distances)}


def make_loader(data: Data, split: int, config: Config) -> DataLoader:
    indices = np.flatnonzero(data.split == split)
    if config.limit:
        indices = indices[:config.limit]
    dataset = TensorDataset(data.images[indices], data.joints[indices], data.contour[indices], data.visibility[indices], data.person_score[indices])
    return DataLoader(dataset, batch_size=config.batch, shuffle=split == 0,
                      generator=torch.Generator().manual_seed(config.seed), num_workers=0)


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(4)
    torch.use_deterministic_algorithms(True)


def evaluate(model: nn.Module, loader: DataLoader, baseline: Tensor | None = None) -> dict[str, Any]:
    model.eval()
    device = next(model.parameters()).device
    predictions, targets, visibilities = [], [], []
    with torch.inference_mode():
        for images, joints, contour, visibility, _score in loader:
            coordinates, _, _ = model(images.to(device))
            predictions.append(coordinates.cpu())
            targets.append(torch.cat((joints, contour), dim=1))
            visibilities.append(visibility)
    prediction, target, visibility = torch.cat(predictions), torch.cat(targets), torch.cat(visibilities)
    result = {"model": distance_metrics(prediction, target, visibility)}
    if baseline is not None:
        result["baseline"] = distance_metrics(baseline.expand_as(target), target, visibility)
    result["predictions"] = prediction
    result["targets"] = target
    result["visibility"] = visibility
    return result


def run_training(config: Config) -> dict[str, Any]:
    if config.device != "cpu":
        raise ValueError("this verified path supports only --device cpu")
    if config.epochs < 1 or config.batch < 1 or config.limit < 0:
        raise ValueError("epochs/batch must be positive and limit non-negative")
    set_seed(config.seed)
    data = load_dataset(config.dataset)
    config.out.mkdir(parents=True, exist_ok=False)
    train_loader, val_loader = (make_loader(data, split, config) for split in (0, 1))
    baseline, counts = train_mean_shape(data)
    model = BodyCNN()
    optimizer = torch.optim.Adam(model.parameters(), lr=1e-3)
    best = math.inf
    history = []
    for epoch in range(1, config.epochs + 1):
        model.train()
        losses = []
        for images, joints, contour, visibility, score in train_loader:
            optimizer.zero_grad(set_to_none=True)
            coordinates, visible_prediction, score_prediction = model(images)
            target = torch.cat((joints, contour), dim=1)
            loss = masked_coordinate_loss(coordinates, target, visibility)
            loss += F.binary_cross_entropy(visible_prediction, visibility) + F.binary_cross_entropy(score_prediction, score)
            if not torch.isfinite(loss):
                raise FloatingPointError("non-finite training loss")
            loss.backward()
            optimizer.step()
            losses.append(float(loss.detach()))
        validation = evaluate(model, val_loader, baseline)
        score = validation["model"]["mean_distance"]
        history.append({"epoch": epoch, "train_loss": sum(losses) / max(1, len(losses)), "val": validation["model"]})
        if score < best:
            best = score
            torch.save({"state_dict": model.state_dict(), "epoch": epoch, "baseline": baseline, "baseline_counts": counts}, config.out / "best.pt")
    best_state = torch.load(config.out / "best.pt", map_location="cpu", weights_only=True)
    model.load_state_dict(best_state["state_dict"])
    test = evaluate(model, make_loader(data, 2, config), baseline)
    np.savez_compressed(config.out / "test_predictions.npz", predictions=test["predictions"].numpy(), targets=test["targets"].numpy(),
                        visibility=test["visibility"].numpy(), ids=data.ids[:len(test["predictions"])])
    metrics = {"config": {**asdict(config), "dataset": str(config.dataset), "out": str(config.out)},
               "dataset_sha256": hashlib.sha256(config.dataset.read_bytes()).hexdigest(), "history": history,
               "test": {"model": test["model"], "baseline": test["baseline"]}}
    (config.out / "metrics.json").write_text(json.dumps(metrics, indent=2))
    return metrics


def run_inference(config: Config) -> dict[str, Any]:
    if not config.checkpoint:
        raise ValueError("--checkpoint is required for inference")
    checkpoint_path = Path(config.checkpoint)
    data = load_dataset(config.dataset)
    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    model = BodyCNN()
    model.load_state_dict(checkpoint["state_dict"])
    result = evaluate(model, make_loader(data, 2, config), checkpoint["baseline"])
    reference = np.load(checkpoint_path.parent / "test_predictions.npz", allow_pickle=False)["predictions"]
    maximum = float(np.max(np.abs(result["predictions"].numpy() - reference)))
    if maximum > 1e-6:
        raise ValueError(f"independent inference mismatch: {maximum}")
    config.out.mkdir(parents=True, exist_ok=True)
    report = {"checkpoint": config.checkpoint, "max_abs_error": maximum,
              "test": {"model": result["model"], "baseline": result["baseline"]}}
    (config.out / "independent-inference.json").write_text(json.dumps(report, indent=2))
    return report


def main(dataset: Path, out: Path, epochs: int = 100, batch: int = 16, seed: int = 95,
         device: str = "cpu", limit: int = 0, checkpoint: str = "") -> None:
    config = Config(dataset=dataset, out=out, epochs=epochs, batch=batch, seed=seed, device=device, limit=limit, checkpoint=checkpoint)
    result = run_inference(config) if config.checkpoint else run_training(config)
    print(json.dumps(result, default=lambda value: None, ensure_ascii=False)[:1600])


if __name__ == "__main__":
    typer.run(main)
