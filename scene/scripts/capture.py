"""只读采集两条合成评论的封版推理，供 scene 离线回放。"""

import json
import math
import sys
from contextlib import ExitStack
from pathlib import Path
from typing import TypedDict

import numpy as np
import torch

SCENE = Path(__file__).resolve().parents[1]
ROOT = SCENE.parent
sys.path.insert(0, str(ROOT / "code/src"))

from laya.train import encode_state

from calibration import apply_temperature
from fusion import (
    FusedBaseline,
    baseline_prob_positive,
    fuse_probs,
    load_fused_baseline,
)
from modeling import REVISION, snapshot_dir
from predict import (
    enable_offline,
    load_run,
    predict_with_fallback_timed,
    resolve_inference_options,
)
from prompting import QUESTION_CURRENT, QUESTION_CURRENT_REVERSED, positive_column

TEXTS = ["房间干净", "房间不干净"]


class Options(TypedDict):
    temperature: float
    head_max_len: int
    max_len: int
    option_order: str
    decision_threshold: float
    fusion: FusedBaseline


def record(agent, text: str, options: Options, weights: list[float], bias: float):
    """双顺序合批。只对第一行（正向在前）取正向选项标记处的层响应。"""
    model = agent.model
    columns = [
        positive_column(q) for q in (QUESTION_CURRENT, QUESTION_CURRENT_REVERSED)
    ]
    states: list[torch.Tensor] = []
    scorer_inputs: list[torch.Tensor] = []
    logits: list[torch.Tensor] = []
    marker = 0

    def locate_marker(module, args):
        nonlocal marker
        # train.compute_logits 的第三个位置参数是 marker_pos。
        marker = int(args[2][0, columns[0]].item())

    def read_layer(module, args, output):
        states.append(output[0, marker].detach().clone())

    def read_score(module, args, output):
        scorer_inputs.append(args[0][0, columns[0]].detach())
        logits.append(output[:, :2, 0].detach())

    with ExitStack() as hooks:
        hooks.callback(model.register_forward_pre_hook(locate_marker).remove)
        for layer in (*model.encoder.layers, *model.head.layers):
            hooks.callback(layer.register_forward_hook(read_layer).remove)
        hooks.callback(model.scorer[-1].register_forward_hook(read_score).remove)
        probs, labels, _, _ = predict_with_fallback_timed(agent, [text], **options)

    if (
        len(logits) != 1
        or len(model.encoder.layers) != 22
        or len(states) != 24
        or logits[0].shape != (2, 2)
    ):
        raise ValueError("模型结构或双顺序合批方式与回放不一致")
    layers = torch.stack(states).float().square().mean(dim=1).sqrt().tolist()
    inputs = scorer_inputs[0].tolist()
    scores = logits[0].float().cpu().numpy()
    score = float(scores[0, columns[0]])
    if not math.isclose(math.sumprod(inputs, weights) + bias, score, abs_tol=1e-5):
        raise ValueError("显微镜点积未能复现正向选项分数")

    order_probs = apply_temperature(scores, options["temperature"])
    orders = [float(order_probs[row, col]) for row, col in enumerate(columns)]
    laya = sum(orders) / 2
    fusion = options["fusion"]
    threshold = fusion.config.confidence_threshold
    if threshold is None:
        raise ValueError("未配置低置信度回退阈值")
    baseline = baseline_prob_positive(fusion.pipeline, [text])
    # 从采集的原始分数重建最终结果，避免把错位的选项解释成正向。
    reconstructed = fuse_probs(
        np.array([[laya, 1 - laya]]),
        baseline,
        fusion.config,
        calibrator=fusion.calibrator,
    )
    if not math.isclose(float(reconstructed[0, 0]), float(probs[0, 0]), abs_tol=1e-7):
        raise ValueError("回放与封版输出不一致")
    return {
        "text": text,
        "tokenIds": encode_state(agent.tok, text, options["max_len"]),
        "layers": layers,
        "inputs": inputs,
        "score": score,
        # 按选项语义保存，而不是按槽位；第二次前向的第 0 列是负向。
        "logits": [
            {"positive": float(scores[i, col]), "negative": float(scores[i, 1 - col])}
            for i, col in enumerate(columns)
        ],
        "orders": orders,
        "laya": laya,
        "baseline": float(baseline[0]),
        "fallback": max(laya, 1 - laya) < threshold,
        "positive": float(probs[0, 0]),
        "label": int(labels[0]),
    }


def main():
    enable_offline()
    agent, config, temperature, _ = load_run(
        snapshot_dir(ROOT / "artifacts/hf_cache"), ROOT / "artifacts/final/laya", "cpu"
    )
    fusion = load_fused_baseline(config, ROOT)
    order, threshold = resolve_inference_options(config)
    if (
        config["revision"] != REVISION
        or order != "average_current_reversed"
        or fusion is None
        or fusion.config.method != "confidence_fallback"
        or fusion.calibrator is None
    ):
        raise ValueError("需要当前封版的双顺序、低置信度回退与保序校准")
    options = Options(
        temperature=temperature,
        head_max_len=config["head_max_len"],
        max_len=config["max_len"],
        option_order=order,
        decision_threshold=threshold,
        fusion=fusion,
    )
    if not isinstance(agent.model, torch.nn.Module):
        raise TypeError("需要本地 PyTorch 模型")
    params = dict(agent.model.named_parameters())
    counts = config["param_counts"]
    encoder_size = sum(
        p.numel() for name, p in params.items() if name.startswith("encoder.")
    )
    head_size = sum(p.numel() for p in params.values()) - encoder_size
    if (encoder_size, head_size) != (
        counts["frozen_params"],
        counts["trainable_params"],
    ):
        raise ValueError("参数规模与封版配置不一致")
    vocab, width = params["encoder.embeddings.tok_embeddings.weight"].shape
    weights = params["scorer.3.weight"][0].detach().tolist()
    bias = params["scorer.3.bias"].item()
    if width != 768 or len(weights) != width:
        raise ValueError("评分器维度与显微镜不一致")
    runs = [record(agent, text, options, weights, bias) for text in TEXTS]
    # 卸下采集钩子后再跑原始路径，标签和最终概率应完全一致。
    probs, labels, _, _ = predict_with_fallback_timed(agent, TEXTS, **options)
    # 最后校准可能把不同概率映射到同一个值，因此另外核对回退前的均值。
    laya, _, _, _ = predict_with_fallback_timed(
        agent,
        TEXTS,
        temperature,
        options["head_max_len"],
        options["max_len"],
        option_order=order,
    )
    for i, run in enumerate(runs):
        if not math.isclose(run["laya"], laya[i, 0], abs_tol=1e-7):
            raise ValueError("双顺序均值与回退前的原始输出不一致")
        if run["label"] != labels[i] or run["positive"] != probs[i, 0]:
            raise ValueError("采集改变了推理输出")
        print(run["text"], "P(+) =", run["positive"], "fallback =", run["fallback"])

    replay = {
        "revision": REVISION,
        "frozen": encoder_size,
        "trainable": head_size,
        "vocab": vocab,
        "width": width,
        "threshold": fusion.config.confidence_threshold,
        "temperature": temperature,
        "weights": weights,
        "bias": bias,
        "runs": runs,
    }
    payload = json.dumps(replay, ensure_ascii=False, allow_nan=False)
    path = SCENE / "data/replay.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(payload, encoding="utf-8")


if __name__ == "__main__":
    main()
