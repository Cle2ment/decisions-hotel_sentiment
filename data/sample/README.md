# 最终测试样例（10 条）

本目录保存课程课题一提供的 10 条样例，**只用于格式验证和样例自测，不参与训练或调参**。

## 文件

| 文件 | 说明 |
|---|---|
| `input.csv` | 测试输入示例，UTF-8 CSV，固定 `id,review` |
| `answer.csv` | 对应参考答案，含 `label`、`category`、`difficulty` |
| `output.csv` | 输出格式示例（`id,pred_label,confidence,latency_ms`） |
| `output.csv.meta.json` | 输出 meta 格式示例 |

## 来源

这 10 条样例由课程课题一提供；`answer.csv` 只用于样例自测，不参与训练、校准或调参。正式 120 条输入另存于 [`../test/hotel_test_input.csv`](../test/hotel_test_input.csv)。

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
