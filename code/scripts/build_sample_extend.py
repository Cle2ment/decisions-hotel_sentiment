"""构建 data/sample_extend：真实中文酒店评论困难扩展集（仅作辅助训练集）。

数据来源（公开语料，原始文件放在 ignored 的 artifacts/sample_extend_sources/）：

- VN-MSASar v3：CC-BY-4.0，Zenodo 10.5281/zenodo.22898876。取
  language=zh、place_type=hotel、aspect=overall 的真实评论；sentiment > 0 -> 1，
  < 0 -> 0，0 丢弃；sarcasm 原样保留。
- MAiDE-up 中文真实评论：NAACL 2025 Findings，DOI 10.18653/v1/2025.findings-naacl.88；
  使用此前审计得到的 985 条 maide_cn_real.csv（标签来自源数据情感/评分审计）。

边界：

- 这不是正式最终测试集，也不是人工重新标注金标；VN 标签有 LLM + 人工校验，
  MAiDE 标签来自源数据评分/情感口径。两源都只作辅助训练/困难诊断。
- 不把最终测试的 10 条样例放入训练；仅用其文本做去重排除。
- 与 ChnSentiCorp 的 train/validation/test 及最终测试样例 做精确文本去重，避免把
  内部测试文本带进扩展训练集。
- 输出 `input.csv`/`answer.csv`（带来源的完整视图）、`answer_strict.csv`
  （严格等于最终测试样例的六列；类别为透明映射）、`metadata.csv`（来源/反讽）、
  `train.csv`/`validation.csv`/`test.csv`（按 source+label 分层 70/15/15，
  seed=13）和 `sources.json`/`README.md`。

用法（在 code/ 下）：

    uv run python scripts/build_sample_extend.py
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

import pandas as pd
from sklearn.model_selection import train_test_split

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "artifacts" / "sample_extend_sources"
OUT = ROOT / "data" / "sample_extend"
sys.path.insert(0, str(ROOT / "code" / "src"))

from analysis import mark_contrast, mark_negation

SEED = 13
STRICT_COLUMNS = ["id", "review", "label", "label_text", "category", "difficulty"]
# 最终测试样例的四类；映射是透明启发式，不是原始类别。
STRICT_CATEGORY_MAP = {
    "basic": "basic_clear",
    "negation": "negation",
    "contrast": "contrast_shift",
    "negation_contrast": "contrast_shift",
    "sarcasm": "sarcasm_implicit_mixed",
}
STRICT_DIFFICULTY_MAP = {"easy": "Easy", "medium": "Medium", "hard": "Hard"}
SOURCES = {
    "vn_msasar": {
        "license": "CC-BY-4.0",
        "url": "https://doi.org/10.5281/zenodo.22898876",
        "label_source": "VN-MSASar ordinal overall sentiment (>0 正, <0 负)",
    },
    "maide": {
        "license": "see NAACL 2025 Findings / source record",
        "url": "https://doi.org/10.18653/v1/2025.findings-naacl.88",
        "label_source": "MAiDE-up real-review sentiment label (source score/sentiment audit)",
    },
}


def norm_text(text: str) -> str:
    text = str(text).replace("\ufeff", "").strip()
    return re.sub(r"\s+", "", text)


def clean_text(text: str) -> str:
    """去掉行尾空白但保留段落/换行；CSV 中不把无意义空白带进训练。"""
    return "\n".join(line.rstrip() for line in str(text).strip().splitlines())


def has_chinese(text: str) -> bool:
    compact = re.sub(r"\s+", "", text)
    if not compact:
        return False
    cjk = sum("\u4e00" <= char <= "\u9fff" for char in compact)
    return cjk / len(compact) >= 0.30


def label_text(label: int) -> str:
    return "正向" if int(label) == 1 else "负向"


def category_for(review: str, sarcasm: int | None) -> tuple[str, str]:
    neg = mark_negation(review)
    contrast = mark_contrast(review)
    if sarcasm == 1:
        return "sarcasm", "hard"
    if neg and contrast:
        return "negation_contrast", "hard"
    if contrast:
        return "contrast", "hard"
    if neg:
        return "negation", "medium"
    return "basic", "easy"


def load_internal_texts() -> set[str]:
    paths = [ROOT / "data" / "sample" / "input.csv"]
    paths.extend(
        ROOT / "artifacts" / "data" / f"{split}.csv"
        for split in ("train", "validation", "test")
    )
    texts: set[str] = set()
    for path in paths:
        if not path.is_file():
            continue
        df = pd.read_csv(path, encoding="utf-8-sig", dtype=str)
        if "review" in df.columns:
            texts.update(norm_text(x) for x in df["review"].dropna())
    return texts


def collect_vn() -> list[dict]:
    rows: list[dict] = []
    for split in ("train", "validation", "test"):
        path = SRC / "vn_msasar" / "vn_msa_sar_v3" / f"{split}.csv"
        df = pd.read_csv(path, encoding="utf-8-sig", dtype=str)
        df = df[
            (df["language"] == "zh")
            & (df["place_type"] == "hotel")
            & (df["aspect"] == "overall")
        ]
        for _, row in df.iterrows():
            sentiment = int(row["sentiment"])
            if sentiment == 0:
                continue
            rows.append(
                {
                    "source": "vn_msasar",
                    "source_id": str(row["review_id"]),
                    "source_split": split,
                    "review": str(row["sentence"]),
                    "label": 1 if sentiment > 0 else 0,
                    "sarcasm": int(row["sarcasm"]),
                }
            )
    return rows


def collect_maide() -> list[dict]:
    path = ROOT / "artifacts" / "external_audit" / "transfer_data" / "maide_cn_real.csv"
    df = pd.read_csv(path, encoding="utf-8-sig", dtype={"id": str})
    return [
        {
            "source": "maide",
            "source_id": str(row["id"]),
            "source_split": "",
            "review": str(row["review"]),
            "label": int(row["label"]),
            "sarcasm": None,
        }
        for _, row in df.iterrows()
    ]


def main() -> int:
    seen = load_internal_texts()
    rows: list[dict] = []
    dropped = {
        "internal_overlap": 0,
        "duplicate": 0,
        "empty": 0,
        "non_chinese": 0,
    }
    for row in collect_vn() + collect_maide():
        text = clean_text(row["review"])
        norm = norm_text(text)
        if not norm:
            dropped["empty"] += 1
            continue
        if not has_chinese(text):
            dropped["non_chinese"] += 1
            continue
        if norm in seen:
            dropped["internal_overlap"] += 1
            continue
        seen.add(norm)
        category, difficulty = category_for(text, row["sarcasm"])
        row.update(
            {
                "review": text,
                "label_text": label_text(row["label"]),
                "category": category,
                "difficulty": difficulty,
            }
        )
        rows.append(row)

    for index, row in enumerate(rows, start=1):
        row["id"] = f"ext-{index:05d}"
    data = pd.DataFrame(rows)
    data["stratum"] = data["source"] + "_" + data["label"].astype(str)
    train, rest = train_test_split(
        data, test_size=0.30, random_state=SEED, stratify=data["stratum"]
    )
    val, test = train_test_split(
        rest, test_size=0.50, random_state=SEED, stratify=rest["stratum"]
    )

    OUT.mkdir(parents=True, exist_ok=True)
    all_cols = [
        "id",
        "review",
        "label",
        "label_text",
        "category",
        "difficulty",
        "source",
        "source_id",
        "sarcasm",
    ]

    def write_csv(frame: pd.DataFrame, name: str, *, bom: bool) -> None:
        # 与 sample 一致：UTF-8 BOM + LF；不用平台默认的 CRLF。
        frame.to_csv(
            OUT / name,
            index=False,
            encoding="utf-8-sig" if bom else "utf-8",
            lineterminator="\n",
        )

    full = data[all_cols].copy()
    full["difficulty"] = full["difficulty"].map(STRICT_DIFFICULTY_MAP)
    if full["difficulty"].isna().any():
        raise ValueError("存在未映射的 difficulty")
    write_csv(full, "answer.csv", bom=True)
    write_csv(data[["id", "review"]], "input.csv", bom=True)

    strict = data[STRICT_COLUMNS].copy()
    strict["category"] = strict["category"].map(STRICT_CATEGORY_MAP)
    strict["difficulty"] = strict["difficulty"].map(STRICT_DIFFICULTY_MAP)
    if strict[["category", "difficulty"]].isna().any().any():
        raise ValueError("存在未映射的 strict category/difficulty")
    write_csv(strict, "answer_strict.csv", bom=True)
    write_csv(data[["id", "source", "source_id", "sarcasm"]], "metadata.csv", bom=True)

    for name, part in (("train", train), ("validation", val), ("test", test)):
        write_csv(
            part[["id", "review", "label", "source", "source_id", "sarcasm"]],
            f"{name}.csv",
            bom=False,
        )

    payload = {
        "seed": SEED,
        "n_total": len(data),
        "n_train": len(train),
        "n_validation": len(val),
        "n_test": len(test),
        "labels": {str(k): int(v) for k, v in data["label"].value_counts().items()},
        "source_counts": {
            str(k): int(v) for k, v in data["source"].value_counts().items()
        },
        "category_counts": {
            str(k): int(v) for k, v in data["category"].value_counts().items()
        },
        "difficulty_counts": {
            str(k): int(v) for k, v in full["difficulty"].value_counts().items()
        },
        "strict": {
            "columns": STRICT_COLUMNS,
            "category_map": STRICT_CATEGORY_MAP,
            "difficulty_map": STRICT_DIFFICULTY_MAP,
            "category_counts": {
                str(k): int(v) for k, v in strict["category"].value_counts().items()
            },
            "difficulty_counts": {
                str(k): int(v) for k, v in strict["difficulty"].value_counts().items()
            },
        },
        "sources": SOURCES,
        "dropped": dropped,
        "notes": [
            "最终测试的 10 条样例仅用于去重排除，不进入训练。",
            "VN-MSASar 为真实评论；MAiDE-up 为真实评论；标签非人工金标。",
            "answer_strict.csv 的 category/difficulty 是透明映射，不是原始标注。",
            "test.csv 仅用于扩展集自测，不能用于模型/阈值选择。",
        ],
    }
    (OUT / "sources.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    sha = {
        name: hashlib.sha256((OUT / name).read_bytes()).hexdigest()
        for name in (
            "input.csv",
            "answer.csv",
            "answer_strict.csv",
            "metadata.csv",
            "train.csv",
            "validation.csv",
            "test.csv",
        )
    }
    (OUT / "sources.json").write_text(
        json.dumps({**payload, "sha256": sha}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({**payload, "sha256": sha}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
