# 手动测试说明

本说明覆盖代码、训练、评测和离线预测的手动验证。离线测试演练见 [FINAL_RUNBOOK.md](FINAL_RUNBOOK.md)，课程报告的写作与排版见 [`report/README.md`](../report/README.md)（报告源文件仅本地保留）。以下命令默认使用 **PowerShell 7（pwsh）**。

## 1. 准备一次环境

在仓库根目录执行：

```powershell
git submodule update --init --recursive
Set-Location code
uv sync --locked
```

检查 Python、PyTorch、CUDA 和 Laya：

```powershell
uv run python -c "import platform,torch,laya; print('Python:',platform.python_version()); print('PyTorch:',torch.__version__); print('CUDA:',torch.version.cuda,torch.cuda.is_available()); print('Laya:',laya.__version__)"
```

应看到：Python 3.13.x、PyTorch 2.11.0+cu128、CUDA 可用、Laya 0.4.12。

## 2. 最快验证：测试与模型冒烟

```powershell
uv run --locked python -m pytest -q
uv run --locked ruff check .
uv run --locked ty check src tests
uv run python scripts/smoke_model.py --device cuda
```

通过标准：

- pytest 全部通过，Ruff、ty 无错误；
- 冒烟末尾出现 `SMOKE OK`；
- 加载路径包含指定 revision：`1720e3e3357cfe1e281542e223f8273b0890ca34`；
- 正向测试评论输出 `prediction=1`；
- 显示冻结参数与可训练参数数量。

首次冒烟会从 Hugging Face 下载约 647 MB 模型文件，之后使用本地缓存。

## 3. 验证数据处理与传统基线

在 `code/` 下执行：

```powershell
uv run python scripts/prepare_data.py --input ../vendor/ChineseNlpCorpus/datasets/ChnSentiCorp_htl_all/ChnSentiCorp_htl_all.csv --output-dir ../artifacts/data
uv run python scripts/run_baseline.py --data-dir ../artifacts/data --output-dir ../artifacts/manual_baseline --ngram-range 1 3 --C 4.0
```

检查 `../artifacts/data/audit.json`：

- `total_rows = source_rows = 7766`；
- train／validation／test 分别为 6213／777／776 条；
- 三个 `cross_split_text_overlap` 均为 0；
- 所有 `checks` 均为 `true`。

基线输出位于 `../artifacts/manual_baseline/`。最终参考结果：validation Macro-F1 约 0.8965，test Macro-F1 约 0.8943；小幅环境差异可接受。

## 4. 完整训练、校准与评测

使用独立目录，避免覆盖已有实验：

```powershell
uv run python scripts/train_laya.py --out ../artifacts/runs/manual --epochs 6 --head-lr 0.0005 --micro-batch 1 --shuffle-options --device cuda
```

训练结束后检查 `../artifacts/runs/manual/`：

- `head.pt`：最佳决策头；
- `config.json`：模型 revision、512 tokens、训练配置、编码器指纹和双顺序推理配置；
- `history.json`：逐 step 损失和每轮验证指标；
- `temperature.json`：按双顺序概率平均口径在验证集拟合的联合温度；
- `summary.json`：最佳 epoch、验证 Macro-F1 和 ECE。

先写入低置信度回退配置（第 3 步已训练并保存基线）：

```powershell
@'
import json
from pathlib import Path
p = Path('../artifacts/runs/manual/config.json')
c = json.loads(p.read_text(encoding='utf-8'))
c['fusion'] = {
    'method': 'confidence_fallback',
    'laya_weight': 0.9,
    'baseline_weight': 0.1,
    'baseline_model': 'artifacts/manual_baseline/baseline_tfidf_logreg.joblib',
    'confidence_threshold': 0.9,
}
p.write_text(json.dumps(c, ensure_ascii=False, indent=2), encoding='utf-8')
'@ | uv run python -
```

生成验证集概率，并用保标签方式拟合校准器：

```powershell
uv run python scripts/evaluate_laya.py --run-dir ../artifacts/runs/manual --out ../artifacts/runs/manual/evaluation --splits validation --device cuda
uv run python scripts/fit_direction_calibrator.py --predictions ../artifacts/runs/manual/evaluation/validation_predictions.csv --out-dir ../artifacts/runs/manual/direction_calibration
```

把校准器接入配置：

```powershell
@'
import json
from pathlib import Path
p = Path('../artifacts/runs/manual/config.json')
c = json.loads(p.read_text(encoding='utf-8'))
c['fusion'].update({
    'calibration_method': 'direction_isotonic',
    'calibration_scope': 'all',
    'calibration_model': 'artifacts/runs/manual/direction_calibration/direction_isotonic.joblib',
})
p.write_text(json.dumps(c, ensure_ascii=False, indent=2), encoding='utf-8')
'@ | uv run python -
```

再运行统一评测：

```powershell
uv run python scripts/evaluate_laya.py --run-dir ../artifacts/runs/manual --splits validation test --device cuda
```

检查 `../artifacts/runs/manual/evaluation/` 中两个划分的：

- `validation_predictions.csv`、`test_predictions.csv`；
- `validation_metrics.json`、`test_metrics.json`。

每条预测应包含真实标签、正负概率、预测类别、置信度、正确标志和单条耗时。指标应包含 Accuracy、Macro-F1、两类召回率、15 箱 ECE 和耗时。

再验证否定／转折分析入口：

```powershell
uv run python scripts/analyze_errors.py --predictions ../artifacts/runs/manual/evaluation/validation_predictions.csv --out ../artifacts/manual/analysis
```

应生成 `slice_metrics.json`、`slice_predictions.csv` 和 `failure_cases.csv`。这些分片是规则候选，失败原因仍需人工复核，不能把字符串命中当作人工标注结论。

当前封版自 2026-12-13 起使用 sample_extend 全量混合：validation Macro-F1 约 0.8949、ECE 约 0.0096；test Macro-F1 约 0.8932、ECE 约 0.0219；10 条自测样例 8/10。这一版按高难样本优先原则选择，validation 和 test 都低于上一封版；上一封版归档在 `artifacts/archive/final_before_sample_extend_20261213/`。

### 候选矩阵的暂停与恢复

候选矩阵只在每个候选完整结束时保存决策头、温度、配置、损失和 summary。若中途停止，未完成的候选会在下次从头重跑，已完成的候选不会重复训练：

```powershell
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
uv run python scripts/run_laya_candidates.py --device cuda --resume
```

`--resume` 跳过五类产物齐全的候选，并清理后重跑不完整目录；每个候选完成后都会更新 `runner_manifest.json`。旧的候选目录已在项目清理中删除；需要复现时按上面的命令重新生成，候选产物属于本地产物，不进入 Git。

## 5. 手动输入并验证完全离线预测（提交格式）

创建三条测试评论：

```powershell
New-Item -ItemType Directory -Force -Path ../artifacts/manual | Out-Null
$csv = @'
id,review
manual-001,"房间干净，服务热情，下次还会入住。"
manual-002,"房间很脏，隔音也差，不会再来了。"
manual-003,"位置不错，但是前台服务让人失望。"
'@
Set-Content -Path ../artifacts/manual/input.csv -Value $csv -Encoding utf8
```

按统一调用格式运行两次预测（默认使用最终产物 `artifacts/final/laya`；若刚完成第 4 步，加 `--run-dir ../artifacts/runs/manual` 改为验证自训模型）：

```powershell
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
uv run python scripts/predict.py --topic 1 --input ../artifacts/manual/input.csv --output ../artifacts/manual/predictions_a.csv --batch_size 1 --device cuda
uv run python scripts/predict.py --topic 1 --input ../artifacts/manual/input.csv --output ../artifacts/manual/predictions_b.csv --batch_size 1 --device cuda
```

输出为固定 4 列 `id,pred_label,confidence,latency_ms`，同目录写 `predictions_a.csv.meta.json`（键：`topic,num_samples,batch_size,device,model_load_sec,inference_sec,avg_inference_ms`）。`latency_ms` 与 meta 耗时是真实测量（含首条 CUDA 预热），跨复跑不逐字节一致；一致性验收只针对 `id,pred_label,confidence`：

```powershell
Get-Content ../artifacts/manual/predictions_a.csv
@'
import pandas as pd
a = pd.read_csv('../artifacts/manual/predictions_a.csv', encoding='utf-8-sig')
b = pd.read_csv('../artifacts/manual/predictions_b.csv', encoding='utf-8-sig')
assert list(a.columns) == ['id', 'pred_label', 'confidence', 'latency_ms']
assert len(a) == 3 and a.id.is_unique
assert set(a.pred_label) <= {0, 1}
assert a.confidence.between(0.5, 1).all()
assert (a.latency_ms >= 0).all()
assert a[['id', 'pred_label', 'confidence']].equals(
    b[['id', 'pred_label', 'confidence']]
)
print('PREDICTION CHECK OK')
'@ | uv run python -
```

通常前两条分别预测正向、负向；第三条用于观察转折评论，不把人工预期当作程序正确性的唯一判据。

用样例做端到端格式校验与答案自测（`data/sample/` 为 10 条样例；正式输入 `data/test/hotel_test_input.csv` 为同格式 120 条，无官方答案/评分）：

```powershell
uv run python scripts/evaluate_sample.py --topic 1 --check-only --input ../data/sample/input.csv --submissions my_team=../artifacts/sample/pred_a.csv
uv run python scripts/evaluate_sample.py --topic 1 --check-only --input ../data/sample/input.csv --submissions official=../data/sample/output.csv
uv run python scripts/evaluate_sample.py --topic 1 --answer ../data/sample/answer.csv --submissions my_team=../artifacts/sample/pred_a.csv --out ../artifacts/sample/self_eval.json
```

`--check-only` 校验输出列、行数、id 顺序、标签集合、概率范围、latency 与 meta 字段一致性，`data/sample/output.csv` 也必须通过；带 `--answer` 时输出 Accuracy、Macro-F1、两类召回率、15 箱 ECE 及 category/difficulty 分层 Accuracy（指标复用 `metrics`）。`data/sample/answer.csv` 仅用于样例自测，不参与训练或调参。

## 6. 可选：检查报告用图的生成工程

```powershell
uv run python scripts/generate_figures.py --run-dir ../artifacts/final/laya --baseline-dir ../artifacts/final/baseline --output-dir ../artifacts/manual/figures
```

这一步会生成训练损失、混淆矩阵、可靠性图和指标对比四张 PNG，只检查工程绘图是否正常。课程报告正文另用本地 `report/scripts/make_report_figures.py` 生成 6 幅矢量图，包括推理流程、概率校准和扩展诊断对比，详见 [`report/assets/figures/README.md`](../report/assets/figures/README.md)。

## 7. 常见问题

- **VSCode 提示无法解析 `joblib` 等导入**：先执行 `uv sync --locked`，再重新加载窗口。仓库根目录的 `ty.toml` 已用相对路径指定 `code/.venv`，无需创建 `.vscode/settings.json`。
- **CUDA 显示 False**：不要改批大小或换模型；先确认 `uv sync --locked` 成功，且 PyTorch 为 `2.11.0+cu128`。
- **离线时提示快照不存在**：先联网运行一次 `smoke_model.py`，确认下载完整后再离线预测。
- **显存不足**：关闭其他占显存的程序，保持 `--micro-batch 1`；不要偏离课程输入配置。
- **空评论、纯空白或 CSV 空字段**：不调用 Laya，进入基线回退和保标签校准；当前最终配置下不再保证置信度恒为 0.5，以程序实际输出为准。
- **手动训练结果略有波动**：以验证集选优和完整日志为准，不用测试集反复调参；正式复验使用已保存的决策头和温度。
