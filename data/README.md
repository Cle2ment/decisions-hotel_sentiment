# 酒店评论情感判断：测试数据

## 1. 目录

| 目录 | 内容 |
|---|---|
| `sample/` | 最终测试提供的 10 条样例：输入、参考答案、输出格式样例 |
| `test/` | [教师提供的 120 条正式输入](test/hotel_test_input.csv)，不含正式答案 |
| `sample_extend/` | 真实中文酒店评论困难扩展集；当前封版训练集 + 困难诊断 |

### `sample/`

| 文件 | 说明 |
|---|---|
| `sample/input.csv` | 测试输入样式示例，UTF-8 CSV，固定 `id,review` |
| `sample/answer.csv` | 对应参考答案（仅用于样例自测，不参与训练或调参） |
| `sample/output.csv` + `sample/output.csv.meta.json` | 程序输出格式示例 |

正式测试输入使用相同格式；当前样例不代表正式成绩。本地复核用的参考标注不是教师答案，不随仓库分发。
样例来源与用法见 [`sample/README.md`](sample/README.md)。

### `sample_extend/`

真实中文酒店评论扩展集，包含 `input.csv`、带来源的 `answer.csv`、
与最终测试样例六列一致的 `answer_strict.csv`、`metadata.csv`、`train/validation/test`
和来源/许可清单。它**不是**正式最终测试集，标签来自公开语料口径，不是人工金标。
当前封版使用其 `train` 划分参与训练；`validation/test` 只作扩展集诊断。
详见 [`sample_extend/README.md`](sample_extend/README.md)。

## 2. 输入与输出格式

**测试输入（`sample/input.csv`，UTF-8 CSV，固定 2 列：`id,review`）**：

```csv
id,review
SAMPLE1_01,离地铁站走路不到三分钟，前台小姑娘笑脸相迎还免费升了高楼层，房间干爽整洁，出差住得很省心。
SAMPLE1_05,"傍晚办入住时赶上会议团排了十多分钟队确实有点烦，不过进房间后发现湖景开阔、床垫极舒服，第二天现煮的早餐也很惊喜，总体非常满意。"
```

要求：

- `id` 唯一且顺序固定；
- `review` 为评论文本；
- 正式评测输入为同格式 120 条，不需要答案列。

**程序批量输出（`sample/output.csv`，固定列：`id,pred_label,confidence,latency_ms`）**：

```csv
id,pred_label,confidence,latency_ms
SAMPLE1_01,1,0.9620,15.80
SAMPLE1_02,0,0.9510,16.10
```

- `pred_label`：`1` 正向，`0` 负向；
- `confidence`：预测类别的校准后概率，范围 `[0.0, 1.0]`；
- `latency_ms`：该行真实推理耗时；
- 同目录同时写出 `<output>.meta.json`，键为
  `topic,num_samples,batch_size,device,model_load_sec,inference_sec,avg_inference_ms`。

## 3. 样例自测命令

在 `code/` 下：

```bash
# 格式检查
uv run python scripts/evaluate_sample.py --topic 1 --check-only \
    --input ../data/sample/input.csv \
    --submissions my_team=../artifacts/sample/pred_a.csv

# 用参考答案计算 Accuracy / Macro-F1 / 两类召回 / ECE-15
uv run python scripts/evaluate_sample.py --topic 1 \
    --answer ../data/sample/answer.csv \
    --submissions my_team=../artifacts/sample/pred_a.csv
```

完整离线演练见 [docs/FINAL_RUNBOOK.md](../docs/FINAL_RUNBOOK.md)。
