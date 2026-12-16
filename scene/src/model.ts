import replay from '../data/replay.json';

export type Run = (typeof replay.runs)[number];

export interface ScoreRow {
  products: number[];
  positive: number;
  negative: number;
  positiveCount: number;
  negativeCount: number;
  sum: number;
  score: number;
}

export const data = replay;
if (data.runs.length !== 2 || data.width !== 768 || data.weights.length !== data.width) {
  throw new Error('评分回放需要两条评论和一组 768 维共享权重');
}
export const runs: [Run, Run] = [data.runs[0], data.runs[1]];
export const totalParams = data.frozen + data.trainable;
export const embeddingParams = data.vocab * data.width;

// 只按已完成的维度计数；进度回拖时也从原始乘积重算，不累积动画误差。
export function partial(row: Pick<ScoreRow, 'products'>, count: number) {
  const end = Math.min(row.products.length, Math.floor(count));
  let positive = 0;
  let negative = 0;
  for (let i = 0; i < end; i++) {
    const value = row.products[i];
    if (value > 0) positive += value;
    if (value < 0) negative += value;
  }
  return { positive, negative, sum: positive + negative };
}

function scoreRow(run: Run): ScoreRow {
  if (
    run.inputs.length !== data.width || run.orders.length !== 2 ||
    run.logits?.length !== 2 || run.layers.length !== 24
  ) {
    throw new Error(`回放数据不完整：${run.text}`);
  }
  const products = run.inputs.map((x, i) => x * data.weights[i]);
  const totals = partial({ products }, products.length);
  const score = totals.sum + data.bias;
  // 原始前向使用 FP32；动画以 JS 双精度重排加法，沿用采集脚本容差。
  if (!Number.isFinite(score - run.score) || Math.abs(score - run.score) > 1e-5) {
    throw new Error(`点积与采集分数不一致：${run.text}`);
  }
  return {
    products,
    ...totals,
    positiveCount: products.filter(v => v > 0).length,
    negativeCount: products.filter(v => v < 0).length,
    score,
  };
}

export const rows: [ScoreRow, ScoreRow] = [scoreRow(runs[0]), scoreRow(runs[1])];
const differences = rows[0].products.map((v, i) => Math.abs(rows[1].products[i] - v));
export const largest = differences.indexOf(Math.max(...differences));

export function cancel(row: ScoreRow, t: number) {
  const removed = Math.min(row.positive, -row.negative) * Math.min(1, Math.max(0, t));
  return { positive: row.positive - removed, negative: row.negative + removed, removed };
}

const integers = new Intl.NumberFormat('zh-CN');
export const whole = (value: number) => integers.format(value);
export const pct = (value: number, digits = 2) => `${(value * 100).toFixed(digits)}%`;
