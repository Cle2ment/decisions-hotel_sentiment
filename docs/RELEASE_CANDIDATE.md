# v0.1.0-rc1 发布候选

> 历史发布候选记录。此后封版已切换为 `sample_extend 全量混合 + confidence_fallback + direction-preserving isotonic`；本文的模型、测试数、验收路径和指标均为 rc1 当时值，当前状态见 `README.md` 与 [FINAL_ACCEPTANCE.md](FINAL_ACCEPTANCE.md)。

本候选将可视化工作台、常驻推理服务和 CUDA Graph 加速整合到 master。封版模型、校准、阈值和数据划分不变。后续候选版本统一采用 `v<MAJOR>.<MINOR>.<PATCH>-rc<N>` 命名。

## 包含内容

- 常驻推理服务与 CLI 客户端，启动时加载并预热一次模型；
- 中文结果分析与最终测试工作台，支持上传、运行、筛选、图表、历史与导出；
- CUDA Graph 分桶加速，输出与 eager 逐位一致；
- TypeScript + esbuild 预构建前端，正式运行不需要 npm 或联网；
- 完整启动、验收和性能结果文档。

## 整合验收

- Python 全量测试：**665 passed, 2 skipped**（2026-12-13 复验）；
- `ruff check .`、`ty check src tests`、`uv lock --check` 全部通过；
- TypeScript `typecheck`、归一化自检和 esbuild 构建通过；
- 文档本地链接检查通过，`git diff --check` 通过。

## 后续状态（2026-12-13）

- 本机最终测试验收与 `artifacts/final_acceptance/20261213-170447/` 证据目录已补齐；
- 报告分析包已完成；演示材料与最终封版仍按后续计划推进；
- rc1 之后 master 又合入中断任务处理、封版 worker 身份校验、输入字节与验收端口修复；尚未新建 rc2。

`v0.1.0-rc1` 已推送到 origin；rc1 之后 master 仍有提交，正式封版前按 [FINAL_ACCEPTANCE.md](FINAL_ACCEPTANCE.md) 重跑。
