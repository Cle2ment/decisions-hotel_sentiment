# 酒店评论情感判断：测试数据示例

## 1. 目录

| 目录 | 内容 |
|---|---|
| `sample/` | 10 条自测样例：输入、参考答案、输出格式样例 |
| `test/` | 120 条离线验收输入 [hotel_test_input.csv](test/hotel_test_input.csv)，不含官方答案或评分 |
| `sample_extend/` | 真实中文酒店评论困难扩展集；当前封版训练集 + 困难诊断 |

### `sample/`

| 文件 | 说明 |
|---|---|
| `sample/input.csv` | 测试输入样式示例，UTF-8 CSV，固定 `id,review` |
| `sample/answer.csv` | 对应参考答案（仅用于样例自测，不参与训练或调参） |
| `sample/output.csv` | 输出格式示例（另见 `sample/output.csv.meta.json`） |

样例只用于格式验证和样例诊断，不代表正式成绩。来源与用法见 [`sample/README.md`](sample/README.md)。

### `test/`

`test/hotel_test_input.csv` 有 120 条、固定两列 `id,review`，已用于本地离线运行验证。本地自行整理的参考标注不随仓库分发，也不是官方答案。

### `sample_extend/`

真实中文酒店评论扩展集，包含 `input.csv`、带来源的 `answer.csv`、六列标注 `answer_strict.csv`、`metadata.csv`、`train/validation/test` 以及来源和许可清单。它不是正式最终测试集，标签来自公开语料口径，并由小组完成人工审核。当前封版只用其中的 `train` 划分训练，`validation/test` 仅用于扩展集诊断，详见 [`sample_extend/README.md`](sample_extend/README.md)。

正式 120 条输入沿用 `sample/input.csv` 的两列格式，不需要答案列。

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
- 正式 120 条离线验收输入见 [`test/hotel_test_input.csv`](test/hotel_test_input.csv)，不需要答案列。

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
