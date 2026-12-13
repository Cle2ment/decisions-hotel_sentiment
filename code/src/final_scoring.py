"""最终测试现场评分纯函数层（可视化前端 ``POST /api/runs/{run_id}/score``）。

现场流程：最终测试时先发测试集 → 前端跑预测得到运行产物；再发答案文件 →
前端把答案上传到本评分接口，对**该次已成功运行**的产物就地评分。

边界（与 visualization/server.py 的只读边界一致）：

- 只读取该运行目录的 ``input.csv`` 与 ``output.csv``；不接受客户端路径、
  不重新推理、**不写任何运行产物、不持久化答案内容与评分结果**。
- 指标口径与 CLI 评分（``submission_io.score_submission``）一致：由已提交的
  ``pred_label``/``confidence`` 经 ``submission_io.prob_positive_from_pred_conf``
  还原正类概率，全部指标来自 ``metrics.compute_metrics``（Accuracy、
  Macro-F1、两类召回率、15 等宽箱 ECE、单条耗时 mean/median/P95）。
- 答案 CSV：UTF-8 / UTF-8-BOM（JSON 文本中以 ``\\ufeff`` 开头亦可），必需
  ``id,label`` 两列，列顺序任意，允许样例答案中的额外列（review/label_text/
  category/difficulty 等）。
- ID 按原字符串匹配：不修剪空白、不转换数字（前导零保留）；答案 ID 的
  空/重复/缺失/多余与非 0/1 标签明确报错。错误信息只含行号/ID/取值，
  **不携带评论原文**。
- 错例列表（预测与答案不符的样本）按输入行序输出，``has_negation``/
  ``has_contrast`` 来自 ``analysis.mark_negation``/``mark_contrast``——
  是透明字符串**启发式候选标记**（非人工标注），由前端说明口径。

异常与 HTTP 映射（由路由层转状态码）：

- ``RunNotFoundError`` → 404：运行不存在（目录或 ``run_state.json`` 缺失）；
- ``RunNotSuccessError`` → 409：运行状态非 ``success``；
- ``AnswerDataError`` → 400：答案数据不合规；
- ``RunArtifactError`` → 500：运行产物缺失/损坏（可读报错）。
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
from collections.abc import Sequence
from pathlib import Path

from analysis import mark_contrast, mark_negation
from metrics import compute_metrics
from submission_io import CSV_ENCODING, SUBMISSION_COLUMNS, prob_positive_from_pred_conf

#: 答案 CSV 必需列（顺序任意，允许额外列）。
ANSWER_REQUIRED_COLUMNS = ("id", "label")

#: 运行输入 CSV 必需列（与上传校验 parse_csv_text 同口径）。
INPUT_REQUIRED_COLUMNS = ("id", "review")

#: 错例/差异列表中最多直接展示的 ID 数（超出部分以计数概括）。
MAX_IDS_IN_ERROR = 8


class ScoreError(Exception):
    """评分失败基类：``message`` 为可读中文，``status`` 为 HTTP 状态码。"""

    status = 500


class RunNotFoundError(ScoreError):
    """运行不存在（目录或 run_state.json 缺失）。"""

    status = 404


class RunNotSuccessError(ScoreError):
    """运行状态非 success，不允许评分。"""

    status = 409


class AnswerDataError(ScoreError):
    """答案数据不合规（缺列/空行/重复或缺失/多余 ID/非 0-1 标签等）。"""

    status = 400


class RunArtifactError(ScoreError):
    """运行产物缺失或损坏（input.csv / output.csv / run_state.json 不可用）。"""

    status = 500


# --- CSV 文本解析（字符串逐字保留，不走 pandas） ------------------------------------


def parse_csv_text_rows(text: str) -> tuple[list[str], list[dict[str, str]]]:
    """把 CSV 文本解析为 (表头, 行 dict 列表)，单元格保留原字符串。

    兼容 UTF-8-BOM（首单元格 ``\\ufeff`` 剥离）；表头单元格统一小写做列名
    匹配（与 server.parse_csv_text 同口径）；完全空行跳过。重复列名、
    csv 结构错误抛 ``ValueError``，由调用方按数据来源包装成对应异常。
    """
    try:
        parsed = [r for r in csv.reader(io.StringIO(text)) if any(c.strip() for c in r)]
    except csv.Error as exc:
        raise ValueError(f"CSV 结构无法解析：{exc}") from exc
    if not parsed:
        raise ValueError("CSV 内容为空：没有表头也没有数据行")
    header = [cell.strip().lstrip("\ufeff").lower() for cell in parsed[0]]
    duplicates = sorted({name for name in header if header.count(name) > 1})
    if duplicates:
        raise ValueError(f"CSV 表头存在重复列名：{duplicates}")
    rows: list[dict[str, str]] = []
    for cells in parsed[1:]:
        row = {}
        for i, name in enumerate(header):
            row[name] = cells[i] if i < len(cells) else ""
        rows.append(row)
    return header, rows


def parse_answer_labels(content: str) -> dict[str, int]:
    """解析答案 CSV 文本 → ``{id: label}``（原字符串 ID，label 为 0/1 int）。

    校验：必需 ``id,label`` 列（顺序任意、允许额外列）；id 非空且唯一；
    label 去首尾空白后必须恰为 ``0`` 或 ``1``。违规抛 ``AnswerDataError``；
    错误信息只含行号/ID/取值，不携带评论原文。
    """
    try:
        header, rows = parse_csv_text_rows(content)
    except ValueError as exc:
        raise AnswerDataError(f"答案 CSV 不合规：{exc}") from exc
    missing = [c for c in ANSWER_REQUIRED_COLUMNS if c not in header]
    if missing:
        raise AnswerDataError(
            f"答案 CSV 缺少必需列 {missing}，需要 id,label 两列"
            "（列顺序任意，允许额外列），实际表头："
            f"{header!r}"
        )
    labels: dict[str, int] = {}
    for lineno, row in enumerate(rows, start=2):  # 第 1 行是表头
        id_cell = row["id"]
        if not id_cell.strip():
            raise AnswerDataError(f"答案第 {lineno} 行 id 为空")
        label_cell = row["label"].strip()
        if label_cell not in ("0", "1"):
            raise AnswerDataError(
                f"答案第 {lineno} 行 label 只能为 0/1，得到 {label_cell!r}"
                f"（id={id_cell!r}）"
            )
        if id_cell in labels:
            raise AnswerDataError(f"答案存在重复 id：{id_cell!r}")
        labels[id_cell] = int(label_cell)
    if not labels:
        raise AnswerDataError("答案 CSV 只有表头，没有数据行")
    return labels


# --- 运行产物读取与严格校验 ---------------------------------------------------------


def _load_run_state(run_dir: Path) -> dict:
    state_path = run_dir / "run_state.json"
    if not run_dir.is_dir() or not state_path.is_file():
        raise RunNotFoundError(f"运行不存在：{run_dir.name}")
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RunArtifactError(
            f"运行 {run_dir.name} 的 run_state.json 无法读取：{exc}"
        ) from exc
    if not isinstance(state, dict):
        raise RunArtifactError(
            f"运行 {run_dir.name} 的 run_state.json 不是 JSON 对象，产物已损坏"
        )
    return state


def _require_success(state: dict, run_id: str) -> None:
    status = state.get("status")
    if status != "success":
        raise RunNotSuccessError(
            f"运行 {run_id} 状态为 {status!r}，仅成功（success）运行可评分；"
            "请先完成预测并确认任务成功"
        )


def _read_run_csv(run_dir: Path, name: str, required: Sequence[str]) -> list[dict]:
    path = run_dir / name
    if not path.is_file():
        raise RunArtifactError(
            f"运行 {run_dir.name} 缺少产物 {name}，无法评分"
            "（任务可能不完整，请重新运行预测）"
        )
    try:
        text = path.read_text(encoding=CSV_ENCODING)
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        raise RunArtifactError(
            f"运行 {run_dir.name} 的 {name} 无法读取（需 UTF-8 文本）：{exc}"
        ) from exc
    try:
        _header, rows = parse_csv_text_rows(text)
    except ValueError as exc:
        raise RunArtifactError(f"运行 {run_dir.name} 的 {name} 已损坏：{exc}") from exc
    missing = [c for c in required if c not in _header]
    if missing:
        raise RunArtifactError(
            f"运行 {run_dir.name} 的 {name} 缺少必需列 {missing}，产物已损坏"
        )
    return rows


def _load_predictions(
    run_dir: Path, input_rows: list[dict]
) -> dict[str, tuple[int, float, float]]:
    """读取 output.csv 并严格校验，返回 ``{id: (pred_label, confidence, latency_ms)}``。

    严格校验（产物层错误 → ``RunArtifactError``）：id 非空且唯一、pred_label
    恰为 0/1、confidence ∈ [0,1]、latency_ms ≥ 0 且为有限数值、输出 ID 集合
    与输入完全一致（缺失/多余/行数不符均报错）。
    """
    rows = _read_run_csv(run_dir, "output.csv", SUBMISSION_COLUMNS)
    preds: dict[str, tuple[int, float, float]] = {}
    for lineno, row in enumerate(rows, start=2):
        id_cell = row["id"]
        if not id_cell.strip():
            raise RunArtifactError(f"output.csv 第 {lineno} 行 id 为空，产物已损坏")
        pred_cell = row["pred_label"].strip()
        if pred_cell not in ("0", "1"):
            raise RunArtifactError(
                f"output.csv 第 {lineno} 行 pred_label 只能为 0/1，"
                f"得到 {pred_cell!r}（id={id_cell!r}）"
            )
        try:
            conf = float(row["confidence"])
            latency = float(row["latency_ms"])
        except ValueError as exc:
            raise RunArtifactError(
                f"output.csv 第 {lineno} 行 confidence/latency_ms 必须为数值：{exc}"
            ) from exc
        if not math.isfinite(conf) or not 0.0 <= conf <= 1.0:
            raise RunArtifactError(
                f"output.csv 第 {lineno} 行 confidence 必须位于 [0,1]，"
                f"得到 {row['confidence']!r}（id={id_cell!r}）"
            )
        if not math.isfinite(latency) or latency < 0:
            raise RunArtifactError(
                f"output.csv 第 {lineno} 行 latency_ms 必须为非负数值，"
                f"得到 {row['latency_ms']!r}（id={id_cell!r}）"
            )
        if id_cell in preds:
            raise RunArtifactError(f"output.csv 存在重复 id：{id_cell!r}")
        preds[id_cell] = (int(pred_cell), conf, latency)
    if not preds:
        raise RunArtifactError("output.csv 只有表头，没有数据行，产物已损坏")
    input_ids = [row["id"] for row in input_rows]
    input_id_set = set(input_ids)
    missing = [i for i in input_ids if i not in preds]
    extra = [i for i in preds if i not in input_id_set]
    if missing or extra:
        shown_missing = missing[:MAX_IDS_IN_ERROR]
        shown_extra = extra[:MAX_IDS_IN_ERROR]
        raise RunArtifactError(
            "output.csv 的 id 与 input.csv 不一致"
            f"（缺失 {len(missing)} 个：{shown_missing!r}；"
            f"多余 {len(extra)} 个：{shown_extra!r}），产物已损坏"
        )
    if len(preds) != len(input_rows):
        raise RunArtifactError(
            f"output.csv 行数 {len(preds)} 与 input.csv 行数 {len(input_rows)} 不一致"
        )
    return preds


def _load_input_rows(run_dir: Path) -> list[dict]:
    rows = _read_run_csv(run_dir, "input.csv", INPUT_REQUIRED_COLUMNS)
    seen: set[str] = set()
    for lineno, row in enumerate(rows, start=2):
        id_cell = row["id"]
        if not id_cell.strip():
            raise RunArtifactError(f"input.csv 第 {lineno} 行 id 为空，产物已损坏")
        if id_cell in seen:
            raise RunArtifactError(f"input.csv 存在重复 id：{id_cell!r}")
        seen.add(id_cell)
    if not rows:
        raise RunArtifactError("input.csv 只有表头，没有数据行，产物已损坏")
    return rows


# --- 评分主入口 ---------------------------------------------------------------------


def score_run_answer(
    run_dir: str | Path,
    answer_filename: str,
    answer_content: str,
) -> dict:
    """对一次已成功运行的产物评分，返回可 JSON 序列化的结果 dict。

    只读：不写运行目录、不持久化答案内容与评分结果。响应字段：
    ``run_id``、``mode``、``input_filename``、``answer_filename``、
    ``answer_sha256``、``metrics``（``compute_metrics`` 全量，含
    ``latency`` 汇总）、``confusion``（tn/fp/fn/tp）、``errors``（错例，
    按输入行序，含启发式 ``has_negation``/``has_contrast``）。
    """
    run_dir = Path(run_dir)
    state = _load_run_state(run_dir)
    _require_success(state, str(state.get("run_id") or run_dir.name))
    input_rows = _load_input_rows(run_dir)
    preds = _load_predictions(run_dir, input_rows)
    answer_labels = parse_answer_labels(answer_content)

    input_ids = [row["id"] for row in input_rows]
    answer_id_set = set(answer_labels)
    input_id_set = set(input_ids)
    missing = [i for i in input_ids if i not in answer_id_set]
    extra = sorted(answer_id_set - input_id_set)
    if missing or extra:
        shown_missing = missing[:MAX_IDS_IN_ERROR]
        shown_extra = extra[:MAX_IDS_IN_ERROR]
        raise AnswerDataError(
            f"答案 id 与该运行输入不一致：输入 {len(input_ids)} 条、答案 "
            f"{len(answer_labels)} 条；缺失 {len(missing)} 个（前若干："
            f"{shown_missing!r}）、多余 {len(extra)} 个（前若干：{shown_extra!r}）"
        )

    # 按输入行序组数组（Accuracy/Macro-F1/召回/ECE/耗时汇总与行序无关，
    # 与 CLI 口径 submission_io.score_submission 的结果一致）
    y_true = [answer_labels[i] for i in input_ids]
    pred_list = [preds[i][0] for i in input_ids]
    conf_list = [preds[i][1] for i in input_ids]
    latency_list = [preds[i][2] for i in input_ids]
    prob_pos = prob_positive_from_pred_conf(pred_list, conf_list)
    metrics = compute_metrics(y_true, prob_pos, latency_ms=latency_list)

    y = [int(v) for v in y_true]
    tp = sum(1 for t, p in zip(y, pred_list) if t == 1 and p == 1)
    fp = sum(1 for t, p in zip(y, pred_list) if t == 0 and p == 1)
    fn = sum(1 for t, p in zip(y, pred_list) if t == 1 and p == 0)
    tn = sum(1 for t, p in zip(y, pred_list) if t == 0 and p == 0)

    errors = []
    for i, t, p, c, lat, row in zip(
        input_ids, y, pred_list, conf_list, latency_list, input_rows
    ):
        if t == p:
            continue
        review = row["review"]
        errors.append(
            {
                "id": i,
                "review": review,
                "label": t,
                "pred_label": p,
                "confidence": c,
                "latency_ms": lat,
                "has_negation": bool(mark_negation(review)),
                "has_contrast": bool(mark_contrast(review)),
            }
        )

    return {
        "run_id": state.get("run_id") or run_dir.name,
        "mode": state.get("mode"),
        "input_filename": state.get("filename"),
        "answer_filename": answer_filename,
        "answer_sha256": hashlib.sha256(answer_content.encode("utf-8")).hexdigest(),
        "metrics": metrics,
        "confusion": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
        "errors": errors,
    }
