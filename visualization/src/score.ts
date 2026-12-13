/**
 *最终测试第二阶段：答案评测。
 *
 * 预测运行完成后，选择一次已完成的运行并上传答案 CSV，由本机服务只读计算指标。
 * 答案文件只在浏览器内存中读取并提交给本机服务：不写入浏览器存储，不用于预测，
 * 也不改动原预测 CSV 与 meta.json；评分结果由用户主动下载为单独的 JSON。
 *
 * 评测期间锁定运行与答案选择；每次提交带序号，响应回来时序号或选择快照
 * 与当前不一致即丢弃，避免旧响应污染新选择。
 */

import { $, h, clear, isObj, pick, firstObj, firstArray, num, str, toBool, normalizeLabel, fmtInt, fmt4, fmtPct, fmtMs, fmtBytes, parseCSV, sha256Hex, appendKv } from './utils';
import type { AnswerInfo, CsvIssue, LabelInfo, ScoreConfusion, ScoreErrorRow, ScoreLatency, ScoreMetrics, ScoreResult, ScoreRunOption } from './types';
import { API, MAX_FILE_BYTES, POST_TIMEOUT_MS } from './constants';
import { state, renderState } from './state';
import { request, asError } from './api';
import { getRunHistory, loadRunHistory, recentSuccessful, setHistoryListener, setRunFinishedListener, issueList } from './run-panel';

/* ---------- 答案 CSV 检查 ---------- */

/**
 * 本地预检：表头至少包含 id 与 label，允许其他列。
 * 这里只做可读性提示，最终以服务端校验为准。
 */
export function inspectAnswer(text: string, hasBom?: boolean): AnswerInfo {
  const bom = !!hasBom || text.charCodeAt(0) === 0xfeff;
  const rows = parseCSV(text).filter((r) => r.some((c) => c.trim() !== ''));
  if (!rows.length) {
    return { header: [], n: 0, hasBom: bom, issues: [{ level: 'fatal', text: '文件为空，未找到任何内容。' }], fatal: true };
  }
  const header = rows[0].map((c) => c.trim());
  const lower = header.map((c) => c.toLowerCase());
  const idIdx = lower.indexOf('id');
  const labelIdx = lower.indexOf('label');
  const dataRows = rows.slice(1);
  const issues: CsvIssue[] = [];

  if (idIdx < 0 || labelIdx < 0) {
    issues.push({ level: 'fatal', text: '表头必须至少包含 id 与 label 两列；当前表头：' + (header.join(' , ') || '（空）') });
  }
  if (!dataRows.length) issues.push({ level: 'fatal', text: '没有数据行。' });

  if (idIdx >= 0 && labelIdx >= 0) {
    const seen = new Set<string>();
    let dup = 0;
    let emptyId = 0;
    let emptyLabel = 0;
    let unknown = 0;
    dataRows.forEach((r) => {
      const id = (r[idIdx] || '').trim();
      if (!id) emptyId += 1;
      if (seen.has(id)) dup += 1; else seen.add(id);
      const raw = (r[labelIdx] || '').trim();
      if (!raw) emptyLabel += 1;
      else if (normalizeLabel(raw).code === null) unknown += 1;
    });
    if (emptyId) issues.push({ level: 'warn', text: '有 ' + emptyId + ' 条记录缺少 id，服务端会按格式错误处理。' });
    if (dup) issues.push({ level: 'warn', text: '检测到 ' + dup + ' 个重复 id，服务端会按格式错误处理。' });
    if (emptyLabel) issues.push({ level: 'warn', text: '有 ' + emptyLabel + ' 条记录缺少 label。' });
    if (unknown) issues.push({ level: 'warn', text: '有 ' + unknown + ' 条 label 不是 0 / 1 或正负向写法，请确认答案文件。' });
  }
  if (text.indexOf('\ufffd') >= 0) issues.push({ level: 'warn', text: '文件似乎不是 UTF-8 编码，可能导致解析失败。' });

  if (!issues.some((i) => i.level === 'fatal' || i.level === 'warn')) {
    issues.push({ level: 'ok', text: dataRows.length + ' 条记录，表头包含 id 与 label。' });
  }
  if (bom) issues.push({ level: 'ok', text: '检测到 UTF-8 BOM：将原样提交，服务端会自动剥离。' });

  return { header: header, n: dataRows.length, hasBom: bom, issues: issues, fatal: issues.some((i) => i.level === 'fatal') };
}

/* ---------- 评分结果解析 ---------- */

function parseErrorRow(raw: unknown, index: number): ScoreErrorRow {
  const r = isObj(raw) ? raw : {};
  const id = str(pick(r, 'id', 'sample_id', 'row_id'));
  const label = normalizeLabel(pick(r, 'label', 'true_label', 'y_true'));
  const pred = normalizeLabel(pick(r, 'pred_label', 'prediction', 'pred', 'y_pred'));
  let kind: 'fp' | 'fn' | null = null;
  if (label.code === 0 && pred.code === 1) kind = 'fp';
  else if (label.code === 1 && pred.code === 0) kind = 'fn';
  return {
    id: id === null ? '#' + (index + 1) : id,
    review: str(pick(r, 'review', 'text', 'comment')) || '',
    label: label,
    pred: pred,
    conf: num(pick(r, 'confidence', 'conf', 'probability', 'prob')),
    latency: num(pick(r, 'latency_ms', 'latency')),
    negation: toBool(pick(r, 'has_negation', 'negation')),
    contrast: toBool(pick(r, 'has_contrast', 'contrast')),
    kind: kind,
  };
}

function parseLatency(raw: unknown): ScoreLatency {
  const lat = isObj(raw) ? raw : {};
  return {
    mean: num(pick(lat, 'mean_ms', 'avg_ms', 'mean', 'avg')),
    median: num(pick(lat, 'median_ms', 'p50_ms', 'median')),
    p95: num(pick(lat, 'p95_ms', 'p95')),
    min: num(pick(lat, 'min_ms', 'min')),
    max: num(pick(lat, 'max_ms', 'max')),
    count: num(pick(lat, 'count', 'n')),
  };
}

/** 把 POST /api/runs/{id}/score 的响应归一化为强类型结果；缺失字段保持 null，界面显示「—」。 */
export function parseScore(raw: unknown, requestRunId: string, requestAnswerName: string): ScoreResult {
  const root = isObj(raw) ? raw : {};
  const m = firstObj(root, ['metrics', 'result']) || {};
  const conf = firstObj(root, ['confusion', 'confusion_matrix']) || {};
  const errors = (firstArray(root, ['errors', 'error_rows', 'mistakes']) || []).map(parseErrorRow);
  const metrics: ScoreMetrics = {
    n: num(pick(m, 'n_samples', 'num_samples', 'n', 'count')),
    accuracy: num(pick(m, 'accuracy', 'acc')),
    macroF1: num(pick(m, 'macro_f1', 'macroF1', 'f1_macro')),
    negRecall: num(pick(m, 'negative_recall', 'recall_negative', 'neg_recall')),
    posRecall: num(pick(m, 'positive_recall', 'recall_positive', 'pos_recall')),
    ece: num(pick(m, 'ece')),
    eceBins: num(pick(m, 'ece_n_bins', 'n_bins', 'ece_bins')),
    latency: parseLatency(pick(m, 'latency', 'latency_ms', 'timing')),
  };
  const confusion: ScoreConfusion = {
    tn: num(pick(conf, 'tn')),
    fp: num(pick(conf, 'fp')),
    fn: num(pick(conf, 'fn')),
    tp: num(pick(conf, 'tp')),
  };
  return {
    runId: str(pick(root, 'run_id', 'id', 'runId')),
    mode: str(pick(root, 'mode', 'run_mode')),
    inputFilename: str(pick(root, 'input_filename', 'filename', 'input_name')),
    answerFilename: str(pick(root, 'answer_filename', 'answer_name')),
    answerSha256: str(pick(root, 'answer_sha256', 'sha256')),
    metrics: metrics,
    confusion: confusion,
    errors: errors,
    raw: root,
    requestRunId: requestRunId,
    requestAnswerName: requestAnswerName,
  };
}

/* ---------- 文案与格式 ---------- */

function modeText(mode: string | null): string {
  if (mode === 'formal') return '正式运行';
  if (mode === 'sample') return '样例演练';
  return mode || '—';
}

function modeChip(mode: string | null): HTMLElement {
  if (mode === 'formal') return h('span', { class: 'chip chip--formal', text: '正式运行' });
  if (mode === 'sample') return h('span', { class: 'chip chip--sample', text: '样例演练' });
  return h('span', { class: 'chip chip--muted', text: mode || '—' });
}

function fmtTime(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
}

function countText(v: number | null): string {
  return v === null ? '—' : fmtInt(v);
}

function scoreErrorText(status: number | null, detail: string): string {
  const d = detail || '后端未返回错误说明';
  if (status === 400) return '答案文件不符合要求：' + d + '。请核对表头是否包含 id 与 label，以及 id 是否与该次运行的输入一致。';
  if (status === 404) return '找不到这次运行，或本机服务尚未提供答案评测接口：' + d + '。请刷新可评测运行后重试。';
  if (status === 409) return '这次运行当前不能评测：' + d + '。请确认运行已完成，且本机服务没有其他任务占用。';
  return '评测失败：' + d;
}

/* ---------- 可评测运行 ---------- */

let runsSignature = '';
let runsDirty = false;

/** 运行历史里状态为成功的记录，加上本次会话刚完成的运行（历史接口不可用时仍可评测）。 */
function scoreRunOptions(): ScoreRunOption[] {
  const s = state.score;
  const snap = getRunHistory();
  const r = state.run;
  const currentId = r.phase === 'success' && r.runId ? r.runId : null;
  const out: ScoreRunOption[] = [];

  recentSuccessful(snap.items, snap.items.length).forEach((it) => {
    if (!it.runId) return;
    out.push({
      runId: it.runId,
      mode: it.mode,
      filename: it.filename,
      finishedAt: it.finishedAt,
      createdAt: it.createdAt,
      timeMs: it.timeMs,
      rows: it.rows,
      isCurrent: it.runId === currentId,
      isPreferred: false,
    });
  });

  if (currentId && !out.some((o) => o.runId === currentId)) {
    out.unshift({
      runId: currentId,
      mode: r.mode,
      filename: r.file ? r.file.name : null,
      finishedAt: null,
      createdAt: null,
      timeMs: null,
      rows: r.csvStats ? r.csvStats.n : null,
      isCurrent: true,
      isPreferred: false,
    });
  }

  let preferred: string | null = null;
  if (s.preferredRunId && out.some((o) => o.runId === s.preferredRunId)) {
    preferred = s.preferredRunId;
  } else if (out.length) {
    /* 没有本次运行时，推荐最近完成的一次。 */
    let best = out[0];
    out.forEach((o) => {
      if (o.timeMs !== null && (best.timeMs === null || o.timeMs > best.timeMs)) best = o;
    });
    preferred = best.runId;
  }
  out.forEach((o) => { o.isPreferred = o.runId === preferred; });
  return out;
}

function runOptionLabel(o: ScoreRunOption): string {
  const tag = o.isCurrent ? '（本次运行，推荐）' : (o.isPreferred ? '（最近完成）' : '');
  return modeText(o.mode) + ' · ' + (o.filename || '未命名输入') + ' · ' + o.runId + tag;
}

function renderScoreRuns(options: ScoreRunOption[]): void {
  const select = $<HTMLSelectElement>('#score-run');
  if (!select) return;
  const s = state.score;

  const signature = options
    .map((o) => [o.runId, o.mode || '', o.filename || '', o.isCurrent ? '1' : '0', o.isPreferred ? '1' : '0'].join('|'))
    .join('~');
  if (signature !== runsSignature || select.options.length !== options.length) {
    runsSignature = signature;
    clear(select);
    if (!options.length) select.appendChild(h('option', { value: '', text: '暂无可评测的运行' }));
    options.forEach((o) => select.appendChild(h('option', { value: o.runId, text: runOptionLabel(o) })));
  }

  let next: string | null = null;
  if (s.selectedRunId && options.some((o) => o.runId === s.selectedRunId)) next = s.selectedRunId;
  else if (options.length) next = (options.find((o) => o.isPreferred) || options[0]).runId;
  s.selectedRunId = next;
  select.value = next || '';
}

function renderRunDetail(run: ScoreRunOption | null): void {
  const box = $('#score-run-detail');
  if (!box) return;
  clear(box);
  if (!run) return;

  const dl = h('dl', { class: 'kv kv--compact' });
  appendKv(dl, '输入文件', run.filename, 'is-mono');
  appendKv(dl, '运行 ID', run.runId, 'is-mono');
  dl.appendChild(h('dt', { text: '运行方式' }));
  dl.appendChild(h('dd', null, modeChip(run.mode)));
  appendKv(dl, '完成时间', fmtTime(run.finishedAt));
  if (!run.finishedAt) appendKv(dl, '创建时间', fmtTime(run.createdAt));
  appendKv(dl, '记录数', run.rows === null ? null : fmtInt(run.rows), 'is-num');
  box.appendChild(dl);

  if (run.mode === 'sample') {
    box.appendChild(h('p', {
      class: 'score__note score__note--warn',
      text: '所选运行是样例演练：评测结果只用于验证流程，不代表正式成绩。',
    }));
  }
}

/* ---------- 答案文件卡片 ---------- */

function renderAnswerCard(): void {
  const card = $('#answer-card');
  if (!card) return;
  const f = state.score.file;
  clear(card);
  if (!f) { card.hidden = true; return; }
  card.hidden = false;

  card.appendChild(h('p', { class: 'filecard__name', text: f.name }));
  const dl = h('dl', { class: 'kv kv--compact', style: 'margin-top:.5rem' });
  appendKv(dl, '大小', fmtBytes(f.size), 'is-num');
  appendKv(dl, '记录数', fmtInt(f.info.n), 'is-num');
  appendKv(dl, '表头', f.info.header.length ? f.info.header.join(' , ') : '—', 'is-mono');
  appendKv(dl, 'SHA-256（浏览器计算）', f.sha256 || '当前环境不支持计算', 'is-mono');
  card.appendChild(dl);

  if (f.info.issues.length) card.appendChild(issueList(f.info.issues));
}

/* ---------- 控件状态 ---------- */

function updateScoreControls(options: ScoreRunOption[]): void {
  const s = state.score;
  const scoring = s.phase === 'scoring';
  const run = options.find((o) => o.runId === s.selectedRunId) || null;
  const file = s.file;
  const valid = !!file && !!file.text && !file.info.fatal;

  const submit = $<HTMLButtonElement>('#score-submit');
  submit.disabled = scoring || !run || !valid;
  submit.textContent = scoring ? '评测中…' : '提交答案并评测';
  $<HTMLButtonElement>('#pick-answer').disabled = scoring;
  $<HTMLInputElement>('#answer-input').disabled = scoring;
  $<HTMLButtonElement>('#score-runs-refresh').disabled = scoring;
  $<HTMLSelectElement>('#score-run').disabled = scoring || !options.length;
  $('#answer-dropzone').classList.toggle('is-disabled', scoring);
  $('#score-card').setAttribute('aria-busy', scoring ? 'true' : 'false');

  const hint = $('#score-hint');
  if (scoring) hint.textContent = '评测进行中，暂时不能更换运行或答案文件。';
  else if (!options.length) hint.textContent = '还没有可评测的成功运行：请先在阶段 1 完成一次预测。';
  else if (!run) hint.textContent = '请选择要评测的运行。';
  else if (!file) hint.textContent = '选择答案 CSV 后即可提交评测。';
  else if (!valid) hint.textContent = '答案文件未通过格式检查，无法提交。';
  else hint.textContent = '将用所选答案评测运行 ' + run.runId + '（' + modeText(run.mode) + '）。评测只读取该次运行的预测结果。';
}

/* ---------- 状态区：处理中 / 失败 / 空 ---------- */

function renderScoreStatus(options: ScoreRunOption[]): void {
  const box = $('#score-status');
  if (!box) return;
  const s = state.score;

  if (s.phase === 'scoring') {
    renderState(box, {
      kind: 'loading',
      title: '正在评测…',
      message: '正在用答案文件评测运行 ' + (s.selectedRunId || '—') + '，完成后自动显示指标。',
    });
    return;
  }
  if (s.phase === 'error') {
    renderState(box, {
      kind: 'error',
      title: '评测失败',
      message: scoreErrorText(s.errorStatus, s.errorDetail),
      detail: s.errorStatus ? 'HTTP ' + s.errorStatus : '',
      retry: () => { void submitScore(); },
    });
    return;
  }
  if (options.length) { clear(box); return; }

  const snap = getRunHistory();
  if (!snap.loaded) { renderState(box, { kind: 'loading' }); return; }
  if (snap.error) {
    renderState(box, {
      kind: 'error',
      title: '读取可评测运行失败',
      message: snap.error,
      retry: () => { void loadRunHistory(); },
    });
    return;
  }
  renderState(box, {
    kind: 'empty',
    title: '还没有可评测的成功运行',
    message: '先在阶段 1 完成一次预测运行；页面刷新后，也可以从运行历史里选择已完成的运行。',
  });
}

/* ---------- 评测结果 ---------- */

function labelChip(label: LabelInfo): HTMLElement {
  if (label.code === 0) return h('span', { class: 'chip chip--neg', text: '负向' });
  if (label.code === 1) return h('span', { class: 'chip chip--pos', text: '正向' });
  if (label.text && label.text !== '—') return h('span', { class: 'chip chip--muted', text: label.text });
  return h('span', { class: 'muted', text: '—' });
}

function kindChip(kind: ScoreErrorRow['kind']): HTMLElement {
  if (kind === 'fp') return h('span', { class: 'chip chip--err', title: 'FP：真实负向，被预测为正向', text: 'FP' });
  if (kind === 'fn') return h('span', { class: 'chip chip--neg', title: 'FN：真实正向，被预测为负向', text: 'FN' });
  return h('span', { class: 'muted', text: '—' });
}

interface ScoreCardSpec {
  label: string;
  value: number | null;
  fmt: (v: number) => string;
  sub: string;
  primary?: boolean;
  wide?: boolean;
}

function metricCard(spec: ScoreCardSpec): HTMLElement {
  const el = h('article', {
    class: 'metric' + (spec.primary ? ' metric--primary' : '') + (spec.wide ? ' metric--wide' : '') +
      (spec.value === null ? ' metric--missing' : ''),
  });
  el.appendChild(h('p', { class: 'metric__label', text: spec.label }));
  el.appendChild(h('p', { class: 'metric__value', text: spec.value === null ? '—' : spec.fmt(spec.value) }));
  el.appendChild(h('p', { class: 'metric__sub', text: spec.sub }));
  return el;
}

function recallSub(value: number | null, support: number | null, supportLabel: string, errLabel: string, errCount: number | null): string {
  if (value === null) return '后端未提供';
  const parts = [fmtPct(value)];
  if (support !== null) parts.push(supportLabel + ' ' + fmtInt(support) + ' 条');
  if (errCount !== null) parts.push(errLabel + ' ' + fmtInt(errCount));
  return parts.join(' · ');
}

function metricCards(r: ScoreResult): HTMLElement {
  const m = r.metrics;
  const c = r.confusion;
  const lat = m.latency;
  const negSupport = c.tn !== null && c.fp !== null ? c.tn + c.fp : null;
  const posSupport = c.tp !== null && c.fn !== null ? c.tp + c.fn : null;

  const specs: ScoreCardSpec[] = [
    {
      label: 'Macro-F1', primary: true, value: m.macroF1, fmt: fmt4,
      sub: m.macroF1 === null ? '后端未提供' : fmtPct(m.macroF1) + ' · 两类等权',
    },
    {
      label: 'Accuracy', primary: true, value: m.accuracy, fmt: fmt4,
      sub: m.accuracy === null ? '后端未提供' : fmtPct(m.accuracy) + (m.n === null ? '' : ' · ' + fmtInt(m.n) + ' 条'),
    },
    {
      label: 'ECE', primary: true, value: m.ece, fmt: fmt4,
      sub: m.ece === null ? '后端未提供' : (m.eceBins === null ? '分箱数后端未提供' : fmtInt(m.eceBins) + ' 个等宽箱') + ' · 越低越好',
    },
    {
      label: '负类召回', wide: true, value: m.negRecall, fmt: fmt4,
      sub: recallSub(m.negRecall, negSupport, '负类', 'FP', c.fp),
    },
    {
      label: '正类召回', wide: true, value: m.posRecall, fmt: fmt4,
      sub: recallSub(m.posRecall, posSupport, '正类', 'FN', c.fn),
    },
    {
      label: '单条耗时', wide: true, value: lat.mean, fmt: (v) => fmtMs(v) + ' ms',
      sub: lat.mean === null ? '后端未提供'
        : '中位 ' + (lat.median === null ? '—' : fmtMs(lat.median) + ' ms') + ' · P95 ' + (lat.p95 === null ? '—' : fmtMs(lat.p95) + ' ms'),
    },
    {
      label: '样本数', wide: true, value: m.n, fmt: fmtInt,
      sub: negSupport !== null && posSupport !== null ? '负 ' + fmtInt(negSupport) + ' / 正 ' + fmtInt(posSupport) : '本次评测样本',
    },
  ];

  const grid = h('div', { class: 'metrics score__metrics' });
  specs.forEach((spec) => grid.appendChild(metricCard(spec)));
  return grid;
}

function confusionBlock(c: ScoreConfusion): HTMLElement {
  const block = h('div', { class: 'resultblock' });
  block.appendChild(h('p', { class: 'resultblock__title', text: '混淆矩阵（行 = 真实，列 = 预测）' }));
  const table = h('table', { class: 'minitable score__conf' });
  table.appendChild(h('caption', { class: 'visually-hidden', text: '混淆矩阵：行是真实标签，列是预测标签。' }));
  table.appendChild(h('thead', null, h('tr', null,
    h('th', { scope: 'col' }, h('span', { class: 'visually-hidden', text: '真实标签' })),
    h('th', { scope: 'col', text: '预测负向' }),
    h('th', { scope: 'col', text: '预测正向' }))));
  const tb = h('tbody');
  tb.appendChild(h('tr', null,
    h('th', { scope: 'row', text: '真实负向' }),
    h('td', { text: countText(c.tn) }),
    h('td', { class: 'is-fp', text: countText(c.fp) })));
  tb.appendChild(h('tr', null,
    h('th', { scope: 'row', text: '真实正向' }),
    h('td', { class: 'is-fn', text: countText(c.fn) }),
    h('td', { text: countText(c.tp) })));
  table.appendChild(tb);
  block.appendChild(table);
  block.appendChild(h('p', { class: 'hint', text: 'FP：真实负向，被预测为正向。FN：真实正向，被预测为负向。' }));
  return block;
}

function latencyBlock(lat: ScoreLatency): HTMLElement {
  const block = h('div', { class: 'resultblock' });
  block.appendChild(h('p', { class: 'resultblock__title', text: '逐条耗时（ms）' }));
  const table = h('table', { class: 'minitable score__lat' });
  table.appendChild(h('caption', { class: 'visually-hidden', text: '逐条耗时统计：平均、中位、P95、最小与最大。' }));
  const tb = h('tbody');
  const rows: Array<[string, number | null]> = [
    ['平均', lat.mean], ['中位', lat.median], ['P95', lat.p95], ['最小', lat.min], ['最大', lat.max],
  ];
  rows.forEach((pair) => {
    tb.appendChild(h('tr', null,
      h('th', { scope: 'row', text: pair[0] }),
      h('td', { text: pair[1] === null ? '—' : fmtMs(pair[1]) })));
  });
  table.appendChild(tb);
  block.appendChild(table);
  block.appendChild(h('p', { class: 'hint', text: '耗时取自该次运行预测结果中的逐条 latency_ms，由服务端统计。' }));
  return block;
}

function clueCell(row: ScoreErrorRow): HTMLElement {
  const td = h('td', { class: 'c-clue' });
  const chips: HTMLElement[] = [];
  if (row.negation === true) chips.push(h('span', { class: 'chip chip--muted', text: '含否定' }));
  if (row.contrast === true) chips.push(h('span', { class: 'chip chip--muted', text: '含转折' }));
  if (!chips.length) {
    td.appendChild(h('span', { class: 'muted', text: row.negation === null && row.contrast === null ? '—' : '无' }));
    return td;
  }
  chips.forEach((chip) => td.appendChild(chip));
  return td;
}

function errorTable(rows: ScoreErrorRow[]): HTMLElement {
  const wrap = h('div', {
    class: 'tablewrap score__tablewrap',
    tabindex: '0',
    role: 'region',
    'aria-label': '错例列表，可横向滚动',
  });
  const table = h('table', { class: 'dtable score__errors' });
  table.appendChild(h('caption', {
    class: 'visually-hidden',
    text: '本次评测的错例：ID、原文、真实标签、预测标签、错误类型、概率、耗时与规则线索。',
  }));
  table.appendChild(h('thead', null, h('tr', null,
    h('th', { scope: 'col', class: 'c-id', text: 'ID' }),
    h('th', { scope: 'col', class: 'c-review', text: '原文' }),
    h('th', { scope: 'col', class: 'c-label', text: '真实' }),
    h('th', { scope: 'col', class: 'c-pred', text: '预测' }),
    h('th', { scope: 'col', class: 'c-res', text: '类型' }),
    h('th', { scope: 'col', class: 'c-conf', text: '概率（预测类）' }),
    h('th', { scope: 'col', class: 'c-lat', text: '耗时 (ms)' }),
    h('th', { scope: 'col', class: 'c-clue', text: '规则线索' }))));

  const tb = h('tbody');
  rows.forEach((row) => {
    const tr = h('tr', { class: 'row row--wrong' });
    tr.appendChild(h('th', { scope: 'row', class: 'c-id is-mono', text: row.id }));

    const reviewCell = h('td', { class: 'c-review' });
    if (row.review) reviewCell.appendChild(h('span', { class: 'score__review', text: row.review }));
    else reviewCell.appendChild(h('span', { class: 'muted', text: '（空评论）' }));
    tr.appendChild(reviewCell);

    tr.appendChild(h('td', { class: 'c-label' }, labelChip(row.label)));
    tr.appendChild(h('td', { class: 'c-pred' }, labelChip(row.pred)));
    tr.appendChild(h('td', { class: 'c-res' }, kindChip(row.kind)));

    const confCell = h('td', { class: 'c-conf' });
    if (row.conf === null) {
      confCell.appendChild(h('span', { class: 'muted', text: '—' }));
    } else {
      const fill = h('span', { class: 'conf__fill' });
      fill.style.setProperty('--v', String(Math.max(0, Math.min(1, row.conf))));
      confCell.appendChild(h('span', { class: 'conf' },
        h('span', { class: 'conf__track' }, fill),
        h('span', { class: 'conf__num', text: fmt4(row.conf) })));
    }
    tr.appendChild(confCell);

    tr.appendChild(h('td', { class: 'c-lat' },
      row.latency === null ? h('span', { class: 'muted', text: '—' }) : h('span', { class: 'lat', text: fmtMs(row.latency) })));
    tr.appendChild(clueCell(row));
    tb.appendChild(tr);
  });
  table.appendChild(tb);
  wrap.appendChild(table);
  return wrap;
}

function summaryText(r: ScoreResult): string {
  const m = r.metrics;
  const parts = ['评测完成'];
  if (m.n !== null) parts.push(fmtInt(m.n) + ' 条');
  parts.push('Accuracy ' + (m.accuracy === null ? '—' : fmt4(m.accuracy)));
  parts.push('Macro-F1 ' + (m.macroF1 === null ? '—' : fmt4(m.macroF1)));
  let errors = '错例列表 ' + fmtInt(r.errors.length) + ' 条';
  if (r.confusion.fp !== null && r.confusion.fn !== null) {
    errors += '（FP ' + fmtInt(r.confusion.fp) + ' · FN ' + fmtInt(r.confusion.fn) + '）';
  }
  parts.push(errors);
  return parts.join('，') + '。';
}

function downloadScoreJson(): void {
  const r = state.score.result;
  if (!r) return;
  const text = JSON.stringify(r.raw, null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'score-' + safeName(r.runId || r.requestRunId) + '-' + stamp() + '.json';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function renderScoreResult(): void {
  const box = $('#score-result');
  if (!box) return;
  const s = state.score;
  const r = s.result;
  clear(box);
  if (!r) { box.hidden = true; return; }
  box.hidden = false;

  const head = h('div', { class: 'score__resulthead' });
  const titleRow = h('div', { class: 'score__titlerow' });
  titleRow.appendChild(h('h4', { class: 'score__title', id: 'score-result-title', tabindex: '-1', text: '评测结果' }));
  titleRow.appendChild(h('div', { class: 'score__actions' },
    h('button', {
      type: 'button',
      class: 'btn btn--ghost btn--sm',
      id: 'score-download',
      text: '下载评分结果 JSON',
      onClick: downloadScoreJson,
    })));
  head.appendChild(titleRow);
  head.appendChild(h('p', { class: 'score__summary', role: 'status', text: summaryText(r) }));

  const prov = h('dl', { class: 'kv kv--compact score__prov' });
  appendKv(prov, '评测运行', r.runId || r.requestRunId, 'is-mono');
  prov.appendChild(h('dt', { text: '运行方式' }));
  prov.appendChild(h('dd', null, modeChip(r.mode)));
  appendKv(prov, '输入文件', r.inputFilename, 'is-mono');
  appendKv(prov, '答案文件', r.answerFilename || r.requestAnswerName, 'is-mono');
  appendKv(prov, '答案 SHA-256（后端）', r.answerSha256, 'is-mono');
  head.appendChild(prov);
  head.appendChild(h('p', { class: 'hint', text: '评分结果由本机服务只读计算，不保存答案文件，也不改动该次运行的预测 CSV 与 meta.json。' }));
  box.appendChild(head);

  if (r.mode === 'sample') {
    box.appendChild(h('p', {
      class: 'score__note score__note--warn',
      text: '本次评测的是样例演练运行，结果只用于验证流程，不代表正式成绩。',
    }));
  }
  const stale = r.requestRunId !== s.selectedRunId || !s.file || s.file.name !== r.requestAnswerName;
  if (stale) {
    box.appendChild(h('p', {
      class: 'score__note',
      text: '当前选择已变更，下方仍是此前评测的结果（运行 ' + r.requestRunId + ' · 答案 ' + r.requestAnswerName + '）；重新提交后更新。',
    }));
  }

  box.appendChild(metricCards(r));

  const grid = h('div', { class: 'score__grid' });
  grid.appendChild(confusionBlock(r.confusion));
  grid.appendChild(latencyBlock(r.metrics.latency));
  box.appendChild(grid);

  const errBlock = h('div', { class: 'resultblock' });
  errBlock.appendChild(h('p', { class: 'resultblock__title', text: '错例列表（' + fmtInt(r.errors.length) + ' 条）' }));
  if (r.errors.length) {
    errBlock.appendChild(errorTable(r.errors));
    errBlock.appendChild(h('p', {
      class: 'hint',
      text: '「含否定 / 含转折」是关键词规则命中的线索，只用于人工复核，不表示该条错误的原因。',
    }));
  } else {
    renderState(errBlock as HTMLElement, {
      kind: 'empty',
      compact: true,
      title: '这次评测没有错例',
      message: '服务端返回的错例列表为空。',
    });
  }
  box.appendChild(errBlock);
}

/* ---------- 说明与阶段条 ---------- */

/** 提醒本区指标与首页内部留出集结果不是同一批数据。 */
export function renderScoreDisclaimer(): void {
  const el = $('#score-disclaimer');
  if (!el) return;
  const n = state.overview ? state.overview.n : null;
  const home = n === null ? '首页「核心指标」的内部留出集历史结果' : '首页「核心指标」的 ' + fmtInt(n) + ' 条内部留出集历史结果';
  el.textContent = '本区指标只针对所选最终测试运行的预测结果，与' + home + '不是同一批数据，不能相互比较或替代。';
}

type StageState = 'idle' | 'ready' | 'run' | 'done' | 'err';

function setStage(el: HTMLElement | null, stateKey: StageState, text: string, current: boolean): void {
  if (!el) return;
  el.setAttribute('data-state', stateKey);
  if (current) el.setAttribute('aria-current', 'step');
  else el.removeAttribute('aria-current');
  const label = $('.stage__state', el);
  if (label) label.textContent = text;
}

function renderStagesWith(options: ScoreRunOption[]): void {
  const r = state.run;
  const s = state.score;

  let s1: StageState = 'idle';
  let t1 = '尚未运行';
  if (r.active) { s1 = 'run'; t1 = '预测运行中…'; }
  else if (r.phase === 'success') { s1 = 'done'; t1 = '已完成 · ' + ((r.file && r.file.name) || r.runId || '本次运行'); }
  else if (r.phase === 'failed') { s1 = 'err'; t1 = '运行失败，可重新发起'; }
  else if (r.phase === 'cancelled') { s1 = 'err'; t1 = '已取消，可重新发起'; }
  else if (options.length) { t1 = '本次会话尚未运行，可评测历史运行'; }

  let s2: StageState = 'idle';
  let t2 = '等待阶段 1 完成';
  if (s.phase === 'scoring') { s2 = 'run'; t2 = '评测中…'; }
  else if (s.phase === 'error') { s2 = 'err'; t2 = '评测失败，可重试'; }
  else if (s.phase === 'success' && s.result) {
    s2 = 'done';
    const acc = s.result.metrics.accuracy;
    t2 = '已出结果 · Accuracy ' + (acc === null ? '—' : fmt4(acc));
  } else if (!options.length) { s2 = 'idle'; t2 = '等待阶段 1 完成'; }
  else if (!s.file) { s2 = 'ready'; t2 = '选择答案 CSV 后提交'; }
  else if (s.file.info.fatal) { s2 = 'err'; t2 = '答案文件未通过格式检查'; }
  else { s2 = 'ready'; t2 = '可提交评测'; }

  const firstDone = s1 === 'done' || s1 === 'err' || (!r.active && options.length > 0);
  setStage($('#stage-predict'), s1, t1, !firstDone);
  setStage($('#stage-score'), s2, t2, firstDone);
}

/**最终测试顶部的两阶段进度：预测运行 → 答案评测。 */
export function renderStages(): void {
  renderStagesWith(scoreRunOptions());
}

/* ---------- 渲染入口 ---------- */

export function renderScore(): void {
  const options = scoreRunOptions();
  renderScoreRuns(options);
  renderRunDetail(options.find((o) => o.runId === state.score.selectedRunId) || null);
  renderAnswerCard();
  updateScoreControls(options);
  renderScoreStatus(options);
  renderScoreResult();
  renderScoreDisclaimer();
  renderStagesWith(options);
}

/* ---------- 提交 ---------- */

export async function submitScore(): Promise<void> {
  const s = state.score;
  if (s.phase === 'scoring') return;
  const runId = s.selectedRunId;
  const file = s.file;
  if (!runId || !file || !file.text || file.info.fatal) return;

  const seq = ++s.requestSeq;
  s.phase = 'scoring';
  s.errorStatus = null;
  s.errorDetail = '';
  s.result = null;
  renderScore();

  let data: unknown;
  try {
    data = await request(API.runs + '/' + encodeURIComponent(runId) + '/score', {
      method: 'POST',
      body: { filename: file.name, content: file.text },
      timeout: POST_TIMEOUT_MS,
    });
    if (!isObj(data)) throw new Error('后端返回的评分结果无法解析');
  } catch (err) {
    if (seq !== s.requestSeq) return;
    const e = asError(err);
    s.phase = 'error';
    s.errorStatus = e.status === undefined ? null : e.status;
    s.errorDetail = e.message;
    renderScore();
    return;
  }

  /* 序号或选择快照已变：丢弃这次响应，不让它写入当前选择对应的结果。 */
  if (seq !== s.requestSeq) return;
  if (s.selectedRunId !== runId || !s.file || s.file.name !== file.name || s.file.sha256 !== file.sha256) return;

  s.result = parseScore(data, runId, file.name);
  s.phase = 'success';
  if (runsDirty) runsDirty = false;
  renderScore();
  const title = $('#score-result-title');
  if (title) title.focus();
}

/* ---------- 文件选择 ---------- */

export async function handleAnswerFile(file: File): Promise<void> {
  const s = state.score;
  if (s.phase === 'scoring' || !file) return;

  if (file.size > MAX_FILE_BYTES) {
    s.file = {
      name: file.name,
      size: file.size,
      text: '',
      sha256: null,
      info: {
        header: [],
        n: 0,
        hasBom: false,
        fatal: true,
        issues: [{ level: 'fatal', text: '文件过大（' + fmtBytes(file.size) + '），超过 ' + fmtBytes(MAX_FILE_BYTES) + ' 上限。' }],
      },
    };
    renderScore();
    return;
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    s.file = {
      name: file.name,
      size: file.size,
      text: '',
      sha256: null,
      info: { header: [], n: 0, hasBom: false, fatal: true, issues: [{ level: 'fatal', text: '无法读取文件：' + asError(err).message }] },
    };
    renderScore();
    return;
  }

  const bytes = new Uint8Array(buffer);
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text = '';
  try {
    /* 保留 BOM 字符原样提交：服务端会剥离，且其 SHA-256 与原文件一致。 */
    text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer);
  } catch {
    text = String.fromCharCode.apply(null, Array.from(bytes.slice(0, 1024)));
  }

  const sha256 = await sha256Hex(buffer);
  s.file = { name: file.name, size: file.size, text: text, sha256: sha256, info: inspectAnswer(text, hasBom) };
  renderScore();
}

/* ---------- 事件绑定 ---------- */

export function bindScoreEvents(): void {
  const input = $<HTMLInputElement>('#answer-input');
  const zone = $('#answer-dropzone');
  const idle = () => state.score.phase !== 'scoring';

  $('#pick-answer').addEventListener('click', () => { if (idle()) input.click(); });

  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) void handleAnswerFile(file);
    input.value = '';
  });

  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (idle()) zone.classList.add('is-dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('is-dragover');
    if (!idle()) return;
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) void handleAnswerFile(file);
  });

  $('#score-run').addEventListener('change', (e) => {
    if (!idle()) return;
    state.score.selectedRunId = (e.target as HTMLSelectElement).value || null;
    renderScore();
  });

  $('#score-form').addEventListener('submit', (e) => {
    e.preventDefault();
    void submitScore();
  });

  $('#score-runs-refresh').addEventListener('click', () => { if (idle()) void loadRunHistory(); });

  /* 运行历史刷新后重建可评测列表；评测进行中只记标记，结束后再重建，避免中途改选择。 */
  setHistoryListener(() => {
    if (state.score.phase === 'scoring') { runsDirty = true; return; }
    renderScore();
  });

  /* 本次会话有运行成功结束时，默认绑定这次新运行。 */
  setRunFinishedListener((runId) => {
    state.score.preferredRunId = runId;
    state.score.selectedRunId = runId;
  });
}
