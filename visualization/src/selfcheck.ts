/**
 * 状态/计时/摘要归一化自检（开发期检查，不进入 static/app.js 构建产物）。
 *
 * 验证 extractTiming / extractSummary 对真实 worker 结构
 * （summary.worker.timing 与 summary.worker.summary.meta_content）与
 * 旧字段形状（detail 顶层 timing/meta 等）的兼容性。
 * 关键验收：model_reused=true 必须被识别为「模型复用」而不是「后端未提供」。
 * 同时验证答案 CSV 预检与评分结果解析（POST /api/runs/{id}/score 的响应契约）。
 *
 * 运行：npm run check（esbuild 打包为 CJS 后由 node 执行；断言失败抛错、非零退出）。
 */

import { extractTiming, extractSummary, normalizeStatus } from './run-panel';
import { inspectAnswer, parseScore } from './score';
import type { WorkerResponse, WorkerReport, WorkerTiming, WorkerMetaContent, WorkerSummaryBlock, WorkerPaths, WorkerServiceStartup } from './types';

/* 按类型定义构造真实 worker 响应 fixture（server.py verbatim 存入 run_state.summary.worker）。 */
const workerReport: WorkerReport = {
  run_id: '20261211-101500-abc123',
  mode: 'sample',
  status: 'ok',
  rows: 10,
  model_reused: true,
  paths: {
    run_dir: 'artifacts/ui_runs/20261211-101500-abc123',
    input: 'artifacts/ui_runs/20261211-101500-abc123/input.csv',
    csv: 'artifacts/ui_runs/20261211-101500-abc123/output.csv',
    meta: 'artifacts/ui_runs/20261211-101500-abc123/output.csv.meta.json',
    run_meta: 'artifacts/ui_runs/20261211-101500-abc123/run_meta.json',
  } satisfies WorkerPaths,
  timing: {
    format_validation_sec: 0.0123,
    inference_sec: 4.5678,
    total_wall_sec: 15.5001,
  } satisfies WorkerTiming,
  service_startup: {
    started_at_utc: '2026-12-11T02:15:00Z',
    model_load_sec: 9.12,
    warmup_sec: 0.45,
    startup_total_sec: 9.7,
  } satisfies WorkerServiceStartup,
  summary: {
    rows: 10,
    output: 'artifacts/ui_runs/20261211-101500-abc123/output.csv',
    meta: 'artifacts/ui_runs/20261211-101500-abc123/output.csv.meta.json',
    meta_content: {
      topic: 7,
      num_samples: 10,
      batch_size: 1,
      device: 'cuda',
      model_load_sec: 9.12,
      inference_sec: 4.5678,
      avg_inference_ms: 456.78,
      model_reused: true,
      service_startup_sec: 9.7,
    } satisfies WorkerMetaContent,
    empty_review_fallback_count: 0,
    decision_threshold: 0.5,
    model_reused: true,
  } satisfies WorkerSummaryBlock,
};

const realShape: WorkerResponse = {
  status: 'success',
  run_dir: 'artifacts/ui_runs/20261211-101500-abc123',
  summary: { worker: workerReport },
};

/* 旧字段形状：timing/meta 直接位于顶层（历史 UI 兼容路径）。 */
const legacyFlat: WorkerResponse = {
  status: 'success',
  timing: { total_wall_sec: 12.5, inference_sec: 2.25 },
  meta: { model_reused: true, model_load_sec: 8.8, avg_inference_ms: 225, batch_size: 2, device: 'cpu' },
  n_samples: 5,
  run_dir: 'artifacts/ui_runs/legacy',
};

/* 无任何已知字段：全部回退为空。 */
const emptyShape: WorkerResponse = { status: 'success' };

let failures = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    failures += 1;
    console.error('FAIL ' + name + '：期望 ' + String(expected) + '，实际 ' + String(actual));
  }
}

/* 服务重启后回查遗留任务时，应走失败终态，而不是继续轮询。 */
const interrupted = normalizeStatus({ status: 'interrupted' });
eq('interrupted.state', interrupted.state, 'failed');
eq('interrupted.terminal', interrupted.terminal, true);
eq('running.terminal', normalizeStatus({ status: 'running' }).terminal, false);

/* --- 真实结构（summary.worker.*） --- */
const t1 = extractTiming(realShape);
eq('real.wallSec', t1.wallSec, 15.5001);
eq('real.validationSec', t1.validationSec, 0.0123);
eq('real.inferenceSec', t1.inferenceSec, 4.5678);
eq('real.avgMs', t1.avgMs, 456.78);
eq('real.modelReused', t1.modelReused, true);
eq('real.modelLoadSec', t1.modelLoadSec, 9.12);
eq('real.serviceStartSec', t1.serviceStartSec, 9.7);
eq('real.batchSize', t1.batchSize, 1);
eq('real.device', t1.device, 'cuda');
eq('real.precision', t1.precision, null);

const s1 = extractSummary(realShape);
eq('real.summary.n', s1.n, 10);
eq('real.summary.fallback', s1.fallback, 0);
eq('real.summary.topic', s1.topic, 7);
eq('real.summary.csvPath', s1.csvPath, 'artifacts/ui_runs/20261211-101500-abc123/output.csv');
eq('real.summary.metaPath', s1.metaPath, 'artifacts/ui_runs/20261211-101500-abc123/output.csv.meta.json');
eq('real.summary.inputPath', s1.inputPath, 'artifacts/ui_runs/20261211-101500-abc123/input.csv');
eq('real.summary.runDir', s1.runDir, 'artifacts/ui_runs/20261211-101500-abc123');

/* --- 旧字段形状兼容 --- */
const t2 = extractTiming(legacyFlat);
eq('legacy.wallSec', t2.wallSec, 12.5);
eq('legacy.inferenceSec', t2.inferenceSec, 2.25);
eq('legacy.avgMs', t2.avgMs, 225);
eq('legacy.modelReused', t2.modelReused, true);
eq('legacy.modelLoadSec', t2.modelLoadSec, 8.8);
eq('legacy.batchSize', t2.batchSize, 2);
eq('legacy.device', t2.device, 'cpu');
eq('legacy.validationSec', t2.validationSec, null);

const s2 = extractSummary(legacyFlat);
eq('legacy.summary.n', s2.n, 5);
eq('legacy.summary.runDir', s2.runDir, 'artifacts/ui_runs/legacy');

/* --- 空字段：显示空值而不是崩溃 --- */
const t3 = extractTiming(emptyShape);
eq('empty.modelReused', t3.modelReused, null);
eq('empty.wallSec', t3.wallSec, null);
eq('empty.avgMs', t3.avgMs, null);

const s3 = extractSummary(emptyShape);
eq('empty.summary.n', s3.n, null);
eq('empty.summary.csvPath', s3.csvPath, null);

/* --- 答案 CSV 预检：至少 id、label，允许其他列与 BOM --- */
const answerOk = inspectAnswer('\ufeffid,review,label,label_text,category\r\nSAMPLE1_01,很好,1,正向,basic\r\nSAMPLE1_02,很差,0,负向,basic\r\n', true);
eq('answer.ok.fatal', answerOk.fatal, false);
eq('answer.ok.n', answerOk.n, 2);
eq('answer.ok.hasBom', answerOk.hasBom, true);
eq('answer.ok.header', answerOk.header.join('|'), 'id|review|label|label_text|category');

const answerNoLabel = inspectAnswer('id,review\nA1,很好\n');
eq('answer.missingLabel.fatal', answerNoLabel.fatal, true);
eq('answer.missingLabel.n', answerNoLabel.n, 1);

const answerEmpty = inspectAnswer('id,label\n');
eq('answer.noRows.fatal', answerEmpty.fatal, true);

const answerDup = inspectAnswer('id,label\nA1,1\nA1,0\nA2,负向\n');
eq('answer.dup.fatal', answerDup.fatal, false);
eq('answer.dup.warn', answerDup.issues.some((i) => i.level === 'warn' && i.text.indexOf('重复') >= 0), true);
eq('answer.dup.labelAlias', answerDup.issues.some((i) => i.level === 'warn' && i.text.indexOf('label 不是') >= 0), false);

/* --- 评分结果解析：POST /api/runs/{id}/score 的响应契约 --- */
const scorePayload = {
  run_id: '20261213-193000-abc123',
  mode: 'formal',
  input_filename: 'test_set.csv',
  answer_filename: 'answer.csv',
  answer_sha256: 'a'.repeat(64),
  metrics: {
    n_samples: 120,
    threshold: 0.5,
    accuracy: 0.9,
    macro_f1: 0.895,
    negative_recall: 0.88,
    positive_recall: 0.92,
    negative_support: 58,
    positive_support: 62,
    ece: 0.0312,
    ece_n_bins: 15,
    latency: { count: 120, mean_ms: 12.5, std_ms: 1.2, min_ms: 10.1, median_ms: 12.2, p95_ms: 15.9, max_ms: 20.4 },
  },
  confusion: { tn: 51, fp: 7, fn: 5, tp: 57 },
  errors: [
    { id: 'T_007', review: '房间不干净', label: 0, pred_label: 1, confidence: 0.71, latency_ms: 13.4, has_negation: true, has_contrast: false },
    { id: 'T_031', review: '虽然贵但值得', label: 1, pred_label: 0, confidence: 0.62, latency_ms: 11.9, has_negation: false, has_contrast: true },
  ],
};
const sc = parseScore(scorePayload, '20261213-193000-abc123', 'answer.csv');
eq('score.runId', sc.runId, '20261213-193000-abc123');
eq('score.mode', sc.mode, 'formal');
eq('score.inputFilename', sc.inputFilename, 'test_set.csv');
eq('score.answerFilename', sc.answerFilename, 'answer.csv');
eq('score.answerSha256', sc.answerSha256, 'a'.repeat(64));
eq('score.n', sc.metrics.n, 120);
eq('score.accuracy', sc.metrics.accuracy, 0.9);
eq('score.macroF1', sc.metrics.macroF1, 0.895);
eq('score.negRecall', sc.metrics.negRecall, 0.88);
eq('score.posRecall', sc.metrics.posRecall, 0.92);
eq('score.ece', sc.metrics.ece, 0.0312);
eq('score.eceBins', sc.metrics.eceBins, 15);
eq('score.latMean', sc.metrics.latency.mean, 12.5);
eq('score.latMedian', sc.metrics.latency.median, 12.2);
eq('score.latP95', sc.metrics.latency.p95, 15.9);
eq('score.latMin', sc.metrics.latency.min, 10.1);
eq('score.latMax', sc.metrics.latency.max, 20.4);
eq('score.fp', sc.confusion.fp, 7);
eq('score.fn', sc.confusion.fn, 5);
eq('score.tn', sc.confusion.tn, 51);
eq('score.tp', sc.confusion.tp, 57);
eq('score.errors', sc.errors.length, 2);
eq('score.err0.id', sc.errors[0].id, 'T_007');
eq('score.err0.label', sc.errors[0].label.code, 0);
eq('score.err0.pred', sc.errors[0].pred.code, 1);
eq('score.err0.kind', sc.errors[0].kind, 'fp');
eq('score.err0.conf', sc.errors[0].conf, 0.71);
eq('score.err0.latency', sc.errors[0].latency, 13.4);
eq('score.err0.negation', sc.errors[0].negation, true);
eq('score.err0.contrast', sc.errors[0].contrast, false);
eq('score.err1.kind', sc.errors[1].kind, 'fn');
eq('score.err1.review', sc.errors[1].review, '虽然贵但值得');
eq('score.raw.passthrough', (sc.raw as Record<string, unknown>).answer_filename, 'answer.csv');

/* 字段缺失时保持 null（界面显示「—」），不抛错。 */
const scEmpty = parseScore({ run_id: 'r1' }, 'r1', 'a.csv');
eq('score.empty.accuracy', scEmpty.metrics.accuracy, null);
eq('score.empty.latency', scEmpty.metrics.latency.mean, null);
eq('score.empty.confusion', scEmpty.confusion.fp, null);
eq('score.empty.errors', scEmpty.errors.length, 0);

if (failures > 0) {
  throw new Error('归一化自检失败：' + failures + ' 项断言未通过');
}
console.log('状态、计时和摘要归一化自检通过（中断终态、真实 worker 结构、旧字段形状与空回退）。');
console.log('答案预检与评分结果解析自检通过（BOM 与额外列、缺列、重复 id、契约字段、FP/FN 归类与空回退）。');
