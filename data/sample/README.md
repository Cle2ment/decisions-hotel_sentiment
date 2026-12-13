# 最终测试样例（10 条）

本目录是最终测试的课题一样例文件的本地归档，**只用于格式验证与样例自测，不参与训练或调参**。

## 文件

| 文件 | 说明 |
|---|---|
| `input.csv` | 测试输入示例，UTF-8 CSV，固定 `id,review` |
| `answer.csv` | 对应参考答案，含 `label`、`category`、`difficulty` |
| `output.csv` | 输出格式示例（`id,pred_label,confidence,latency_ms`） |
| `output.csv.meta.json` | 输出 meta 格式示例 |

## 来源

来自最终测试提供的课题一样例包；Git 历史中最初提交为：

```text
ec814a5 data: add teacher topic1 sample files
```

最初位于 `data/topic1/`，后扁平化到 `data/`，现在归档到 `data/sample/`。

## 使用

在 `code/` 下：

```bash
uv run python scripts/evaluate_sample.py --topic 1 --check-only \
    --input ../data/sample/input.csv \
    --submissions my_team=../artifacts/sample/pred_a.csv

uv run python scripts/evaluate_sample.py --topic 1 \
    --answer ../data/sample/answer.csv \
    --submissions my_team=../artifacts/sample/pred_a.csv
```

样例不是正式 120 条 Test_Set；`answer.csv` 只用于诊断，不能用于选择模型、阈值或规则。
