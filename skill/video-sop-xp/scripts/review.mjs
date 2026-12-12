#!/usr/bin/env node
import { writeOverview } from './overview.mjs';
// 校验脚本并生成审阅页（单文件 HTML）+ 只读 CSV。
// 用法：node scripts/review.mjs --project <项目根> [--force] [--no-thumbs]

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { validate } from './validate.mjs';
import {
  SEG_COLORS, parseTime, fmtTime, fmtDur, esc, readableChars, parseArgs, csi, isMain,
} from './lib.mjs';

const THUMB_PX = 200;

function mimeOf(file) {
  const e = path.extname(file).toLowerCase();
  return ({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' })[e] || 'image/jpeg';
}

function buildThumb(file, kind, enabled) {
  if (!enabled) return null;
  const tmp = path.join(os.tmpdir(), `vsp-thumb-${process.pid}-${Math.random().toString(36).slice(2)}`);
  try {
    if (kind === 'image') {
      execFileSync('/usr/bin/sips', ['-Z', String(THUMB_PX), '-s', 'format', 'jpeg', file, '--out', tmp + '.jpg'], { stdio: 'ignore' });
      const buf = fs.readFileSync(tmp + '.jpg');
      fs.unlinkSync(tmp + '.jpg');
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    }
    if (kind === 'video') {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '0.05', '-i', file, '-map', '0:v:0',
        '-frames:v', '1', '-vf', `scale=${THUMB_PX}:-1`, tmp + '.jpg'], { stdio: 'ignore' });
      const buf = fs.readFileSync(tmp + '.jpg');
      fs.unlinkSync(tmp + '.jpg');
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    }
  } catch { return null; }
  return null;
}

/** 把素材转成 base64 内联，保证单文件可离线打开 */
function buildAssetView(projectRoot, index, noThumbs) {
  const dir = path.join(projectRoot, '04_素材');
  return (index.assets || []).map((a) => {
    const abs = a.file ? path.join(dir, a.file) : null;
    const fileOk = abs && fs.existsSync(abs);
    const thumb = fileOk ? buildThumb(abs, a.kind, !noThumbs) : null;
    return {
      id: a.id, kind: a.kind, file: a.file, seg: a.seg, status: a.status,
      size: a.size, duration: a.duration, note: a.note, thumb,
      fileOk: Boolean(fileOk),
    };
  });
}

function buildView(projectRoot, ctx, result, assetViews) {
  const { script, index } = ctx;
  const proj = script.project || {};
  const segs = (script.segments || []).map((s, i) => ({
    ...s, color: SEG_COLORS[i % SEG_COLORS.length],
    fromSec: parseTime(s.from), toSec: parseTime(s.to),
  }));
  const segMap = new Map(segs.map((s) => [s.id, s]));
  const segIdx = new Map(segs.map((s, i) => [s.id, i]));

  const shots = (script.shots || []).map((s) => {
    const from = parseTime(s.from), to = parseTime(s.to);
    const text = Array.isArray(s.onscreen) ? s.onscreen.join('') : '';
    const chars = readableChars(text);
    const dur = to - from;
    const seg = segMap.get(s.seg);
    return {
      id: s.id, seg: s.seg, segName: seg?.name ?? '', color: seg?.color ?? '#999',
      from, to, dur,
      fromText: s.from, toText: s.to,
      sync: s.sync, vo: s.vo, scene: s.scene,
      onscreen: Array.isArray(s.onscreen) ? s.onscreen : [],
      assets: (Array.isArray(s.assets) ? s.assets : []).map((r) => (typeof r === 'string' ? { id: r } : r)),
      action: s.action, transition: s.transition,
      sound: Array.isArray(s.sound) ? s.sound : [],
      note: s.note, chars,
      cps: dur > 0 ? chars / dur : null,
    };
  }).sort((a, b) => a.from - b.from);

  const duration = Number.isFinite(result.stats?.duration) ? result.stats.duration : Math.max(...shots.map((s) => s.to), 0);

  // 每段汇总
  const segStats = segs.map((s) => {
    const list = shots.filter((sh) => sh.seg === s.id);
    return {
      id: s.id, name: s.name, dir: s.dir, color: s.color,
      from: s.from, to: s.to, fromSec: s.fromSec, toSec: s.toSec,
      shots: list.length,
      dur: list.reduce((n, sh) => n + (Number.isFinite(sh.dur) ? sh.dur : 0), 0),
      cpm: list.length ? list.reduce((n, sh) => n + (sh.cps ?? 0), 0) / list.length : null,
    };
  });

  // 素材 → 引用镜头
  const usage = new Map();
  for (const sh of shots) for (const r of sh.assets) {
    if (!usage.has(r.id)) usage.set(r.id, []);
    usage.get(r.id).push(sh.id);
  }
  const assets = assetViews.map((a) => ({ ...a, color: a.seg === '公共' ? '#6b7280' : (segMap.get(a.seg)?.color ?? '#999'), usedBy: usage.get(a.id) ?? [] }));

  const risks = [
    ...result.errors.map((e) => ({ level: 'error', code: e.code, msg: e.msg, where: e.where })),
    ...result.warnings.map((w) => ({ level: 'warn', code: w.code, msg: w.msg, where: w.where })),
  ];

  return {
    title: proj.title || path.basename(projectRoot),
    version: script.version || '',
    changes: Array.isArray(script.changes) ? script.changes : [],
    width: proj.width, height: proj.height, fps: proj.fps,
    duration, durationText: fmtTime(duration),
    audio: proj.audio || null,
    bgm: proj.bgm || null,
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    stats: {
      segments: segs.length, shots: shots.length,
      synced: shots.filter((s) => s.sync === '句级对点' || s.sync === '词级对点').length,
      assets: assets.length,
      todo: assets.filter((a) => a.status === '待补' || a.status === '待确认授权').length,
      errors: result.errors.length, warnings: result.warnings.length,
    },
    segments: segStats, shots, assets, risks,
    segMapColor: Object.fromEntries(segs.map((s) => [s.id, s.color])),
  };
}

/* ---------------- HTML ---------------- */

function renderHTML(view) {
  const data = JSON.stringify(view).replace(/</g, '\\u003c');
  const errorBanner = view.stats.errors > 0
    ? `<div class="banner error">硬校验未通过（${view.stats.errors} 条错误）——本页仅供定位问题，不可作为可制作版本。改 <code>03_视觉设计/脚本.json</code> 后重新生成。</div>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>审阅 · ${esc(view.title)} ${esc(view.version)}</title>
<style>
:root{
  --bg:#f6f4ef; --panel:#fffdf8; --ink:#1f2328; --muted:#6b7280; --line:#ddd8cd;
  --error:#c0392b; --warn:#b7791f; --ok:#2f7d4f;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 -apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
header{padding:20px 24px 12px;border-bottom:1px solid var(--line);background:var(--panel)}
h1{margin:0;font-size:20px;letter-spacing:.01em}
h1 .ver{font:12px var(--mono);color:var(--muted);margin-left:8px}
.meta{margin-top:6px;color:var(--muted);font-size:12px}
.pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.pill{font-size:12px;padding:2px 8px;border:1px solid var(--line);border-radius:999px;background:#fff;color:#374151}
.pill b{color:var(--ink)}
.pill.bad{border-color:#e7b9b2;background:#fdf3f1;color:var(--error)}
.pill.warn{border-color:#ead3a5;background:#fdf8ec;color:var(--warn)}
.banner{margin:12px 24px 0;padding:8px 12px;border-radius:6px;font-size:13px}
.banner.error{background:#fdf3f1;border:1px solid #e7b9b2;color:var(--error)}
.wrap{padding:16px 24px 40px;max-width:1500px}
section{margin-top:22px}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 8px;font-weight:600}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px}

/* ---- timeline ---- */
.tl{position:relative;padding:12px 12px 8px;overflow-x:auto}
.tl-inner{position:relative;min-width:760px}
.tl-row{position:relative;height:var(--h,26px);margin-bottom:4px}
.tl-label{position:absolute;left:-2px;top:-18px;font:11px var(--mono);color:var(--muted)}
.ruler{height:20px;border-bottom:1px solid var(--line);margin-bottom:8px;position:relative}
.tick{position:absolute;top:0;bottom:0;border-left:1px solid #ece7dc;font:10px var(--mono);color:var(--muted);padding-left:3px;line-height:20px}
.blk{position:absolute;top:0;height:100%;border-radius:4px;cursor:pointer;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0 6px;font-size:11px;line-height:26px;color:#fff;transition:filter .12s,transform .12s}
.blk:hover{filter:brightness(1.08)}
.blk.sel{outline:2px solid #111;outline-offset:1px;z-index:3}
.blk.dim{opacity:.22}
.blk.pending{background:repeating-linear-gradient(45deg,#d1d5db,#d1d5db 6px,#e5e7eb 6px,#e5e7eb 12px)!important;color:#374151}
.shot-blk{font:11px var(--mono);line-height:25px}
.shot-blk .dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#fff;opacity:.85;margin-right:4px;vertical-align:middle}
.bar{position:absolute;bottom:4px;border-radius:2px 2px 0 0;background:#7c8798;opacity:.75}
.mk{position:absolute;top:50%;width:7px;height:7px;border-radius:50%;transform:translate(-50%,-50%);background:#4b5563}
.mk.snd{background:#0f766e}
.mk.none{background:#d1d5db}
.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:6px}
.legend i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:4px;vertical-align:-1px}

/* ---- detail ---- */
.grid{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;align-items:start}
@media (max-width:1000px){.grid{grid-template-columns:1fr}}
.detail{padding:14px 16px}
.detail h3{margin:0 0 2px;font-size:16px}
.detail .sub{color:var(--muted);font:12px var(--mono);margin-bottom:10px}
.kv{display:grid;grid-template-columns:76px 1fr;gap:6px 10px;font-size:13px}
.kv .k{color:var(--muted)}
.kv .v{white-space:pre-wrap}
.tag{display:inline-block;font-size:11px;padding:1px 6px;border-radius:4px;background:#eef2f7;color:#334155;margin:0 4px 4px 0;font-family:var(--mono)}
.tag.asset{background:#e8f1fb;color:#1d4ed8;cursor:pointer}
.tag.asset.missing{background:#fdecec;color:var(--error)}
.tag.warn{background:#fdf3e3;color:var(--warn)}
.thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
.thumbs figure{margin:0;width:118px}
.thumbs img{width:118px;height:74px;object-fit:cover;border-radius:4px;border:1px solid var(--line);background:#eee;display:block}
.thumbs figcaption{font:10px var(--mono);color:var(--muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.empty{color:var(--muted);font-size:13px;padding:18px 4px}

/* ---- table ---- */
table{width:100%;border-collapse:collapse;font-size:12.5px;background:var(--panel)}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:11px;color:var(--muted);font-weight:600;position:sticky;top:0;background:var(--panel);z-index:1}
tr.clickable{cursor:pointer}
tr.clickable:hover{background:#faf8f2}
tr.hl{background:#fff7e6}
.thumb-cell{width:88px}
.thumb-cell img{width:84px;height:52px;object-fit:cover;border-radius:3px;border:1px solid var(--line);display:block;background:#f0f0f0}
.thumb-cell .ph{width:84px;height:52px;border-radius:3px;border:1px dashed var(--line);display:grid;place-items:center;font:10px var(--mono);color:var(--muted);background:#fafafa}
.matrix{display:flex;gap:3px;flex-wrap:nowrap;overflow-x:auto}
.mx{width:14px;height:14px;border-radius:3px;background:#eceae4;flex:none}
.mx.on{background:#4f7cd6}
.mx.off{background:#eceae4}
.status{font-size:11px;padding:1px 6px;border-radius:4px;white-space:nowrap}
.status.s-已有{background:#e7f4ec;color:var(--ok)}
.status.s-待补{background:#fdf3e3;color:var(--warn)}
.status.s-待确认授权{background:#fdecec;color:var(--error)}
.status.s-我来做{background:#eef2f7;color:#334155}
.status.s-不用{background:#eee;color:#777}

/* ---- risks ---- */
.risk{display:flex;gap:8px;padding:7px 10px;border-bottom:1px solid var(--line);font-size:13px}
.risk:last-child{border-bottom:0}
.risk .lv{font:11px var(--mono);padding:1px 5px;border-radius:3px;flex:none;height:18px}
.risk.error .lv{background:#fdecec;color:var(--error)}
.risk.warn .lv{background:#fdf3e3;color:var(--warn)}
.risk .where{font:11px var(--mono);color:var(--muted);margin-left:auto;flex:none}
.changes{font-size:12px;color:var(--muted);padding:8px 10px}
.changes li{margin:2px 0}
@media print{
  body{background:#fff}
  .tl{overflow:visible}
  .card{break-inside:avoid}
  .blk.dim{opacity:1}
}
</style>
</head>
<body>
<header>
  <h1>${esc(view.title)}<span class="ver">${esc(view.version)}</span></h1>
  <div class="meta">${view.width}×${view.height} / ${view.fps}fps · 片长 ${esc(view.durationText)} · 生成于 ${esc(view.generatedAt)}</div>
  <div class="pills" id="pills"></div>
</header>
${errorBanner}
<div class="wrap">
  <section>
    <h2>节奏总览</h2>
    <div class="card tl">
      <div class="tl-inner" id="tl"></div>
      <div class="legend">
        <span><i style="background:#4b5563"></i>有主变化</span>
        <span><i style="background:#d1d5db"></i>无主变化/未填</span>
        <span><i style="background:#0f766e"></i>音效事件</span>
        <span>灰色斜纹 = 引用了待补素材</span>
      </div>
    </div>
  </section>

  <div class="grid">
    <section>
      <h2>镜头明细</h2>
      <div class="card detail" id="detail"><div class="empty">点上方时间轴里的镜头块，或下面表格的行。</div></div>
    </section>
    <section>
      <h2>段落</h2>
      <div class="card"><table id="segs"></table></div>
    </section>
  </div>

  <section>
    <h2>镜头表</h2>
    <div class="card" style="overflow-x:auto;max-height:70vh"><table id="shots"></table></div>
  </section>

  <section>
    <h2>素材</h2>
    <div class="card" style="overflow-x:auto"><table id="assets"></table></div>
  </section>

  <section>
    <h2>风险与阻断（${view.risks.length}）</h2>
    <div class="card" id="risks"></div>
  </section>

  ${view.changes.length ? `<section><h2>变更记录</h2><div class="card changes"><ul>${view.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div></section>` : ''}
</div>

<script id="data" type="application/json">${data}</script>
<script>
const V = JSON.parse(document.getElementById('data').textContent);
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html !== undefined) n.innerHTML = html; return n; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (s) => { if (!isFinite(s)) return '—'; const m = Math.floor(s/60); return String(m).padStart(2,'0') + ':' + (s-m*60).toFixed(1).padStart(4,'0'); };
const pct = (t) => (t / V.duration * 100);
const statusClass = (s) => 'status s-' + s;
let selected = null;

/* ---- pills ---- */
const P = document.getElementById('pills');
const pill = (label, cls) => { const n = el('span', 'pill' + (cls ? ' ' + cls : '')); n.innerHTML = label; P.appendChild(n); };
pill('<b>' + V.stats.segments + '</b> 段');
pill('<b>' + V.stats.shots + '</b> 镜');
pill('已对点 <b>' + V.stats.synced + '/' + V.stats.shots + '</b>');
pill('素材 <b>' + V.stats.assets + '</b>' + (V.stats.todo ? '（待补 <b>' + V.stats.todo + '</b>）' : ''), V.stats.todo ? 'warn' : '');
if (V.stats.errors) pill('阻断 <b>' + V.stats.errors + '</b>', 'bad');
if (V.stats.warnings) pill('风险 <b>' + V.stats.warnings + '</b>', 'warn');
if (V.audio) pill('旁白 <b>' + esc(V.audio) + '</b>');

/* ---- timeline ---- */
const TL = document.getElementById('tl');
// ruler
const ruler = el('div', 'ruler');
const step = V.duration > 45 ? 5 : V.duration > 20 ? 2 : 1;
for (let t = 0; t <= V.duration + 0.001; t += step) {
  const d = el('div', 'tick', t + 's');
  d.style.left = pct(t) + '%';
  ruler.appendChild(d);
}
TL.appendChild(ruler);

const row = (h) => { const r = el('div', 'tl-row'); r.style.setProperty('--h', h + 'px'); return r; };

// segments
const rSeg = row(26);
V.segments.forEach(s => {
  const b = el('div', 'blk', esc(s.id + ' ' + s.name));
  b.style.left = pct(s.fromSec) + '%';
  b.style.width = pct(s.toSec - s.fromSec) + '%';
  b.style.background = s.color;
  b.title = s.id + ' ' + s.name + ' · ' + fmt(s.fromSec) + '–' + fmt(s.toSec);
  rSeg.appendChild(b);
});
TL.appendChild(rSeg);

// shots
const rShot = row(28);
const shotBlocks = {};
V.shots.forEach(sh => {
  const pending = (sh.assets || []).some(r => {
    const a = V.assets.find(x => x.id === r.id);
    return a && (a.status === '待补' || a.status === '待确认授权');
  });
  const b = el('div', 'blk shot-blk' + (pending ? ' pending' : ''));
  b.style.left = pct(sh.from) + '%';
  b.style.width = Math.max(pct(sh.dur), 0.4) + '%';
  b.style.background = pending ? '' : sh.color;
  b.innerHTML = '<span class="dot"></span>' + esc(sh.id);
  b.title = sh.id + ' · ' + fmt(sh.from) + '–' + fmt(sh.to) + ' · ' + (sh.vo || '');
  b.onclick = () => select(sh.id);
  shotBlocks[sh.id] = b;
  rShot.appendChild(b);
});
TL.appendChild(rShot);

// reading density
const rRead = row(30);
V.shots.forEach(sh => {
  if (sh.cps == null) return;
  const h = Math.min(26, Math.max(2, (sh.cps / 8) * 26));
  const bar = el('div', 'bar');
  bar.style.left = pct(sh.from) + '%';
  bar.style.width = Math.max(pct(sh.dur) - 0.15, 0.3) + '%';
  bar.style.height = h + 'px';
  bar.style.background = sh.cps > 6 ? '#c0392b' : '#7c8798';
  bar.title = sh.id + ' · ' + Math.round(sh.chars) + ' 字 / ' + sh.cps.toFixed(1) + ' 字/秒';
  rRead.appendChild(bar);
});
TL.appendChild(rRead);

// action markers
const rAct = row(16);
V.shots.forEach(sh => {
  const m = el('div', 'mk' + (sh.hasAction ? '' : ' none'));
  m.style.left = pct(sh.from + sh.dur / 2) + '%';
  m.title = sh.id + ' · ' + (sh.action || '（无动作描述）');
  rAct.appendChild(m);
});
TL.appendChild(rAct);

// sound markers
const rSnd = row(16);
V.shots.forEach(sh => {
  (sh.sound || []).forEach((snd, i) => {
    const m = el('div', 'mk snd');
    const at = sh.from + Math.min(sh.dur - 0.05, (i + 1) * sh.dur / ((sh.sound.length || 1) + 1));
    m.style.left = pct(at) + '%';
    m.title = sh.id + ' · ' + (snd.event || '') + ' · ' + (snd.source || '') + (snd.detail ? ' · ' + snd.detail : '');
    rSnd.appendChild(m);
  });
});
TL.appendChild(rSnd);

/* ---- detail ---- */
const D = document.getElementById('detail');
function select(id) {
  selected = selected === id ? null : id;
  Object.entries(shotBlocks).forEach(([k, b]) => {
    b.classList.toggle('sel', k === selected);
    b.classList.toggle('dim', selected !== null && k !== selected);
  });
  document.querySelectorAll('#shots tr[data-id]').forEach(tr => tr.classList.toggle('hl', tr.dataset.id === selected));
  if (!selected) { D.innerHTML = '<div class="empty">点上方时间轴里的镜头块，或下面表格的行。</div>'; return; }
  const sh = V.shots.find(x => x.id === selected);
  if (!sh) return;
  const seg = V.segments.find(s => s.id === sh.seg);
  const assetTags = (sh.assets || []).map(r => {
    const a = V.assets.find(x => x.id === r.id);
    const cls = 'tag asset' + (a && a.fileOk ? '' : ' missing');
    return '<span class="' + cls + '" data-asset="' + esc(r.id) + '">' + esc(r.id) + (a ? ' · ' + esc(a.status) : ' · 未登记') + '</span>';
  }).join('') || '<span style="color:var(--muted)">无（纯图形绘制）</span>';
  const thumbs = (sh.assets || []).map(r => {
    const a = V.assets.find(x => x.id === r.id);
    if (!a || !a.thumb) return '';
    return '<figure><img src="' + a.thumb + '" alt="' + esc(a.id) + '"><figcaption>' + esc(a.id) + ' ' + esc(a.kind || '') + '</figcaption></figure>';
  }).join('');
  const sounds = (sh.sound || []).map(s => '<div>· ' + esc(s.event) + ' → ' + esc(s.source) + (s.detail ? '（' + esc(s.detail) + '）' : '') + (s.at ? ' @ ' + esc(s.at) : '') + '</div>').join('') || '<span style="color:var(--muted)">无</span>';
  D.innerHTML =
    '<h3>' + esc(sh.id) + '　' + esc(sh.seg) + ' ' + esc(sh.segName) + '</h3>' +
    '<div class="sub">' + fmt(sh.from) + ' – ' + fmt(sh.to) + ' · ' + sh.dur.toFixed(1) + 's · ' + esc(sh.sync || '未标') + ' · ' + Math.round(sh.chars) + ' 字' + (sh.cps ? ' · ' + sh.cps.toFixed(1) + ' 字/秒' : '') + '</div>' +
    '<div class="kv">' +
    '<div class="k">旁白</div><div class="v">' + esc(sh.vo) + '</div>' +
    '<div class="k">画面</div><div class="v">' + esc(sh.scene) + '</div>' +
    (sh.onscreen.length ? '<div class="k">画面文字</div><div class="v">' + sh.onscreen.map(t => '<span class="tag">' + esc(t) + '</span>').join('') + '</div>' : '') +
    '<div class="k">素材</div><div class="v">' + assetTags + '</div>' +
    (thumbs ? '<div class="k"></div><div class="v"><div class="thumbs">' + thumbs + '</div></div>' : '') +
    '<div class="k">动作</div><div class="v">' + esc(sh.action) + '</div>' +
    '<div class="k">转场</div><div class="v">' + esc(sh.transition) + '</div>' +
    '<div class="k">声音</div><div class="v">' + sounds + '</div>' +
    (sh.note ? '<div class="k">备注</div><div class="v">' + esc(sh.note) + '</div>' : '') +
    '</div>';
  D.querySelectorAll('[data-asset]').forEach(n => n.onclick = () => highlightAsset(n.dataset.asset));
}

/* ---- segments table ---- */
const ST = document.getElementById('segs');
ST.innerHTML = '<thead><tr><th>段</th><th>名称</th><th>时间</th><th>镜</th><th>均读速</th></tr></thead><tbody>' +
  V.segments.map(s =>
    '<tr><td><b style="color:' + s.color + '">' + esc(s.id) + '</b></td>' +
    '<td>' + esc(s.name) + '<div style="font:10px var(--mono);color:var(--muted)">' + esc(s.dir || '') + '</div></td>' +
    '<td style="font:11px var(--mono)">' + fmt(s.fromSec) + '–' + fmt(s.toSec) + '</td>' +
    '<td>' + s.shots + '</td>' +
    '<td>' + (s.cpm ? s.cpm.toFixed(1) : '—') + '</td></tr>').join('') + '</tbody>';

/* ---- shots table ---- */
const SH = document.getElementById('shots');
SH.innerHTML = '<thead><tr><th>镜</th><th>段</th><th>时间</th><th>旁白</th><th>画面</th><th>素材</th><th>字/秒</th></tr></thead><tbody>' +
  V.shots.map(sh =>
    '<tr class="clickable" data-id="' + esc(sh.id) + '">' +
    '<td style="font:11px var(--mono)"><b>' + esc(sh.id) + '</b></td>' +
    '<td style="color:' + sh.color + ';font:11px var(--mono)">' + esc(sh.seg) + '</td>' +
    '<td style="font:11px var(--mono);white-space:nowrap">' + fmt(sh.from) + '<br>' + fmt(sh.to) + '</td>' +
    '<td>' + esc(sh.vo) + '</td>' +
    '<td>' + esc(sh.scene) + '</td>' +
    '<td style="font:11px var(--mono)">' + sh.assets.map(r => esc(r.id)).join('<br>') + '</td>' +
    '<td style="font:11px var(--mono)' + (sh.cps > 6 ? ';color:#c0392b;font-weight:600' : '') + '">' + (sh.cps ? sh.cps.toFixed(1) : '—') + '</td>' +
    '</tr>').join('') + '</tbody>';
SH.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => select(tr.dataset.id));

/* ---- assets table ---- */
const AT = document.getElementById('assets');
let assetRows = {};
AT.innerHTML = '<thead><tr><th></th><th>编号</th><th>类型</th><th>文件</th><th>规格</th><th>归段</th><th>状态</th><th>引用于</th></tr></thead><tbody>' +
  V.assets.map(a =>
    '<tr class="clickable" data-asset-row="' + esc(a.id) + '">' +
    '<td class="thumb-cell">' + (a.thumb ? '<img src="' + a.thumb + '" alt="">' : '<div class="ph">' + esc(a.kind || '—') + '</div>') + '</td>' +
    '<td style="font:11px var(--mono)"><b>' + esc(a.id) + '</b></td>' +
    '<td>' + esc(a.kind || '') + '</td>' +
    '<td style="font:11px var(--mono);word-break:break-all">' + esc(a.file || '—') + (a.note ? '<div style="color:var(--muted);font-family:inherit;margin-top:3px">' + esc(a.note) + '</div>' : '') + '</td>' +
    '<td style="font:11px var(--mono)">' + esc(a.size || '未测') + (a.duration ? '<br>' + Number(a.duration).toFixed(2) + 's' : '') + '</td>' +
    '<td><span style="color:' + a.color + ';font:11px var(--mono)">' + esc(a.seg || '—') + '</span></td>' +
    '<td><span class="' + statusClass(a.status || '') + '">' + esc(a.status || '—') + '</span></td>' +
    '<td><div class="matrix">' + V.shots.map(sh => '<div class="mx ' + (a.usedBy.includes(sh.id) ? 'on' : 'off') + '" title="' + esc(sh.id) + '"></div>').join('') + '</div>' +
    '<div style="font:10px var(--mono);color:var(--muted);margin-top:2px">' + (a.usedBy.length ? a.usedBy.join(' ') : '未使用') + '</div></td>' +
    '</tr>').join('') + '</tbody>';
AT.querySelectorAll('tr[data-asset-row]').forEach(tr => { assetRows[tr.dataset.assetRow] = tr; tr.onclick = () => highlightAsset(tr.dataset.assetRow); });

function highlightAsset(id) {
  Object.entries(assetRows).forEach(([k, tr]) => tr.classList.toggle('hl', k === id));
  const imgs = document.querySelectorAll('#assets tr.hl img');
  if (imgs.length) imgs[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/* ---- risks ---- */
const RK = document.getElementById('risks');
RK.innerHTML = V.risks.length
  ? V.risks.map(r => '<div class="risk ' + r.level + '"><span class="lv">' + (r.level === 'error' ? '阻断' : '风险') + '</span><span>' + esc(r.msg) + '</span>' + (r.where ? '<span class="where">' + esc(r.where) + '</span>' : '') + '</div>').join('')
  : '<div class="empty">无</div>';
</script>
</body>
</html>`;
}

/* ---------------- CSV ---------------- */

function toCSV(view) {
  const head = ['镜号', '段', '起始', '结束', '时长(s)', '同步', '旁白', '画面', '画面文字', '素材', '动作', '转场', '声音', '备注', '字/秒'];
  const q = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = view.shots.map((s) => [
    s.id, s.seg, s.fromText, s.toText, s.dur.toFixed(1), s.sync || '',
    s.vo || '', s.scene || '', s.onscreen.join(' / '),
    s.assets.map((r) => r.id + (r.in ? `(${r.in}-${r.out || ''})` : '') + (r.region ? `[${r.region}]` : '')).join(' '),
    s.action || '', s.transition || '',
    s.sound.map((x) => `${x.event}→${x.source}${x.detail ? `(${x.detail})` : ''}${x.at ? `@${x.at}` : ''}`).join(' | '),
    s.note || '', s.cps ? s.cps.toFixed(1) : '',
  ]);
  return '﻿' + [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
}

/* ---------------- main ---------------- */

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('用法：node scripts/review.mjs --project <项目根> [--force] [--no-thumbs]');
    process.exit(2);
  }
  const projectRoot = path.resolve(args.project);
  const result = validate(projectRoot);
  if (!result.ctx) {
    for (const e of result.errors) console.error(`[${e.code}] ${e.msg}`);
    process.exit(1);
  }
  writeOverview(projectRoot);
  const outDir = path.join(projectRoot, '03_视觉设计');
  const htmlPath = path.join(outDir, '审阅.html');
  const csvPath = path.join(outDir, '审阅.csv');

  if (result.errors.length && !args.force) {
    console.log(csi(31, `✗ 硬校验未通过（${result.errors.length} 条），不生成审阅页。`));
    for (const e of result.errors) console.log(`  [${e.code}] ${e.msg}`);
    if (result.warnings.length) {
      console.log(csi(33, `\n另有 ${result.warnings.length} 条风险：`));
      for (const w of result.warnings) console.log(`  [${w.code}] ${w.msg}`);
    }
    console.log('\n修完 03_视觉设计/脚本.json 后重跑；确要预览问题稿可加 --force。');
    process.exit(1);
  }

  const assetViews = buildAssetView(projectRoot, result.ctx.index, Boolean(args['no-thumbs']));
  const view = buildView(projectRoot, result.ctx, result, assetViews);
  fs.writeFileSync(htmlPath, renderHTML(view), 'utf8');
  fs.writeFileSync(csvPath, toCSV(view), 'utf8');

  const sizeKB = (fs.statSync(htmlPath).size / 1024).toFixed(0);
  console.log(csi(result.errors.length ? 33 : 32,
    `${result.errors.length ? '⚠' : '✓'} 审阅页已生成`));
  console.log(`  03_视觉设计/审阅.html  (${sizeKB} KB，单文件，可直接发/离线打开)`);
  console.log(`  03_视觉设计/审阅.csv`);
  console.log(`  ${view.stats.segments} 段 / ${view.stats.shots} 镜 ｜ 已对点 ${view.stats.synced}/${view.stats.shots} ｜ 素材 ${view.stats.assets}（待补 ${view.stats.todo}）`);
  if (result.errors.length) console.log(csi(31, `  阻断 ${result.errors.length} 条（--force 生成，仅用于定位）`));
  if (result.warnings.length) console.log(csi(33, `  风险 ${result.warnings.length} 条，已列在页面底部`));
}

if (isMain(import.meta.url)) main();
