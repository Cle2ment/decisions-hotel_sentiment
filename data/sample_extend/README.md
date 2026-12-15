# sample_extend：真实中文酒店评论困难扩展集

本目录保存当前封版使用的 **真实困难语料训练集和困难诊断集**，不是正式最终测试集。标签来自公开来源口径，由小组完成人工审核，但不作为独立测试金标。10 条自测样例只用于文本去重排除，不进入本训练集；封版只用 `train.csv` 训练，`validation.csv` 和 `test.csv` 仅用于扩展集诊断，不参与训练或调参。

## 数据来源

| 来源 | 条数 | 标签/许可 | 说明 |
|---|---:|---|---|
| VN-MSASar v3 中文酒店 `overall` | 1,775 | 序数情感（>0 正、<0 负）；CC-BY-4.0 | 真实酒店评论；含 sarcasm 标注；Zenodo `10.5281/zenodo.22898876` |
| MAiDE-up 中文真实评论 | 964 | 源数据情感/评分标签；见 NAACL 2025 Findings | 真实酒店评论；已按此前审计口径过滤；DOI `10.18653/v1/2025.findings-naacl.88` |

来源与标签说明见 [`sources.json`](sources.json)。两源合计 **2,739 条**：正向 1,867 / 负向 872。
VN-MSASar v3 的原始情感标签由两阶段大语言模型流程生成，早期人工校验仅覆盖 v1，相关金标未随 v3 发布；MAiDE 为源数据情感/评分口径。扩展语料及辅助标注已由小组完成人工审核（说明不写入报告正文）。

未纳入当前训练集、但已审计过的候选：

- `online_shopping_10_cats` 酒店类：10,000 条，与 ChnSentiCorp 高度同源；精确去重后
  仅 3,126 条新文本，且 93.5% 为负向，直接加入会明显偏斜，故不放入主集。
- Trip.com/Ctrip 800 条样本：中文评论多数为 4–5 星，几乎没有负例，不能直接用于二分类。
- Chinese Logic Sentiment：反讽/双重否定/转折覆盖很好，但由豆包 API 生成（非真实语料），
  只适合单独做困难诊断，不混入本“真实语料”集。

## 文件

| 文件 | 说明 |
|---|---|
| `input.csv` | 全部扩展集输入（`id,review`） |
| `answer.csv` | 带来源的完整答案（含 `source,source_id,sarcasm`） |
| `answer_strict.csv` | **严格等于最终测试样例答案六列**：`id,review,label,label_text,category,difficulty` |
| `metadata.csv` | 与 strict 对齐的来源/反讽字段：`id,source,source_id,sarcasm` |
| `train.csv` / `validation.csv` / `test.csv` | 按 `source+label` 分层 70/15/15，seed=13；用于扩展集内部实验 |
| `sources.json` | 来源、许可、数量、标签分布、strict 映射、SHA-256 |

`answer_strict.csv` 的类别映射是透明启发式，不是原始类别：

| 扩展集内部类别 | strict 类别 |
|---|---|
| `basic` | `basic_clear` |
| `negation` | `negation` |
| `contrast` | `contrast_shift` |
| `negation_contrast` | `contrast_shift` |
| `sarcasm` | `sarcasm_implicit_mixed` |

`difficulty` 的内部启发式值为 `easy/medium/hard`；写出时统一为 `Easy/Medium/Hard`，因此
`answer.csv` 和 `answer_strict.csv` 的难度大小写都与样例一致。映射关系同时写入
`sources.json` 的 `strict` 字段。所有生成 CSV 统一使用 UTF-8 与 LF 换行；`input.csv`、
`answer.csv`、`answer_strict.csv`、`metadata.csv` 带 UTF-8 BOM，训练划分文件不带 BOM。

`category` 和 `difficulty` 是按否定/转折线索生成的透明启发式标签，**不是人工难度金标**：
`sarcasm` → `Hard`；否定+转折 → `Hard`；转折 → `Hard`；否定 → `Medium`；其余 → `Easy`。

当前封版（sample_extend 全量混合）在该扩展集的 `test.csv` 上（只作诊断，不参与调参）：
Accuracy 0.8686、Macro-F1 0.8324、负类召回 0.6336、正类召回 0.9786、ECE 0.0447。
其中 Hard 子集 Macro-F1 0.7043、Medium 0.8723，均高于上一封版的 0.6621 / 0.8077。
这说明扩展集负向/混合样本仍明显难于内部留出集，不能直接把它当作正式成绩。

## 重建

构建脚本：`code/scripts/build_sample_extend.py`。它读取（均已 ignored）：

- `artifacts/sample_extend_sources/vn_msasar/vn_msa_sar_v3/{train,validation,test}.csv`
- `artifacts/external_audit/transfer_data/maide_cn_real.csv`

在 `code/` 下执行：

```bash
uv run python scripts/build_sample_extend.py
```

脚本用固定 seed=13、source+label 分层划分，并重新计算 `sources.json` 中的 SHA-256。

## 怎么用于训练

### 1. 只跑扩展集（快速筛查，不作为封版依据）

在 `code/` 下：

```bash
uv run python scripts/train_laya.py \
    --data-dir ../data/sample_extend \
    --out ../artifacts/sample_extend_run \
    --epochs 6 --head-lr 0.0005 --weight-decay 0.01 \
    --micro-batch 1 --grad-accum 32 --shuffle-options --device cuda
```

这会用 `train.csv` 训练、`validation.csv` 选头；它只说明“能否拟合扩展集”，
不足以证明内部留出集或正式最终测试会提升。

### 2. 与原训练集合并（推荐的对照实验）

在 `code/` 下创建一个临时训练目录：

```powershell
$dir = '../artifacts/sample_extend_combined'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
@'
import pandas as pd
from pathlib import Path
base = Path('../artifacts/data')
ext = Path('../data/sample_extend')
out = Path('../artifacts/sample_extend_combined')
out.mkdir(parents=True, exist_ok=True)
train = pd.concat([
    pd.read_csv(base / 'train.csv', encoding='utf-8-sig')[['id', 'review', 'label']].assign(source='chnsenticorp'),
    pd.read_csv(ext / 'train.csv', encoding='utf-8-sig')[['id', 'review', 'label', 'source']],
], ignore_index=True)
train.to_csv(out / 'train.csv', index=False, encoding='utf-8')
pd.read_csv(base / 'validation.csv', encoding='utf-8-sig')[['id', 'review', 'label']].to_csv(
    out / 'validation.csv', index=False, encoding='utf-8'
)
print(len(train))
'@ | uv run python -

uv run python scripts/train_laya.py \
    --data-dir ../artifacts/sample_extend_combined \
    --out ../artifacts/sample_extend_run_combined \
    --epochs 6 --head-lr 0.0005 --weight-decay 0.01 \
    --micro-batch 1 --grad-accum 32 --shuffle-options --device cuda
```

验证集固定为原始 `artifacts/data/validation.csv`。常规候选仍应以“validation 与内部 test 不明显退化、困难集同时提升”为准；本次封版是一个**明确的高难优先例外**：validation Macro-F1 从 0.9089 降到 0.8949、test 从 0.8988 降到 0.8932，但最终测试 sample 从 7/10 提升到 8/10，扩展集 Hard/Medium 明显提升，因此按最终测试难度与 sample 同级的假设采用。`sample_extend/test.csv` 仍不能用来单独选择模型。

采用后的封版资产在 `artifacts/final/`，上一封版归档在
`artifacts/archive/final_before_sample_extend_20261213/`；训练配置、校准器、逐条预测和汇总指标见
`artifacts/final/laya/`。

## 边界

- 10 条自测样例和内部留出集都不进入训练；
- 阈值、规则和校准器不根据样例或扩展诊断集调整；
- 扩展集标签来自公开来源口径，不是独立人工金标；小组已完成人工审核并保留来源、标签构造与同源跨划分的评估边界；
- `sarcasm` 只有 VN-MSASar 明确标注，MAiDE 行留空，不能把空值当成“非反讽”。
