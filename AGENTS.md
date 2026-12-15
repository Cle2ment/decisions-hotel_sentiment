# AGENTS.md — 酒店评论情感判断

## 项目目标

完成中文酒店评论正向／负向二分类，输出预测类别及其概率。默认优化顺序为：**验证集 Macro-F1 → ECE → 单条耗时 → 工程证据**。只有在用户明确以高难测试集为最终目标时，才允许用 sample/困难集提升换取 validation 小幅下降，并在 README、AGENTS 和封版记录中标注这一例外。工程已封版，16 页课程报告已完成定稿，含中英文摘要、6 幅正文图、6 张表和文末个人贡献。报告源码、私人信息和编译产物只留本地，公开文档只放脱敏截图；本地写作与排版见 `report/README.md`。

> 2026-12-13 封版例外：经确认采用 `sample_extend` 全量混合，validation Macro-F1 0.8949（上一版 0.9089）、test 0.8932（上一版 0.8988），最终测试 sample 8/10（上一版 7/10），扩展集 Hard/Medium 明显提升。上一封版归档在 `artifacts/archive/final_before_sample_extend_20261213/`。

## 固定约束

- 数据：`vendor/ChineseNlpCorpus/datasets/ChnSentiCorp_htl_all/ChnSentiCorp_htl_all.csv`，该文件即审核版。
- 环境：Python 3.13，`laya==0.4.12`；使用 uv 管理 `code/.venv`。
- 模型：`convaiinnovations/laya-multilingual`，revision 固定为 `1720e3e3357cfe1e281542e223f8273b0890ca34`。
- 训练：冻结编码器，只训练决策头；输入长度从 512 tokens、批大小从 1～2 开始，不自行调整。
- 推理：准备阶段可从 Hugging Face 下载；最终预测必须完全离线，不调用在线 API。
- 本机目标：Windows 11、RTX 5070 Ti Laptop 12 GB。先验证 FP32，再以同口径实验决定 BF16 是否启用。

模型接口以固定 revision 和 Laya 0.4.12 的实测结果为准，不套用更新版本的手册。

## 目录职责

- `code/src/`：扁平顶层模块，数据、基线、模型、校准、指标、预测和图表（无包层级）。
- `code/scripts/`：可复现的命令行入口；核心流程不得只存在于 Notebook。
- `code/tests/`：数据、指标、校准和模型的关键测试。
- `artifacts/`：划分、权重、日志和预测等工程产物，不提交 Git。
- `report/`：课程报告，包括 16 页正文、中英文摘要与关键词、fig01–fig06 六幅图、表格、否定/转折/错例分析和文末个人贡献。源码、图表和证据只留本地；`report/main.pdf`、`report/build/`、`report/private/` 不提交。README 截图统一放在 `docs/images/`，只选不含成员信息的正文页面。
- `docs/`：操作手册、验收与性能口径、可视化说明；`docs/images/` 为 README 报告预览截图。
- `.local/`：旧版本、过程记录和非官方复核资料，仅本地。
- `data/`：`sample/` 为 10 条自测样例，`sample_extend/` 为真实困难语料（已用于当前封版训练）；`test/hotel_test_input.csv` 为 120 条离线验收输入（无官方答案/评分）。
- `docs/FINAL_RUNBOOK.md`：本机离线测试演练的操作手册；验收、性能与工作台说明见同目录其他文档。
- `visualization/`：本地结果工作台前端与静态产物，经单一常驻推理服务运行。
- `plan/`：本地实施计划；需求或决策变化时同步更新。
- `references/`：课程要求原文，保持只读。
- `vendor/`：外部数据子模块，不直接修改其内容。

## 实验规则

- 原始数据保持只读；划分使用固定随机种子，保存样本 ID、审计结果和源文件 SHA-256。
- train 仅用于训练，validation 用于模型选择和概率校准，test 仅用于最终评价。
- 任何模型、阈值、校准器或语言分析规则都不得根据任何 test 输入调整。
- 基线与主模型共用划分和指标实现；统一报告 Accuracy、Macro-F1、两类召回率、15 等宽箱 ECE 和单条耗时。
- 每次实验保存配置、随机种子、训练损失、最佳检查点、逐条预测和运行环境。
- 单条耗时使用 batch=1，保留逐条明细；模型加载时间单列，GPU 计时包含同步。
- 测试输入 CSV 为 `id,review`，程序输出固定为 `id,pred_label,confidence,latency_ms`，并同时写出 `<output>.meta.json`；样例和自测入口见 `data/`。
- 否定、转折分析同时保留量化结果和真实失败案例，不用关键词计数代替结论。
- 图表必须由最终实验产物生成，禁止手工填写未经验证的指标。

## 开发方式

- 先完成真实端到端闭环，再做小范围对照实验；每个优化必须有验证集证据。
- 封版后保持实现简单、可复现。预测口径、阈值和校准结果如有变更，先取得明确授权并重新验收。
- 修改指标、校准或数据逻辑前，先补一个能暴露问题的测试。
- 只添加当前流程实际用到的依赖，版本经本机冒烟测试后锁定。
- README 只写实际运行成功的安装和运行命令。更新文档后核对相对链接和截图。

## 验证与提交

- [开发与发布规则](CONTRIBUTING.md#开发分支与-pr)：维护者发起的低风险日常开发、已有报告撰写和小更新可直推主线；首次新增功能或工作流程、高风险重构和新模型版本训练须走分支与 PR。提交和推送仍须有本次授权；分支清理按同一规则执行。
- 行为准则见 `CODE_OF_CONDUCT.md`。

在 `code/` 下按改动范围运行：

```bash
uv run pytest -q
uv run ruff check .
uv run ty check src tests
```

模型改动还需验证：指定 revision 加载、编码器冻结、训练保存／加载、校准和断网预测。输出文件需检查行数、ID、标签集合及概率范围。

采用小步 atomic commit，每个提交只包含一类目的；提交前检查实际文件清单和 `git diff --check`。权重、数据缓存、虚拟环境和临时产物留在 `artifacts/` 或已忽略目录，不提交凭据。报告 PDF、LaTeX 编译产物、私有成员信息和含姓名的截图不得进入 Git；预览截图提交前确认不含个人信息。
