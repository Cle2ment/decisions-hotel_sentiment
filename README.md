# 酒店评论情感判断

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg?logo=github&logoColor=white)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

[![Python 3.13](https://img.shields.io/badge/Python-3.13-3776AB?logo=python&logoColor=white)](https://docs.python.org/3.13/)
[![PyTorch 2.11](https://img.shields.io/badge/PyTorch-2.11-EE4C2C?logo=pytorch&logoColor=white)](https://pytorch.org/)
[![CUDA 12.8](https://img.shields.io/badge/CUDA-12.8-76B900?logo=nvidia&logoColor=white)](https://developer.nvidia.com/cuda-toolkit)
[![Laya-Multilingual](https://img.shields.io/badge/Model-Laya--Multilingual-FFCC4D?logo=huggingface&logoColor=white)](https://huggingface.co/convaiinnovations/laya-multilingual)

[![FastAPI](https://img.shields.io/badge/API-FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![TypeScript](https://img.shields.io/badge/Frontend-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![uv](https://img.shields.io/badge/Package-uv-7248B9?logo=uv&logoColor=white)](https://docs.astral.sh/uv/)

基于课程指定的 Laya-Multilingual（322M，冻结编码器、仅训练决策头），对中文酒店评论做正向／负向二分类，输出预测类别及其置信度。代码覆盖数据处理、训练、概率校准、离线预测和 CUDA Graph 推理加速；本地工作台用于查看结果、复查错例和运行预测。课程报告共 16 页。

协作与合并规则见 [CONTRIBUTING.md](CONTRIBUTING.md)，行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 报告图表预览

以下截图样例取自报告正文。

| 主结果与对照 | 训练过程与误差结构 |
|:---:|:---:|
| <img src="docs/images/report-results.png" width="420" alt="内部留出集主表与模型对比"> | <img src="docs/images/report-training-confusion.png" width="420" alt="训练损失与混淆矩阵"> |
| **概率校准** | **版本取舍与扩展语料诊断** |
| <img src="docs/images/report-calibration.png" width="420" alt="可靠性曲线与置信度分布"> | <img src="docs/images/report-extension.png" width="420" alt="扩展诊断集难度分组对比"> |

封版系统在内部留出集上的 Macro-F1 为 0.8932，15 等宽箱 ECE 为 0.0219；独立传统基线的 ECE 为 0.0656，Macro-F1 为 0.8943。引入扩展语料后，扩展诊断集的 Hard、Medium 组 Macro-F1 提高，内部留出集 Macro-F1 则下降 0.0056。

## 项目亮点

- **分类与概率校准分步处理：**推理时先对两种选项顺序取概率平均；置信度低于 0.9 时改用 TF-IDF 逻辑回归，之后只做方向保持的保序校准，不改变已判定的类别。
- **CUDA Graph 分桶加速：**常驻服务为双顺序前向预捕获 6 个长度桶，条件不满足时回退普通执行。扩展训练前的 3 轮同进程配对测试中，前向中位耗时从 23.93 ms 降到 9.30 ms，预测标签和概率保持一致；当前封版在 120 条输入上的本地离线验收平均每条 10.91 ms（预热后的常驻服务）。
- **本地工作台：**一条命令即可启动常驻推理服务和浏览器界面，查看预测明细、混淆矩阵、可靠性图和风险—覆盖分析，也可对已有预测加载参考标签重算指标；命令行和界面使用同一套预测逻辑。
- **图文报告：**报告含中英文摘要与关键词、6 幅图、6 张表、否定／转折与典型错例分析，以及文末个人贡献；各工具的使用说明见 [docs/](docs/)。

## 固定约束

- 数据：`vendor/ChineseNlpCorpus` 中的 ChnSentiCorp_htl_all 审核版。
- 环境：Python 3.13，`laya==0.4.12`。
- 模型：`convaiinnovations/laya-multilingual`，revision `1720e3e3357cfe1e281542e223f8273b0890ca34`。
- 训练：冻结编码器，仅训练决策头；输入长度 512 tokens，微批大小为 1（封版通过 32 步梯度累积优化）。
- 评价：以 Macro-F1 为主，兼顾 Accuracy、两类召回率、15 箱 ECE 和单条耗时。
- 推理：本地离线运行，不调用在线 API。

## 目录

- `code/`：可复现的数据处理、训练、校准、评测和预测代码。
- `artifacts/`：本地数据划分、模型、日志和预测，不纳入 Git。
- `data/`：`sample/` 为 10 条自测样例，`test/hotel_test_input.csv` 为 120 条离线验收输入（无官方答案），`sample_extend/` 为真实中文酒店困难扩展集。
- `docs/`：操作手册、验收与性能口径、可视化说明及 README 预览图。
- `visualization/`：本地结果工作台的前端源码与预构建静态文件。
- `report/`：课程报告源码、图表和本地证据；仅保留在本地，编译 PDF 与个人信息不提交 Git。
- `plan/`：本地实施计划，不纳入 Git。
- `references/`：课程要求原文，只读。
- `vendor/`：数据来源子模块。

## 已验证的运行方式

在本机 Windows + RTX 5070 Ti 环境，从仓库根目录执行：

```bash
cd code
uv sync --locked
uv run python scripts/smoke_model.py --device cuda
```

本地工作台可在仓库根目录运行 `pwsh -NoProfile -File code/scripts/start_visualization.ps1`，或直接双击 `demo.bat`。服务只监听本机回环地址，首次启动会加载并预热模型。

复现数据划分、基线和模型评测时，按 [手动验证手册](docs/MANUAL_TESTING.md) 使用独立输出目录。`artifacts/final/baseline/` 中是封版推理使用的回退模型，不能用独立传统基线覆盖。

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

`data/sample/` 为 10 条自测样例；`data/sample/answer.csv` 仅用于样例自测，不参与训练或调参。正式 120 条输入已位于 `data/test/hotel_test_input.csv`，只含 `id,review`，目前没有官方答案或评分。`data/sample_extend/` 为真实困难语料，其 train 划分已参与当前封版训练，不是独立测试集。

质量检查：

```bash
uv run --locked python -m pytest -q
uv run --locked ruff check .
uv run --locked ty check src tests
```

完整的训练与复验步骤见 [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md)，离线测试演练见 [docs/FINAL_RUNBOOK.md](docs/FINAL_RUNBOOK.md)，一键验收见 [docs/FINAL_ACCEPTANCE.md](docs/FINAL_ACCEPTANCE.md)。本机 120 条压力演练的 batch=1 平均耗时为 12.16～12.87 ms；正式 120 条输入已在本地离线运行一次，平均 10.91 ms/条（常驻服务 CUDA Graph，仅作运行记录，没有官方答案或评分）。本地工作台的用法见 [docs/VISUALIZATION.md](docs/VISUALIZATION.md)。[推理性能口径](docs/PERFORMANCE_PROTOCOL.md)说明了 CUDA Graph 的启用、分桶和回退规则；旧版优化试验与发布候选记录仅作本地归档。

## 最终冻结结果

当前封版为 `sample_extend 全量混合 + confidence_fallback + direction-preserving isotonic`：训练集为原 train 6,213 条加 `data/sample_extend/train.csv` 1,917 条，共 8,129 条有效训练样本；验证集和内部留出集保持原划分不动。训练时随机轮换选项顺序，推理时合并为一次 batch=2 前向并平均两种顺序的概率。当 Laya 置信度低于 0.9 时，由同批重训的 TF-IDF Logistic 决策头提供预测；其余样本使用 Laya。决策阈值保持默认 0.5，双顺序联合校准温度为 1.014603。最后只校准预测类别的置信度并强制不低于 0.5，因此预测标签不会被校准改变。模型参数训练与校准器拟合只使用 train/validation；内部留出集只用于最终评估。封版选择按高难样本优先口径进行，`data/sample/` 与 `sample_extend/test` 只作难度代理和诊断，不参与训练或参数拟合。

这次选择优先照顾高难样本：10 条自测样例从 7/10 提高到 8/10，`sample_extend/test` 的 Hard 子集 Macro-F1 从 0.6621 提高到 0.7043，Medium 从 0.8077 提高到 0.8723。代价是原分布验证集 Macro-F1 从 0.9089 降到 0.8949，内部留出集从 0.8988 降到 0.8932。上一封版完整归档在 `artifacts/archive/final_before_sample_extend_20261213/`，可以回退。

| 模型 | 划分 | Accuracy | Macro-F1 | ECE15 | 平均单条耗时 |
|---|---|---:|---:|---:|---:|
| TF-IDF(1,3) + Logistic C=4 | validation | 0.9125 | 0.8965 | 0.0721 | 0.437 ms（CPU） |
| 当前封版 | validation | 0.9112 | 0.8949 | 0.0096 | 28.4 ms（eager） |
| TF-IDF(1,3) + Logistic C=4 | 内部留出集 | 0.9111 | 0.8943 | 0.0656 | 0.450 ms（CPU） |
| 当前封版 | 内部留出集 | 0.9098 | 0.8932 | 0.0219 | 28.1 ms（eager） |
| 当前封版 | 10 条自测样例 | 0.8000 | 0.8000 | 0.2700 | 14.5 ms（CUDA Graph，两次均值） |
| 当前封版 | 扩展诊断集 | 0.8686 | 0.8324 | 0.0447 | 16.9 ms（eager 复评） |

CUDA Graph 已在常驻服务中启用。扩展训练前的同进程配对对照使用 120 条压力输入、重复 3 轮，双顺序合并前向的中位耗时从 23.93 ms 降到 9.30 ms（-61.2%），P95 从 36.15 ms 降到 10.46 ms，预测标签与概率一致。当前封版下，10 条样例两次验收的 `avg_inference_ms` 为 15.28 / 13.72 ms（均值 14.5 ms）；120 条压力输入为 12.16 / 12.87 ms（均值 12.5 ms）。压力输入与正式输入条数相同但来源不同，不同硬件、运行模式之间的耗时不作直接高低判断。

最终工程产物位于 `artifacts/final/laya/`、`artifacts/final/baseline/` 和 `artifacts/final/analysis_validation/`。当前代码已通过全量测试、Ruff、ty、编码器训练前后指纹一致性检查和离线预测复跑一致性检查。

离线预测输出为课题一提交格式（`id,pred_label,confidence,latency_ms` + `<output>.meta.json`）。同一输入与配置复跑时 `id/pred_label/confidence` 逐行一致；`latency_ms` 与 meta 中的耗时字段是真实测量（含首条 CUDA 预热），跨复跑不逐字节复现，也不以固定 SHA-256 作为验收口径。

## 许可证

- 原创源代码和脚本采用 [MITNC-1.1](LICENSE)。
- README、技术文档、课程报告及其预览截图中的原创文字由著作权人保留所有权利（All Rights Reserved）。

第三方数据集、模型、依赖项及引用材料仍适用各自的许可条款。详见[许可范围与版权声明](LICENSE)。
