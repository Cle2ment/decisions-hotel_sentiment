import {
  checkpoints, COLS, createInstrument, grossRange, type Lens, netRange, numberText, phases,
} from './instrument';
import { cancel, data, embeddingParams, largest, partial, pct, rows, runs, totalParams, whole } from './model';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const values = el('readings');
const slider = el<HTMLInputElement>('scrub');
const dimension = el<HTMLInputElement>('dim');
const dimensionSlider = el<HTMLInputElement>('dim-slider');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const code = (n: number) => String(n).padStart(2, '0');
const signClass = (n: number) => n === 0 ? '' : n > 0 ? 'positive' : 'negative';
const signed = (n: number, precision = 5) => `<span class="${signClass(n)}">${numberText(n, true, precision)}</span>`;
const sample = (r: number) => r === 0 ? escape(runs[r].text) : escape(runs[r].text).replace('不', '<mark>不</mark>');
const descriptions = [
  '一组权重供两条评论共用。先将同一维度的权重和输入对齐。',
  '按维度顺序用 xᵢ × wᵢ 替换输入格，一次得到两条评论各自的乘积。',
  '逐维累加：正乘积进入蓝色量块，负乘积进入橙红量块；零值不增减。',
  '从正负两侧取走同样大小的量，直到较小一侧归零。差值保持不变。',
  '把共用偏置加到抵消后的净和上。得到的是原始分数，并非概率。',
];
const stageOf = (progress: number) => Math.min(phases.length - 1, Math.floor(progress));
const zeroCount = (r: number) => data.width - rows[r].positiveCount - rows[r].negativeCount;
const tag = (k: number) => k ? 'B' : 'A';
let progress = 0;
let chosen = largest;
let seenPhase = -1;
let seenCount = -1;
let seenDim = -1;
let seenT = -1;
let playing = false;
let lens: Lens | null = 'overview';
let autoLens = true;
let visual: ReturnType<typeof createInstrument> | undefined;

const steps = phases.map((name, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chapter';
  button.innerHTML = `<b>${code(i + 1)}</b>${name}`;
  button.addEventListener('click', () => seek(checkpoints[i]));
  el('chapters').append(button);
  return button;
});

function section(name: string, answer: string) {
  return `<div><dt>${name}</dt><dd>${answer}</dd></div>`;
}

function readouts(stage: number, t: number, count: number) {
  const k = chosen;
  let header: string;
  if (stage === 0) header = `<div class="measure"><span>共用权重 w<sub>${k + 1}</sub></span><b>${signed(data.weights[k])}</b></div>`;
  else if (stage === 1) header = `<div class="measure"><span>共用权重 w<sub>${k + 1}</sub> · 已相乘</span><b>${signed(data.weights[k])} · ${count}/768</b></div>`;
  else if (stage === 2) header = `<div class="measure"><span>已归约</span><b>${count} / 768 项</b></div>`;
  else if (stage === 3) header = '<div class="measure"><span>净和保持不变</span><b>Σ⁺ + Σ⁻</b></div>';
  else header = `<div class="measure"><span>共用偏置 b</span><b>${signed(data.bias)}</b></div>`;
  return header + rows.map((row, r) => {
    let body = '';
    if (stage < 2) {
      const input = runs[r].inputs[k];
      const product = row.products[k];
      body = section(`输入 x<sub>${k + 1}</sub>`, signed(input)) +
        section('该维乘积 xᵢ × wᵢ', `<b>${signed(product)}</b>`) +
        section('整组零乘积', `${zeroCount(r)} 项`);
    } else if (stage === 2) {
      const sum = partial(row, count);
      body = section('已累加正乘积', signed(sum.positive)) + section('已累加负乘积', signed(sum.negative)) +
        section('目前净和', `<b>${signed(sum.sum)}</b>`);
    } else if (stage === 3) {
      const sum = cancel(row, t);
      body = section('正侧剩余', signed(sum.positive)) + section('负侧剩余', signed(sum.negative)) +
        section('两侧各消去', numberText(sum.removed)) + section('净和', `<b>${signed(row.sum)}</b>`);
    } else {
      const f = t * t * (3 - 2 * t);
      body = section('乘积净和', signed(row.sum)) + section('已加载偏置', signed(data.bias * f)) +
        section(t < 1 ? '当前读数' : '重算原始分数', `<b>${signed(t < 1 ? row.sum + data.bias * f : row.score)}</b>`) +
        section('实测原始分数', signed(runs[r].score));
    }
    return `<div class="sample"><h3><span class="sample-id">${tag(r)}</span> ${sample(r)}</h3><dl>${body}</dl></div>`;
  }).join('');
}

function state() {
  const phase = stageOf(progress);
  const t = progress - phase;
  const count = Math.min(data.width, Math.floor(t * data.width));
  if (phase !== seenPhase) {
    el('step-count').textContent = `${code(phase + 1)} / 05`;
    el('big-step').textContent = code(phase + 1);
    el('phase-title').textContent = phases[phase];
    el('phase-description').textContent = descriptions[phase];
    el('tray-a').textContent = phase >= 2 ? '乘积 A' : phase === 1 ? '输入 A → 乘积 A' : '输入 A';
    el('tray-b').textContent = phase >= 2 ? '乘积 B' : phase === 1 ? '输入 B → 乘积 B' : '输入 B';
    el('tray-note').textContent = phase === 0 ? '相乘时，A、B 的格子依次由输入值变为乘积。'
      : phase === 1 ? '滑架扫过的格子显示乘积，未扫过的仍显示输入；权重不变。'
      : phase === 2 ? 'A、B 两组乘积按顺序归约，已归约的格子逐渐收平。'
      : '归约已完成；剩余量与原始分数显示在量块仪上。';
    el('metrology').textContent = phase < 2
      ? '32 × 24 只用于排布，不是算式的行列。各组格高按数值绝对值的平方根缩放，零值平齐。'
      : phase < 4
        ? `两条评论的量块共用 ±${grossRange} 的线性量程。从零线向左为负、向右为正。`
        : `为看清偏置，量程换为 ±${netRange}，仍按长度线性显示。原始分数不是预测概率。`;
    steps.forEach((button, i) => {
      if (i === phase) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
  }
  if (phase !== seenPhase || chosen !== seenDim ||
      ((phase === 1 || phase === 2) && count !== seenCount) ||
      ((phase === 3 || phase === 4) && t !== seenT)) {
    values.innerHTML = readouts(phase, t, count);
    seenPhase = phase;
    seenDim = chosen;
    seenCount = count;
    seenT = t;
  }
  el<HTMLButtonElement>('previous').disabled = phase === 0 && progress === 0;
  el<HTMLButtonElement>('next').disabled = progress >= 5;
  slider.value = String(progress);
  slider.style.setProperty('--progress', pct(progress / 5, 1));
  slider.setAttribute('aria-valuetext', `第 ${phase + 1} 步：${phases[phase]}`);
}

function changeDimension(i: number, keepInput = false) {
  if (!Number.isFinite(i)) return;
  chosen = Math.min(data.width - 1, Math.max(0, Math.round(i)));
  if (!keepInput) dimension.value = String(chosen + 1);
  dimensionSlider.value = String(chosen + 1);
  el<HTMLButtonElement>('previous-dim').disabled = chosen === 0;
  el<HTMLButtonElement>('next-dim').disabled = chosen === data.width - 1;
  el('dimension-location').textContent = `阵列第 ${Math.floor(chosen / COLS) + 1} 行 · 第 ${chosen % COLS + 1} 列${chosen === largest ? ' · 两条乘积差绝对值最大' : ''}`;
  state();
}

function setLens(next: Lens, manual: boolean) {
  if (manual) autoLens = false;
  lens = next;
  visual?.lens(next);
  for (const k of ['overview', 'detail', 'meters'] as const) el(k).setAttribute('aria-pressed', String(k === lens));
}

function adaptLens() {
  if (!autoLens || !visual) return;
  const next = progress >= 2.65 ? 'meters' : 'overview';
  if (next !== lens) setLens(next, false);
}

function clearLens() {
  autoLens = false;
  lens = null;
  for (const k of ['overview', 'detail', 'meters'] as const) el(k).setAttribute('aria-pressed', 'false');
}

function setPlaying(value: boolean) {
  playing = value;
  el('play-icon').textContent = value ? 'Ⅱ' : '▶';
  el('play-name').textContent = value ? '暂停' : progress >= 5 ? '重播计算' : progress > 0 ? '继续计算' : '播放计算';
}

function seek(n: number) {
  progress = Math.max(0, Math.min(5, n));
  setPlaying(false);
  adaptLens();
  state();
}

function toggle() {
  if (playing) { setPlaying(false); return; }
  if (progress >= 5) seek(0);
  setPlaying(true);
}

try {
  visual = createInstrument(el('scene'), i => {
    setPlaying(false);
    changeDimension(i);
  }, clearLens, chosen);
  el('scene').addEventListener('webglcontextlost', () => { el('scene-error').hidden = false; }, { capture: true });
  el('scene').addEventListener('webglcontextrestored', () => { el('scene-error').hidden = true; }, { capture: true });
} catch (error) {
  console.warn('三维展品无法启动', error);
  el('scene-error').hidden = false;
  for (const k of ['overview', 'detail', 'meters'] as const) el<HTMLButtonElement>(k).disabled = true;
}
for (const k of ['overview', 'detail', 'meters'] as const) el(k).addEventListener('click', () => setLens(k, true));
el('play').addEventListener('click', toggle);
el('previous').addEventListener('click', () => seek(checkpoints[Math.max(0, stageOf(progress) - 1)]));
el('next').addEventListener('click', () => seek(checkpoints[Math.min(phases.length - 1, stageOf(progress) + 1)]));
slider.addEventListener('input', () => seek(slider.valueAsNumber));
el('previous-dim').addEventListener('click', () => changeDimension(chosen - 1));
el('next-dim').addEventListener('click', () => changeDimension(chosen + 1));
el('largest').addEventListener('click', () => changeDimension(largest));
dimensionSlider.addEventListener('input', () => changeDimension(dimensionSlider.valueAsNumber - 1));
dimension.addEventListener('input', () => {
  const n = dimension.valueAsNumber;
  if (Number.isInteger(n) && n >= 1 && n <= data.width) changeDimension(n - 1, true);
});
dimension.addEventListener('change', () => changeDimension(Number.isFinite(dimension.valueAsNumber) ? dimension.valueAsNumber - 1 : chosen));

const records = el<HTMLDialogElement>('run-records');
function recordRow(title: string, dataCells: string[], emphasis = false) {
  return `<tr${emphasis ? ' class="row-emphasis"' : ''}><th scope="row">${title}</th>${dataCells.map(cell => `<td>${cell}</td>`).join('')}</tr>`;
}

function recordTable(content: string) {
  return `<table class="record-table"><thead><tr><th scope="col">记录</th>${runs.map((_, r) => `<th scope="col">${tag(r)} · ${sample(r)}</th>`).join('')}</tr></thead><tbody>${content}</tbody></table>`;
}

function probabilities() {
  const orders = ['正向选项在前', '负向选项在前'];
  const logits = orders.map((name, i) => recordRow(name, runs.map(run =>
    `<small>z正 ${numberText(run.logits[i].positive, true)}<br>z负 ${numberText(run.logits[i].negative, true)}</small>${pct(run.orders[i])}`
  ))).join('');
  const result = logits +
    recordRow('Laya 双顺序均值', runs.map(run => pct(run.laya))) +
    recordRow('TF-IDF 正向概率', runs.map(run => pct(run.baseline))) +
    recordRow('实际采用', runs.map(run => run.fallback ? 'TF-IDF 回退' : 'Laya')) +
    recordRow('校准后正向概率', runs.map(run => pct(run.positive)), true) +
    recordRow('最终标签', runs.map(run => run.label === 1 ? '正向' : '负向'), true);
  return `<p class="file-note formula-note">正向概率 = <code>1/(1+exp((z负−z正)/T))</code> · T = ${data.temperature.toFixed(5)}。<br>两个选项互相比较：正向分数大于零，也不代表它高于负向分数。</p>
      ${recordTable(result)}
      <p class="file-note">Laya 双顺序均值的置信度 max(p, 1−p) 低于 ${pct(data.threshold, 0)} 时采用 TF-IDF 概率，再做最终校准。</p>`;
}

function chart(start: number, end: number) {
  const max = Math.max(...runs.flatMap(r => r.layers.slice(start, end)));
  const lines = runs.map((r, i) => {
    const points = r.layers.slice(start, end).map((v, j) => `${8 + 284 * j / (end - start - 1)},${73 - v / max * 62}`).join(' ');
    return `<polyline points="${points}" fill="none" stroke="${i ? '#7c6549' : '#3c657d'}" stroke-dasharray="${i ? '6 3' : 'none'}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  }).join('');
  return `<svg class="layers" viewBox="0 0 300 77" preserveAspectRatio="none" aria-hidden="true"><path d="M8 11H292M8 42H292M8 73H292" stroke="#b4b6aa" stroke-width=".5"/>${lines}</svg>`;
}

function trace() {
  return `<p class="file-note">词元编号只包含评论文本，不含提示词。词嵌入矩阵为 ${whole(data.vocab)} × ${data.width}，占模型总参数的 ${pct(embeddingParams / totalParams, 1)}。</p>
    ${runs.map((run, r) => `<p class="token-list file-note"><b>${tag(r)} · ${sample(r)}</b><br>${run.tokenIds.map(id => `<span>${id}</span>`).join('')}</p>`).join('')}
    <p class="file-note">层响应是正向选项标记位置的 ${data.width} 维输出 RMS；A 为实线，B 为虚线。编码器和决策层分别用自己的量程。</p>
    <div class="layer-notes"><h3>编码器 01–22</h3>${chart(0, 22)}<h3>决策层 01–02</h3>${chart(22, 24)}</div>
    <details><summary>逐层数值</summary>${recordTable(runs[0].layers.map((_, j) => recordRow(j < 22 ? `编码器 ${code(j + 1)}` : `决策层 ${code(j - 21)}`, runs.map(run => numberText(run.layers[j])))).join(''))}</details>`;
}

function showRecords(tab: 'prob' | 'trace') {
  el('prob-tab').setAttribute('aria-pressed', String(tab === 'prob'));
  el('trace-tab').setAttribute('aria-pressed', String(tab === 'trace'));
  el('record-content').innerHTML = tab === 'prob' ? probabilities() : trace();
}
el('records').addEventListener('click', () => {
  setPlaying(false);
  showRecords('prob');
  records.showModal();
});
el('prob-tab').addEventListener('click', () => showRecords('prob'));
el('trace-tab').addEventListener('click', () => showRecords('trace'));
document.addEventListener('keydown', event => {
  if (records.open || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
     (event.target instanceof HTMLElement && event.target.closest('input,button,summary'))) return;
  if (event.key === ' ') { event.preventDefault(); if (!event.repeat) toggle(); }
  if (event.key === 'ArrowRight') { event.preventDefault(); seek(checkpoints[Math.min(phases.length - 1, stageOf(progress) + 1)]); }
  if (event.key === 'ArrowLeft') { event.preventDefault(); seek(checkpoints[Math.max(0, stageOf(progress) - 1)]); }
});
changeDimension(largest);

const duration = [2.8, 7.8, 5.2, 4.1, 3.2];
let last = performance.now();
function frame(time: number) {
  const dt = Math.min(.075, (time - last) / 1000);
  last = time;
  if (playing) {
    progress = Math.min(5, progress + dt / duration[stageOf(progress)]);
    adaptLens();
    if (progress >= 5) setPlaying(false);
    state();
  }
  visual?.update(progress, chosen, dt, reduced.matches);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
