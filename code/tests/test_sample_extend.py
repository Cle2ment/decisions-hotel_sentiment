"""sample_extend 数据契约：strict 视图必须与最终测试样例答案的六列一致。"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "sample_extend"
SAMPLE_COLUMNS = ["id", "review", "label", "label_text", "category", "difficulty"]
TEACHER_CATEGORIES = {
    "basic_clear",
    "negation",
    "contrast_shift",
    "sarcasm_implicit_mixed",
}
TEACHER_DIFFICULTIES = {"Easy", "Medium", "Hard"}


def _read(name: str) -> pd.DataFrame:
    return pd.read_csv(
        DATA_DIR / name, encoding="utf-8-sig", dtype=str, keep_default_na=False
    )


def test_strict_columns_match_teacher_sample():
    strict = _read("answer_strict.csv")
    assert list(strict.columns) == SAMPLE_COLUMNS
    assert len(strict) > 0


def test_strict_ids_reviews_labels_match_full_view():
    full = _read("answer.csv")
    strict = _read("answer_strict.csv")
    assert strict["id"].tolist() == full["id"].tolist()
    assert strict["review"].tolist() == full["review"].tolist()
    assert strict["label"].tolist() == full["label"].tolist()
    assert strict["label_text"].tolist() == full["label_text"].tolist()


def test_strict_category_and_difficulty_vocab():
    strict = _read("answer_strict.csv")
    assert set(strict["category"]) <= TEACHER_CATEGORIES
    assert set(strict["difficulty"]) <= TEACHER_DIFFICULTIES
    assert (
        not strict[["id", "review", "label", "category", "difficulty"]]
        .eq("")
        .any()
        .any()
    )


def test_strict_category_mapping_is_complete():
    strict = _read("answer_strict.csv")
    full = _read("answer.csv")
    expected = full["category"].map(
        {
            "basic": "basic_clear",
            "negation": "negation",
            "contrast": "contrast_shift",
            "negation_contrast": "contrast_shift",
            "sarcasm": "sarcasm_implicit_mixed",
        }
    )
    assert strict["category"].tolist() == expected.tolist()
    assert (
        strict["difficulty"].tolist()
        == full["difficulty"]
        .map({"easy": "Easy", "medium": "Medium", "hard": "Hard"})
        .tolist()
    )


def test_metadata_keeps_provenance_and_input_is_id_review_only():
    meta = _read("metadata.csv")
    inp = _read("input.csv")
    assert list(meta.columns) == ["id", "source", "source_id", "sarcasm"]
    assert list(inp.columns) == ["id", "review"]
    assert meta["id"].tolist() == inp["id"].tolist()
    assert len(meta) == len(inp)
