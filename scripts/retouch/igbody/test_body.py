from pathlib import Path

import numpy as np
import pytest
import torch
from PIL import Image

from prepare_body import crop_record, load_label, split_of
from train_body import BodyCNN, masked_coordinate_loss, train_mean_shape, Data


def record() -> dict:
    return {
        "id": "synthetic",
        "image_size": [100, 200],
        "person_box": [0.25, 0.1, 0.75, 0.9],
        "joints": [[0.5, 0.5, 1]] * 23,
        "contour": [[0.5, 0.5, 1]] * 72,
    }


def test_crop_record_transforms_box_and_visibility() -> None:
    cropped, joints, contour, visibility, score = crop_record(record(), Image.new("RGB", (100, 200), (180, 40, 40)))
    assert cropped.size == (256, 384)
    assert np.allclose(joints[0], [0.5, 0.5])
    assert np.allclose(contour[0], [0.5, 0.5])
    assert visibility.sum() == 95 and score == 1


def test_label_rejects_bad_point_count(tmp_path: Path) -> None:
    path = tmp_path / "bad.json"
    path.write_text('{"joints": [], "contour": []}')
    with pytest.raises(ValueError, match="joints"):
        load_label(path)


def test_masked_loss_never_reads_hidden_targets() -> None:
    prediction = torch.tensor([[[0.0, 0.0]]])
    target = torch.tensor([[[1e9, 1e9]]])
    visibility = torch.tensor([[0.0]])
    assert masked_coordinate_loss(prediction, target, visibility).item() == 0
    visibility[0, 0] = 1
    assert masked_coordinate_loss(prediction, target, visibility).item() == 1e9


def test_mean_shape_uses_only_training_rows() -> None:
    data = Data(
        images=torch.zeros(2, 3, 384, 256),
        joints=torch.tensor([[[0.0, 0.0]] * 23, [[1.0, 1.0]] * 23]),
        contour=torch.zeros(2, 72, 2),
        visibility=torch.ones(2, 95),
        person_score=torch.ones(2),
        split=torch.tensor([0, 1]),
        ids=np.array(["train", "val"]),
    )
    mean, counts = train_mean_shape(data)
    assert mean[0].tolist() == [0.0, 0.0]
    assert counts[0].item() == 1


def test_model_output_contract() -> None:
    coordinates, visibility, score = BodyCNN()(torch.zeros(1, 3, 384, 256))
    assert coordinates.shape == (1, 95, 2)
    assert visibility.shape == (1, 95)
    assert score.shape == (1,)
    assert split_of("stable-id") in (0, 1, 2)
