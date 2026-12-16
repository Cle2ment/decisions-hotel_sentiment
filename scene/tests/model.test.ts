import { expect, test } from 'bun:test';
import { cancel, data, largest, partial, rows, runs } from '../src/model';

test('每一项都使用同一列权重；手动分组求和与原始评分器一致', () => {
  expect(data.width).toBe(768);
  for (const [index, row] of rows.entries()) {
    const run = runs[index];
    const products = run.inputs.map((x, i) => x * data.weights[i]);
    expect(row.products).toEqual(products);
    expect(row.positiveCount).toBe(products.filter(v => v > 0).length);
    expect(row.negativeCount).toBe(products.filter(v => v < 0).length);
    expect(row.score).toBeCloseTo(run.score, 5);
    expect(row.score).toBeCloseTo(row.sum + data.bias, 12);
    expect(row.sum).toBeCloseTo(products.reduce((a, b) => a + b, 0), 12);
  }
});

test('任意时刻暂停或回拖时只累计已展示的维度，零不归入正负两组', () => {
  for (const row of rows) {
    for (const count of [0, 1, 238, 239, 768, 465, 0]) {
      const prefix = row.products.slice(0, count);
      const part = partial(row, count);
      expect(part.positive).toBeCloseTo(prefix.reduce((s, x) => s + Math.max(0, x), 0), 12);
      expect(part.negative).toBeCloseTo(prefix.reduce((s, x) => s + Math.min(0, x), 0), 12);
      expect(part.sum).toBeCloseTo(prefix.reduce((s, x) => s + x, 0), 12);
    }
  }
});

test('等量抵消不改变净和，正、负、恰好相抵三种结果都成立', () => {
  for (const [positive, negative] of [[6, -2], [2, -6], [2, -2], [0, 0]]) {
    const row = { ...rows[0], positive, negative, sum: positive + negative };
    for (const t of [0, 0.25, 0.5, 1]) {
      const left = cancel(row, t);
      expect(left.removed).toBe(Math.min(positive, -negative) * t);
      expect(left.positive + left.negative).toBe(row.sum);
      expect(left.positive).toBeGreaterThanOrEqual(0);
      expect(left.negative).toBeLessThanOrEqual(0);
    }
    expect(cancel(row, 1).positive).toBe(Math.max(0, row.sum));
    expect(cancel(row, 1).negative).toBe(Math.min(0, row.sum));
  }
});

test('差值最大的一维按乘积选出，所有变化之和与两句原始分数之差一致', () => {
  const delta = rows[1].products.map((v, i) => v - rows[0].products[i]);
  expect(Math.abs(delta[largest])).toBe(Math.max(...delta.map(Math.abs)));
  expect(delta.reduce((s, x) => s + x, 0)).toBeCloseTo(runs[1].score - runs[0].score, 5);
});

test('两种选项顺序都先把正负原始分数换成正向概率，再求均值', () => {
  for (const run of runs) {
    expect(run.logits[0].positive).toBe(run.score);
    const probabilities = run.logits.map(({ positive, negative }) =>
      1 / (1 + Math.exp((negative - positive) / data.temperature)));
    expect(probabilities[0]).toBeCloseTo(run.orders[0], 12);
    expect(probabilities[1]).toBeCloseTo(run.orders[1], 12);
    expect((probabilities[0] + probabilities[1]) / 2).toBeCloseTo(run.laya, 12);
    expect(Math.max(run.laya, 1 - run.laya) < data.threshold).toBe(run.fallback);
    expect(Number((run.fallback ? run.baseline : run.laya) >= 0.5)).toBe(run.label);
  }
});
