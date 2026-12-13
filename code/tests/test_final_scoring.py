"""最终测试现场评分（final_scoring + POST /api/runs/{run_id}/score）的定向测试。

不加载模型、不联网、不触碰真实 artifacts：运行目录全部在 tmp_path 内合成；
仅样例口径校对读取 ``data/`` 下的只读样例文件。覆盖：与 CLI scorer 口径一致、
答案乱序/前导零/额外列/BOM、错误答案与非 0/1 标签、confidence=0.5 边界、
错例顺序与否定/转折启发式标记、404/409/400/500 路由映射、评分只读。
"""

from __future__ import annotations

import csv
import hashlib
import importlib.util
import io
import json
from pathlib import Path

import pytest

import final_scoring
import submission_io

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = REPO_ROOT / "data"
RUN_ID = "run-20261213-120000-deadbeef"


# --- 合成运行目录 ----------------------------------------------------------------


def _to_csv_text(header, rows) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow(row)
    return buf.getvalue()


def answer_text(rows, header=("id", "label")) -> str:
    """答案 CSV 文本（header 可重排列顺序，rows 为与 header 等长的序列）。"""
    return _to_csv_text(header, rows)


def make_run(
    tmp_path,
    *,
    input_rows,
    output_rows,
    run_id=RUN_ID,
    status="success",
    mode="sample",
    filename="in.csv",
    input_text=None,
    output_text=None,
):
    """在 tmp_path 下合成一个运行目录（input.csv / output.csv / run_state.json）。

    ``input_rows`` 为 ``(id, review)``；``output_rows`` 为
    ``(id, pred_label, confidence, latency_ms)``。输入按 utf-8 写（与
    create_run 一致），输出按 utf-8-sig 写（与 worker 产物一致）。
    """
    run_dir = tmp_path / run_id
    run_dir.mkdir(parents=True)
    if input_text is None:
        input_text = _to_csv_text(("id", "review"), input_rows)
    (run_dir / "input.csv").write_text(input_text, encoding="utf-8")
    if output_text is None and output_rows is not None:
        output_text = _to_csv_text(
            ("id", "pred_label", "confidence", "latency_ms"), output_rows
        )
    if output_text is not None:
        (run_dir / "output.csv").write_bytes(output_text.encode("utf-8-sig"))
    state = {
        "run_id": run_id,
        "mode": mode,
        "filename": filename,
        "status": status,
        "n_rows": len(input_rows) if input_rows is not None else None,
        "summary": None,
    }
    (run_dir / "run_state.json").write_text(
        json.dumps(state, ensure_ascii=False), encoding="utf-8"
    )
    return run_dir


def simple_run(tmp_path, **overrides):
    """两条样本的默认运行：a 对、b 错（a: 1→1，b: 0→1）。"""
    kwargs = {
        "input_rows": [("a", "房间很干净"), ("b", "隔音很差")],
        "output_rows": [("a", 1, 0.9, 10.0), ("b", 1, 0.8, 20.0)],
    }
    kwargs.update(overrides)
    return make_run(tmp_path, **kwargs)


# --- 与 CLI scorer 口径一致 --------------------------------------------------------


def test_score_matches_cli_scorer_on_sample(tmp_path):
    """样例运行：前端评分与 submission_io.score_submission 指标逐项一致。"""
    run_dir = make_run(
        tmp_path,
        input_rows=None,
        output_rows=None,
        input_text=(DATA_DIR / "sample/input.csv").read_text(encoding="utf-8-sig"),
        output_text=(DATA_DIR / "sample/output.csv").read_text(encoding="utf-8-sig"),
    )
    answer = (DATA_DIR / "sample/answer.csv").read_text(encoding="utf-8-sig")
    result = final_scoring.score_run_answer(run_dir, "sample/answer.csv", answer)

    cli = submission_io.score_submission(
        DATA_DIR / "sample/answer.csv", DATA_DIR / "sample/output.csv"
    )
    cli_metrics = {k: v for k, v in cli.items() if k != "stratified_accuracy"}
    assert result["metrics"] == cli_metrics
    assert result["metrics"]["ece_n_bins"] == 15
    for key in ("mean_ms", "median_ms", "p95_ms"):
        assert result["metrics"]["latency"][key] == cli["latency"][key]

    assert result["run_id"] == RUN_ID
    assert result["mode"] == "sample"
    assert result["input_filename"] == "in.csv"
    assert result["answer_filename"] == "sample/answer.csv"
    assert result["answer_sha256"] == hashlib.sha256(answer.encode("utf-8")).hexdigest()
    n_errors = sum(result["confusion"].values())
    assert n_errors == result["metrics"]["n_samples"] == 10
    assert len(result["errors"]) == (
        result["confusion"]["fp"] + result["confusion"]["fn"]
    )


# --- ID 匹配：乱序 / 前导零 / 额外列 / BOM ------------------------------------------


def test_answer_shuffled_rows_leading_zeros_extra_columns(tmp_path):
    """答案行乱序、ID 含前导零、列顺序任意且带额外列：逐字匹配且指标正确。"""
    run_dir = make_run(
        tmp_path,
        input_rows=[("0007", "好"), ("0012", "差"), ("0100", "好")],
        output_rows=[
            ("0007", 1, 0.9, 1.0),
            ("0012", 0, 0.7, 2.0),
            ("0100", 1, 0.95, 3.0),
        ],
    )
    text = answer_text(
        [
            ("0100", "正向", "1", "Easy"),  # 列顺序：id, review, label, difficulty
            ("0007", "正向", "1", "Easy"),
            ("0012", "负向", "0", "Easy"),
        ],
        header=("id", "review", "label", "difficulty"),
    )
    result = final_scoring.score_run_answer(run_dir, "answer.csv", text)
    assert result["metrics"]["n_samples"] == 3
    assert result["metrics"]["accuracy"] == 1.0
    assert result["confusion"] == {"tn": 1, "fp": 0, "fn": 0, "tp": 2}
    assert result["errors"] == []

    # 同一份数据经 CLI scorer（按答案顺序重排）复算，指标一致
    answer_path = tmp_path / "answer_on_disk.csv"
    answer_path.write_text(text, encoding="utf-8-sig")
    cli = submission_io.score_submission(answer_path, run_dir / "output.csv")
    for key in ("accuracy", "macro_f1", "negative_recall", "positive_recall", "ece"):
        assert result["metrics"][key] == cli[key]


def test_output_matched_by_id_not_position(tmp_path):
    """output.csv 行序与 input.csv 不同：按原字符串 ID 匹配而非按位置。"""
    run_dir = make_run(
        tmp_path,
        input_rows=[("a", "好"), ("b", "差")],
        output_rows=[("b", 0, 0.7, 2.0), ("a", 1, 0.9, 1.0)],
    )
    result = final_scoring.score_run_answer(
        run_dir, "ans.csv", answer_text([("a", 1), ("b", 0)])
    )
    assert result["metrics"]["accuracy"] == 1.0
    assert result["confusion"] == {"tn": 1, "fp": 0, "fn": 0, "tp": 1}


def test_answer_bom_and_crlf_accepted(tmp_path):
    run_dir = simple_run(tmp_path)
    text = "\ufeffid,label\r\na,1\r\nb,0\r\n"
    result = final_scoring.score_run_answer(run_dir, "ans.csv", text)
    assert result["metrics"]["n_samples"] == 2

    # 表头大小写不敏感（与 server.parse_csv_text 同口径）
    text_upper = "ID,LABEL\na,1\nb,0\n"
    assert (
        final_scoring.score_run_answer(run_dir, "ans.csv", text_upper)["metrics"][
            "n_samples"
        ]
        == 2
    )


# --- 错误答案：明确报错且不泄露评论 -------------------------------------------------


BAD_ANSWER_CASES = [
    ("id,review\na,好\n", "缺少必需列"),
    ("id,label\n", "没有数据行"),
    ("id,label\na,1\na,0\n", "重复 id"),
    ("id,label\n,1\n", "id 为空"),
    ("id,label\na,2\n", "label 只能为 0/1"),
    ("id,label\na,1.0\n", "label 只能为 0/1"),
    ("id,label\na,-1\n", "label 只能为 0/1"),
    ("id,label\na,1\nzzz,0\n", "多余"),
    ("id,label\na,1\n", "缺失"),
    ("", "CSV 内容为空"),
]


@pytest.mark.parametrize(("content", "match"), BAD_ANSWER_CASES)
def test_bad_answer_rejected_without_review_text(tmp_path, content, match):
    run_dir = simple_run(
        tmp_path,
        input_rows=[("a", "敏感评论SENTINEL甲"), ("b", "敏感评论SENTINEL乙")],
    )
    with pytest.raises(final_scoring.AnswerDataError) as excinfo:
        final_scoring.score_run_answer(run_dir, "ans.csv", content)
    assert excinfo.value.status == 400
    assert match in str(excinfo.value)
    assert "SENTINEL" not in str(excinfo.value)  # 错误信息不得携带评论原文


# --- confidence=0.5 边界 ------------------------------------------------------------


def test_confidence_half_tie_keeps_pred_label(tmp_path):
    """pred=0/conf=0.5 按 0 计；pred=1/conf=0.5 按 1 计（与 CLI 口径一致）。"""
    run_dir = make_run(
        tmp_path,
        input_rows=[("a", "好"), ("b", "差"), ("c", "差")],
        output_rows=[
            ("a", 0, 0.5, 1.0),  # 答案 0：平局按 0 → 对
            ("b", 1, 0.5, 2.0),  # 答案 1：平局按 1 → 对
            ("c", 0, 0.5, 3.0),  # 答案 1：平局按 0 → 错（fn）
        ],
    )
    result = final_scoring.score_run_answer(
        run_dir, "ans.csv", answer_text([("a", 0), ("b", 1), ("c", 1)])
    )
    assert result["metrics"]["accuracy"] == pytest.approx(2 / 3)
    assert result["confusion"] == {"tn": 1, "fp": 0, "fn": 1, "tp": 1}
    assert result["metrics"]["ece"] == pytest.approx(1 / 6)
    assert [e["id"] for e in result["errors"]] == ["c"]
    assert result["errors"][0]["confidence"] == 0.5


# --- 错例：顺序与否定/转折启发式标记 --------------------------------------------------


def test_errors_follow_input_order_and_heuristic_flags(tmp_path):
    reviews = {
        "A": "房间不错，床也舒服",  # 不错被遮蔽 → 否定 False；无转折
        "B": "隔音很差，但是前台态度好",  # 转折 True；否定 False
        "C": "没有热水，不过房间干净",  # 否定 True、转折 True
        "D": "非常满意，下次还来",  # 预测正确 → 不进错例
    }
    run_dir = make_run(
        tmp_path,
        input_rows=[(k, v) for k, v in reviews.items()],
        output_rows=[
            ("A", 0, 0.7, 1.0),  # 答案 1 → fn
            ("B", 1, 0.9, 2.0),  # 答案 0 → fp
            ("C", 0, 0.6, 3.0),  # 答案 1 → fn
            ("D", 1, 0.95, 4.0),  # 答案 1 → 正确
        ],
    )
    result = final_scoring.score_run_answer(
        run_dir, "ans.csv", answer_text([("A", 1), ("B", 0), ("C", 1), ("D", 1)])
    )
    assert [e["id"] for e in result["errors"]] == ["A", "B", "C"]  # 按输入行序
    by_id = {e["id"]: e for e in result["errors"]}
    assert by_id["A"]["has_negation"] is False
    assert by_id["A"]["has_contrast"] is False
    assert by_id["B"]["has_negation"] is False
    assert by_id["B"]["has_contrast"] is True
    assert by_id["C"]["has_negation"] is True
    assert by_id["C"]["has_contrast"] is True
    assert by_id["A"] == {
        "id": "A",
        "review": reviews["A"],
        "label": 1,
        "pred_label": 0,
        "confidence": 0.7,
        "latency_ms": 1.0,
        "has_negation": False,
        "has_contrast": False,
    }
    assert result["confusion"] == {"tn": 0, "fp": 1, "fn": 2, "tp": 1}


# --- 运行侧错误：404 / 409 / 500 ----------------------------------------------------


def test_run_not_found_404(tmp_path):
    with pytest.raises(final_scoring.RunNotFoundError) as excinfo:
        final_scoring.score_run_answer(tmp_path / "missing", "a.csv", "id,label\na,1\n")
    assert excinfo.value.status == 404

    # 目录存在但缺 run_state.json 同样视为不存在
    bare = tmp_path / "bare"
    bare.mkdir()
    with pytest.raises(final_scoring.RunNotFoundError):
        final_scoring.score_run_answer(bare, "a.csv", "id,label\na,1\n")


@pytest.mark.parametrize("status", ["failed", "pending", "running", "interrupted"])
def test_run_not_success_409(tmp_path, status):
    run_dir = simple_run(tmp_path, status=status)
    with pytest.raises(final_scoring.RunNotSuccessError) as excinfo:
        final_scoring.score_run_answer(run_dir, "a.csv", "id,label\na,1\nb,0\n")
    assert excinfo.value.status == 409
    assert status in str(excinfo.value)


def test_missing_output_artifact_500(tmp_path):
    run_dir = simple_run(tmp_path)
    (run_dir / "output.csv").unlink()
    with pytest.raises(final_scoring.RunArtifactError, match="缺少产物") as excinfo:
        final_scoring.score_run_answer(run_dir, "a.csv", "id,label\na,1\nb,0\n")
    assert excinfo.value.status == 500


def test_corrupt_output_artifact_500(tmp_path):
    run_dir = simple_run(
        tmp_path,
        output_rows=[("a", 2, 0.9, 1.0), ("b", 0, 0.8, 2.0)],  # pred_label=2
    )
    with pytest.raises(final_scoring.RunArtifactError, match="pred_label") as excinfo:
        final_scoring.score_run_answer(run_dir, "a.csv", "id,label\na,1\nb,0\n")
    assert excinfo.value.status == 500


def test_output_id_mismatch_artifact_500(tmp_path):
    run_dir = simple_run(
        tmp_path,
        output_rows=[("a", 1, 0.9, 1.0), ("zzz", 0, 0.8, 2.0)],
    )
    with pytest.raises(final_scoring.RunArtifactError, match="缺失|多余|不一致"):
        final_scoring.score_run_answer(run_dir, "a.csv", "id,label\na,1\nb,0\n")


def test_corrupt_run_state_500(tmp_path):
    run_dir = simple_run(tmp_path)
    (run_dir / "run_state.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(final_scoring.RunArtifactError, match="run_state.json"):
        final_scoring.score_run_answer(run_dir, "a.csv", "id,label\na,1\nb,0\n")


# --- 只读：不写任何运行产物 ---------------------------------------------------------


def test_scoring_does_not_modify_run_dir(tmp_path):
    run_dir = simple_run(tmp_path)

    def snapshot():
        return {
            p.name: (p.stat().st_size, hashlib.sha256(p.read_bytes()).hexdigest())
            for p in sorted(run_dir.iterdir())
        }

    before = snapshot()
    final_scoring.score_run_answer(run_dir, "ans.csv", "id,label\na,1\nb,0\n")
    assert snapshot() == before


# --- 路由回归（需 fastapi/httpx，缺失即 skip） --------------------------------------

_SERVER_PATH = REPO_ROOT / "visualization" / "server.py"


def _load_server_module():
    if not _SERVER_PATH.is_file():
        pytest.skip("visualization/server.py 不存在")
    spec = importlib.util.spec_from_file_location(
        "ui_server_final_scoring_tests", _SERVER_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ui_server = _load_server_module()

requires_fastapi = pytest.mark.skipif(
    not importlib.util.find_spec("fastapi") or not importlib.util.find_spec("httpx"),
    reason="未安装 fastapi/httpx：TestClient 回归测试在装好依赖的验收环境运行",
)


def _client_with_runs_root(monkeypatch, runs_root: Path):
    from fastapi.testclient import TestClient

    monkeypatch.setattr(ui_server, "_RUNS_ROOT", runs_root)
    return TestClient(ui_server.create_app())


ANSWER_OK = "id,label\na,1\nb,0\n"


@requires_fastapi
def test_route_score_success_shape(monkeypatch, tmp_path):
    runs_root = tmp_path / "ui_runs"
    runs_root.mkdir()
    simple_run(runs_root)
    client = _client_with_runs_root(monkeypatch, runs_root)
    resp = client.post(
        f"/api/runs/{RUN_ID}/score",
        json={"filename": "answer.csv", "content": ANSWER_OK},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == {
        "run_id",
        "mode",
        "input_filename",
        "answer_filename",
        "answer_sha256",
        "metrics",
        "confusion",
        "errors",
    }
    metrics = body["metrics"]
    for key in (
        "n_samples",
        "accuracy",
        "macro_f1",
        "negative_recall",
        "positive_recall",
        "ece",
        "ece_n_bins",
    ):
        assert key in metrics
    for key in ("mean_ms", "median_ms", "p95_ms"):
        assert key in metrics["latency"]
    assert set(body["confusion"]) == {"tn", "fp", "fn", "tp"}
    assert body["metrics"]["accuracy"] == pytest.approx(0.5)
    assert (
        body["answer_sha256"] == hashlib.sha256(ANSWER_OK.encode("utf-8")).hexdigest()
    )


@requires_fastapi
def test_route_score_status_codes(monkeypatch, tmp_path):
    runs_root = tmp_path / "ui_runs"
    runs_root.mkdir()
    failed_run_id = "run-20261213-130000-failed01"
    make_run(
        runs_root,
        input_rows=[("a", "好")],
        output_rows=[("a", 1, 0.9, 1.0)],
        run_id=failed_run_id,
        status="failed",
    )
    ok_run_id = "run-20261213-140000-success1"
    make_run(
        runs_root,
        input_rows=[("a", "好")],
        output_rows=[("a", 1, 0.9, 1.0)],
        run_id=ok_run_id,
    )
    client = _client_with_runs_root(monkeypatch, runs_root)

    # 404：运行不存在
    resp = client.post(
        "/api/runs/run-20261213-999999-missing0/score",
        json={"filename": "a.csv", "content": "id,label\na,1\n"},
    )
    assert resp.status_code == 404 and "error" in resp.json()

    # 409：状态非 success
    resp = client.post(
        f"/api/runs/{failed_run_id}/score",
        json={"filename": "a.csv", "content": "id,label\na,1\n"},
    )
    assert resp.status_code == 409 and "failed" in resp.json()["error"]

    # 400：答案数据不合规
    resp = client.post(
        f"/api/runs/{ok_run_id}/score",
        json={"filename": "a.csv", "content": "id,label\na,7\n"},
    )
    assert resp.status_code == 400 and "label" in resp.json()["error"]

    # 400：请求体缺字段 / 非法 JSON / 文件名含路径
    resp = client.post(f"/api/runs/{ok_run_id}/score", json={"filename": "a.csv"})
    assert resp.status_code == 400
    resp = client.post(
        f"/api/runs/{ok_run_id}/score",
        content=b"{broken",
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 400 and "JSON" in resp.json()["error"]
    resp = client.post(
        f"/api/runs/{ok_run_id}/score",
        json={"filename": "../a.csv", "content": "id,label\na,1\n"},
    )
    assert resp.status_code == 400 and "路径分隔符" in resp.json()["error"]

    # 400：run_id 格式非法
    resp = client.post(
        "/api/runs/bad..id/score",
        json={"filename": "a.csv", "content": "id,label\na,1\n"},
    )
    assert resp.status_code == 400

    # 500：成功运行但 output.csv 缺失
    (runs_root / ok_run_id / "output.csv").unlink()
    resp = client.post(
        f"/api/runs/{ok_run_id}/score",
        json={"filename": "a.csv", "content": "id,label\na,1\n"},
    )
    assert resp.status_code == 500 and "缺少产物" in resp.json()["error"]
