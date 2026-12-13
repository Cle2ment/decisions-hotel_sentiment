# 酒店评论情感判断

基于课程指定的 Laya-Multilingual，对中文酒店评论进行正向／负向二分类，并输出预测类别及置信度。

协作与合并规则见 [CONTRIBUTING.md](CONTRIBUTING.md)，行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 固定约束

- 数据：`vendor/ChineseNlpCorpus` 中的 ChnSentiCorp_htl_all 审核版。
- 环境：Python 3.13，`laya==0.4.12`。
- 模型：`convaiinnovations/laya-multilingual`，revision `1720e3e3357cfe1e281542e223f8273b0890ca34`。
- 训练：冻结编码器，仅训练决策头；输入长度 512，批大小从 1～2 开始。
- 评价：以 Macro-F1 为主，兼顾 Accuracy、两类召回率、15 箱 ECE 和单条耗时。
- 推理：本地离线运行，不调用在线 API。

## 目录

- `code/`：可复现的数据处理、训练、校准、评测和预测代码。
- `artifacts/`：本地数据划分、模型、日志、预测和图表，不纳入 Git。
- `data/`：`sample/` 为最终测试的 10 条样例，`sample_extend/` 为真实中文酒店困难扩展集；正式评测输入仍为同格式 120 条。
- `plan/`：本地实施计划，不纳入 Git。
- `vendor/`：数据来源子模块。

## 已验证的运行方式

在本机 Windows + RTX 5070 Ti 环境，从仓库根目录执行：

```bash
cd code
uv sync --locked
uv run python scripts/prepare_data.py --input ../vendor/ChineseNlpCorpus/datasets/ChnSentiCorp_htl_all/ChnSentiCorp_htl_all.csv --output-dir ../artifacts/data
uv run python scripts/run_baseline.py --data-dir ../artifacts/data --output-dir ../artifacts/final/baseline --ngram-range 1 3 --C 4.0
uv run python scripts/smoke_model.py --device cuda
uv run python scripts/evaluate_laya.py --run-dir ../artifacts/final/laya --out ../artifacts/final/laya/evaluation --splits validation test --device cuda
uv run python scripts/generate_figures.py --run-dir ../artifacts/final/laya --baseline-dir ../artifacts/final/baseline --output-dir ../artifacts/final/figures --split test
```

上述 `final/` 命令用于记录冻结证据，重复执行会覆盖同名产物；日常复验请按 `docs/MANUAL_TESTING.md` 使用独立输出目录。

模型首次由 `smoke_model.py` 或 `train_laya.py` 从指定 Hugging Face revision 下载，之后评测与预测默认离线。离线预测按课题一提交格式输出（固定 4 列 `id,pred_label,confidence,latency_ms`，同目录写 `<output>.meta.json`）：

```bash
uv run python scripts/predict.py --topic 1 \
  --input ../data/sample/input.csv \
  --output ../artifacts/sample/pred.csv \
  --batch_size 1 --device cuda
```

样例的格式校验与答案自测（Accuracy/Macro-F1/两类召回/ECE-15 与 category/difficulty 分层 Accuracy）：

```bash
uv run python scripts/evaluate_sample.py --topic 1 --check-only \
  --input ../data/sample/input.csv \
  --submissions my_team=../artifacts/sample/pred.csv

uv run python scripts/evaluate_sample.py --topic 1 \
  --answer ../data/sample/answer.csv \
  --submissions my_team=../artifacts/sample/pred.csv
```

`data/sample/` 为最终测试的 10 条样例（正式评测输入为同格式 120 条）；`data/sample/answer.csv` 仅用于样例自测，不参与训练或调参。`data/sample_extend/` 为真实困难语料，其 train 划分已参与当前封版训练，但它不是正式测试集。

质量检查：

```bash
uv run --locked python -m pytest -q
uv run --locked ruff check .
uv run --locked ty check src tests
```

完整的训练与复验步骤见 [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md)，正式最终测试演练见 [docs/FINAL_RUNBOOK.md](docs/FINAL_RUNBOOK.md)。本机 120 条压力演练的 batch=1 平均耗时为 12.16～12.87 ms，格式与重复预测检查均通过。优化尝试与负结果汇总见 [docs/OPTIMIZATION_REVIEW.md](docs/OPTIMIZATION_REVIEW.md)。本地可视化分析与最终测试工作台的使用方式见 [docs/VISUALIZATION.md](docs/VISUALIZATION.md)；工作台支持预测完成后上传答案 CSV，现场计算 Accuracy、Macro-F1、两类召回、15 箱 ECE、单条耗时与错例。

## 最终冻结结果

当前封版为 `sample_extend 全量混合 + confidence_fallback + direction-preserving isotonic`：训练集为原 train 6,213 条加 `data/sample_extend/train.csv` 1,917 条，共 8,129 条有效训练样本；validation/test 保持原划分不动。训练时随机轮换选项顺序，推理时合并为一次 batch=2 前向并平均两种顺序的概率。当 Laya 置信度低于 0.9 时，由同批重训的 TF-IDF Logistic 决策头提供预测；其余样本使用 Laya。决策阈值保持默认 0.5，双顺序联合校准温度为 1.014603。最后只校准预测类别的置信度并强制不低于 0.5，因此预测标签不会被校准改变。模型参数训练与校准器拟合只使用 train/validation；内部 test 只用于最终评估。封版选择按高难样本优先口径进行，`data/sample/` 与 `sample_extend/test` 只作难度代理和诊断，不参与训练或参数拟合。

采用这个封版的理由是高难样本优先：最终测试 sample 从 7/10 提升到 8/10，`sample_extend/test` 的 Hard 子集 Macro-F1 从 0.6621 提升到 0.7043、Medium 从 0.8077 提升到 0.8723。代价是原分布 validation Macro-F1 从 0.9089 降到 0.8949、内部 test 从 0.8988 降到 0.8932。上一封版完整归档在 `artifacts/archive/final_before_sample_extend_20261213/`，可随时回退。

| 模型 | 划分 | Accuracy | Macro-F1 | ECE15 | 平均单条耗时 |
|---|---|---:|---:|---:|---:|
| TF-IDF(1,3) + Logistic C=4 | validation | 0.9125 | 0.8965 | 0.0721 | 0.437 ms（CPU） |
| 当前封版 | validation | 0.9112 | 0.8949 | 0.0096 | 28.4 ms（eager） |
| TF-IDF(1,3) + Logistic C=4 | test | 0.9111 | 0.8943 | 0.0656 | 0.450 ms（CPU） |
| 当前封版 | test | 0.9098 | 0.8932 | 0.0219 | 28.1 ms（eager） |
| 当前封版 | sample（10 条） | 0.8000 | 0.8000 | 0.2700 | 15.3 ms（CUDA Graph） |
| 当前封版 | sample_extend/test | 0.8686 | 0.8324 | 0.0447 | 27.3 ms（eager） |

启用 CUDA Graph 后，10 条样例验收的 `avg_inference_ms` 为 15.28 / 13.72 ms（均值 14.5 ms）；120 条压力输入为 12.16 / 12.87 ms（均值 12.5 ms）。两种模型的硬件与机器负载不同，耗时不作直接高低判断。

最终产物位于 `artifacts/final/laya/`、`artifacts/final/baseline/`、`artifacts/final/analysis_validation/` 和 `artifacts/final/figures/`。当前代码已通过全量测试、Ruff、ty、编码器训练前后指纹一致性检查和离线预测复跑一致性检查。

离线预测输出为课题一提交格式（`id,pred_label,confidence,latency_ms` + `<output>.meta.json`）。同一输入与配置复跑时 `id/pred_label/confidence` 逐行一致；`latency_ms` 与 meta 中的耗时字段是真实测量（含首条 CUDA 预热），跨复跑不逐字节复现，也不以固定 SHA-256 作为验收口径。
