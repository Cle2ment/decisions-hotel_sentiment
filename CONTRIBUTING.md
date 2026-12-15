# Contributing

本文件规定本仓库的分支、提交、验证和合并流程。行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 分支与 PR

- 功能、实验和文档改动从最新 `master` 创建分支，命名使用 `experiment/<topic>`、`fix/<topic>` 或 `docs/<topic>`。
- 分支完成后先推送到远端，再通过 `gh pr create` 创建 Pull Request；PR 描述至少包含：
  - 改动目的和范围；
  - 影响的文件或模块；
  - 实际执行的验证命令、退出状态和关键日志；
  - 指标变化；涉及模型时同时给出 validation/test/困难集结果和速度；
  - 未决项、风险和回退方式。
- **不得直接向 `master` 推送，也不得用本地 `git merge --ff-only` 绕过 PR。**
- 合并必须通过 PR 完成，保留原子提交；合并后删除远端功能分支。
- 紧急修复也需先开 PR；只有在维护者明确同意并记录原因时，才可临时直接修复 `master`，事后补 PR 记录。
- 禁止强推 `master` 或改写已推送的公共历史。

## 提交

- 每次提交只做一类事情：数据、代码、测试、文档、模型实验分开提交。
- 提交前检查实际文件清单和 `git diff --check`。
- GitHub 上只保留当前工程源码、测试、使用和复现所需资料，以及审核通过的报告源文件与图表。过程记录、中间实验、旧版本资料和本地复核数据放在 `.local/` 或 `artifacts/`；报告草稿、证据和归档留在 `report/` 的本地忽略范围内。
- 报告定稿后只解除获准发布的源文件与图表的草稿忽略规则。成员姓名、个人分工和含这些信息的编译产物始终仅本地；检查 `git diff --cached --name-only`，不要强制添加忽略路径。
- 不提交 `artifacts/`、虚拟环境、缓存、凭据、受限数据或未审核权重。
- 提交信息使用简洁的英文类型前缀，例如 `feat:`、`fix:`、`test:`、`docs:`、`chore:`。

## 验证

前端 `visualization/src/**/*.ts` 使用 `visualization/biome.json` 的 Biome `recommended` 规则；`suspicious/noPrototypeBuiltins` 关闭，因为项目 target/lib 为 ES2020，现有 4 处 `Object.prototype.hasOwnProperty.call` 是该目标下的安全写法，而规则唯一修复是 ES2022 的 `Object.hasOwn`。前端检查命令：`npm run lint`、`npm run typecheck`、`npm run check`。

在 `code/` 下按改动范围执行：

```bash
uv run pytest -q
uv run ruff check .
uv run ty check src tests
```

- 指标、校准或数据逻辑改动：先补能暴露问题的测试，再修复。
- 模型改动：验证固定 revision 加载、编码器冻结、训练保存/加载、校准和断网预测。
- 输出文件：检查行数、ID、标签集合、概率范围和 meta 字段。
- 文档改动：检查相对链接和路径是否存在。

## 数据与模型

- 原始数据只读；划分使用固定随机种子，并记录样本 ID、审计结果和源文件 SHA-256。
- train 只用于训练，validation 用于模型选择和校准，test 只用于最终评价。
- 任何模型、阈值、校准器或规则都不得根据 test 输入调整。
- 外部数据必须记录来源、许可、去重方式和标签口径；不能确认许可的数据不进入仓库。
- 最终预测必须离线运行，不调用在线 API。

## PR 合并检查清单

- [ ] 分支基于最新 `master`
- [ ] PR 描述包含目的、范围、验证命令和结果
- [ ] 全量或针对性测试通过
- [ ] Ruff、ty 通过（涉及代码时）
- [ ] 文档链接和路径有效（涉及文档时）
- [ ] 没有提交本地档案、过程记录、草稿、成员信息、缓存、凭据或受限数据
- [ ] 指标变化和回退方式已写明
