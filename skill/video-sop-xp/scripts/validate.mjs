#!/usr/bin/env node
// 读取脚本.json + 素材索引.json，执行硬校验。
// 用法：node scripts/validate.mjs --project <项目根> [--json]

import fs from 'node:fs';
import path from 'node:path';
import {
  parseTime, fmtTime, fmtDur, loadJSON, exists, readableChars,
  parseArgs, csi, isMain,
} from './lib.mjs';

const ASSET_STATUS = new Set(['已有', '待补', '我来做', '待确认授权', '不用']);
const SYNC_VALUES = new Set(['句级对点', '未对点', '词级对点']);
const SOUND_SOURCES = new Set(['原声', '开源库', '合成', '人声', '无']);
const REQUIRED_SHOT_FIELDS = ['id', 'seg', 'from', 'to', 'sync', 'vo', 'scene', 'action', 'transition'];

const READING_WARN_CPS = 6;      // 屏幕字/秒 风险阈值
const SHOT_LONG_SEC = 4;         // 单镜偏长阈值
const SHOT_MAX_SEC = 8;          // 单镜上限
const OVERLAP_TOL = 0.05;        // 允许的秒级浮点误差

export function loadProject(projectRoot) {
  const scriptPath = path.join(projectRoot, '03_视觉设计', '脚本.json');
  const indexPath = path.join(projectRoot, '04_素材', '索引.json');
  return {
    projectRoot,
    scriptPath,
    indexPath,
    script: loadJSON(scriptPath),
    index: loadJSON(indexPath),
  };
}

export function validate(projectRoot) {
  const errors = [];
  const warnings = [];
  const err = (code, msg, where) => errors.push({ code, msg, where });
  const warn = (code, msg, where) => warnings.push({ code, msg, where });

  let ctx;
  try {
    ctx = loadProject(projectRoot);
  } catch (e) {
    err('FILES', `读取脚本/索引失败：${e.message}`);
    return { errors, warnings, stats: null, ctx: null };
  }

  const { script, index } = ctx;
  const assets = Array.isArray(index.assets) ? index.assets : [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const segments = Array.isArray(script.segments) ? script.segments : [];
  const segById = new Map(segments.map((s) => [s.id, s]));
  const shots = Array.isArray(script.shots) ? script.shots : [];

  // ---- 项目级 ----
  if (!script.project || typeof script.project !== 'object') err('PROJECT', '缺少 project 字段');
  const proj = script.project ?? {};
  if (!Number.isFinite(proj.width) || !Number.isFinite(proj.height)) err('PROJECT', 'project.width/height 必须是数字');
  if (!Number.isFinite(proj.fps) || proj.fps <= 0) err('PROJECT', 'project.fps 必须是正数');
  const duration = parseTime(proj.duration);
  if (!Number.isFinite(duration) || duration <= 0) err('PROJECT', 'project.duration 必须是 mm:ss.s');
  if (proj.audio) {
    const a = byId.get(proj.audio);
    if (!a) err('PROJECT', `旁白音频 ${proj.audio} 不在索引里`);
    else if (!exists(path.join(projectRoot, '04_素材', a.file))) err('PROJECT', `旁白音频文件缺失：${a.file}`);
  }
  if (!segments.length) err('SEGMENTS', 'segments 为空');

  // ---- 素材索引 ----
  const seenAsset = new Set();
  for (const a of assets) {
    if (!a.id) { err('INDEX', '素材缺少 id'); continue; }
    if (seenAsset.has(a.id)) err('INDEX', `素材编号重复：${a.id}`);
    seenAsset.add(a.id);
    if (a.status && !ASSET_STATUS.has(a.status)) err('INDEX', `${a.id} 的 status 非法：${a.status}`);
    if (!a.seg) err('INDEX', `${a.id} 缺少 seg（归段）`);
    else if (a.seg !== '公共' && !segById.has(a.seg)) err('INDEX', `${a.id} 的 seg=${a.seg} 不在 segments 里`);
    if (['已有', '不用'].includes(a.status)) {
      if (!a.file) err('INDEX', `${a.id} 状态为「${a.status}」但缺少 file`);
      else if (!exists(path.join(projectRoot, '04_素材', a.file))) err('INDEX', `${a.id} 文件不存在：04_素材/${a.file}`, a.id);
      else {
        // 物理位置必须与 seg 一致
        const top = a.file.split('/')[0];
        if (a.seg === '公共' && top !== '公共') err('INDEX', `${a.id} 标记为公共，但文件在 ${top}/ 下`);
        if (a.seg && a.seg !== '公共' && !top.startsWith(a.seg)) err('INDEX', `${a.id} 标记为 ${a.seg}，但文件在 ${top}/ 下`);
      }
    }
    if (a.source && !exists(path.join(projectRoot, a.source))) warn('INDEX', `${a.id} 的来源 ${a.source} 已不存在`, a.id);
  }

  // ---- 段落 ----
  let prevTo = -Infinity;
  for (const s of segments) {
    if (!s.id) err('SEGMENTS', '段缺少 id');
    if (!s.dir) err('SEGMENTS', `${s.id} 缺少 dir`);
    else if (s.dir.split('/').length !== 1) err('SEGMENTS', `${s.id} 的 dir 不能含路径分隔符：${s.dir}`);
    const from = parseTime(s.from);
    const to = parseTime(s.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) err('SEGMENTS', `${s.id} 时间非法：${s.from}–${s.to}`);
    if (Number.isFinite(from) && from < prevTo - OVERLAP_TOL) err('SEGMENTS', `${s.id} 与上一段重叠`);
    if (Number.isFinite(from)) prevTo = Math.max(prevTo, Number.isFinite(to) ? to : from);
  }
  // 段名即目录名
  for (const s of segments) {
    if (!s.dir) continue;
    const d = path.join(projectRoot, '04_素材', s.dir);
    if (!fs.existsSync(d)) warn('SEGMENTS', `段目录不存在：04_素材/${s.dir}（大纲定段后应建）`, s.id);
  }

  // ---- 镜头 ----
  if (!shots.length) err('SHOTS', 'shots 为空');
  const seenShot = new Set();
  const sorted = [...shots].sort((a, b) => parseTime(a.from) - parseTime(b.from));
  const usedAssets = new Set();
  const segBounds = new Map();
  const segFirstIdx = new Map();   // 段首镜
  const segLastIdx = new Map();    // 段尾镜
  const shotById = new Map(shots.map((s) => [s.id, s]));

  for (const sh of shots) {
    const where = sh.id || '(无 id)';
    for (const f of REQUIRED_SHOT_FIELDS) {
      if (sh[f] === undefined || sh[f] === null || String(sh[f]).trim() === '') err('SHOT', `${where} 缺少 ${f}`, where);
    }
    if (!sh.id) continue;
    if (seenShot.has(sh.id)) err('SHOT', `镜号重复：${sh.id}`, where);
    seenShot.add(sh.id);
    if (sh.sync && !SYNC_VALUES.has(sh.sync)) err('SHOT', `${where} 的 sync 非法：${sh.sync}`, where);

    const seg = segById.get(sh.seg);
    if (!seg) err('SHOT', `${where} 的 seg=${sh.seg} 不存在`, where);

    const from = parseTime(sh.from);
    const to = parseTime(sh.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      err('SHOT', `${where} 时间非法：${sh.from}–${sh.to}`, where);
      continue;
    }
    const dur = to - from;
    if (dur > SHOT_MAX_SEC) err('SHOT', `${where} 时长 ${fmtDur(dur)}，超过单镜上限 ${SHOT_MAX_SEC}s`, where);
    if (dur > SHOT_LONG_SEC) warn('SHOT', `${where} 时长 ${fmtDur(dur)}，超过 ${SHOT_LONG_SEC}s，确认不是多件事在挤`, where);

    // 段边界：镜头必须落在段内
    if (seg) {
      const sf = parseTime(seg.from);
      const st = parseTime(seg.to);
      if (Number.isFinite(sf) && from < sf - OVERLAP_TOL) err('SHOT', `${where} 起点早于段 ${seg.id} 起点`, where);
      if (Number.isFinite(st) && to > st + OVERLAP_TOL) err('SHOT', `${where} 终点超出段 ${seg.id} 终点`, where);
      if (!segBounds.has(seg.id)) segBounds.set(seg.id, { min: from, max: to, shots: [] });
      const b = segBounds.get(seg.id);
      b.min = Math.min(b.min, from);
      b.max = Math.max(b.max, to);
      b.shots.push(where);
      segFirstIdx.set(seg.id, segFirstIdx.get(seg.id) ?? where);
      segLastIdx.set(seg.id, where);
    }

    // 素材
    const list = Array.isArray(sh.assets) ? sh.assets : [];
    if (sh.assets !== undefined && !Array.isArray(sh.assets)) err('SHOT', `${where} 的 assets 必须是数组`, where);
    const seenInShot = new Set();
    for (const ref of list) {
      const id = typeof ref === 'string' ? ref : ref?.id;
      if (!id) { err('SHOT', `${where} 有素材条目缺少 id`, where); continue; }
      if (seenInShot.has(id)) warn('SHOT', `${where} 重复引用 ${id}`, where);
      seenInShot.add(id);
      usedAssets.add(id);
      const a = byId.get(id);
      if (!a) { err('SHOT', `${where} 引用未登记素材 ${id}`, where); continue; }
      if (a.status === '不用') err('SHOT', `${where} 引用了标记为「不用」的素材 ${id}`, where);
      if (a.status === '待补' || a.status === '待确认授权') {
        err('BLOCK', `${where} 引用 ${id}（${a.status}）——阻断项`, where);
      }
      // 跨段引用
      if (a.seg && a.seg !== '公共' && a.seg !== sh.seg) {
        err('CROSS', `${where} 在段 ${sh.seg} 却引用段 ${a.seg} 的素材 ${id}`, where);
      }
      // 取用区间
      if (typeof ref === 'object' && ref.in && ref.out && a.kind === 'video') {
        const iv = parseTime(ref.in), ov = parseTime(ref.out);
        if (Number.isFinite(a.duration) && ov > a.duration + OVERLAP_TOL) {
          err('SHOT', `${where} 取用 ${id} 到 ${fmtTime(ov)}，超出素材时长 ${fmtDur(a.duration)}`, where);
        }
        if (Number.isFinite(iv) && Number.isFinite(ov) && ov <= iv) err('SHOT', `${where} 引用 ${id} 的取用区间非法`, where);
      }
    }
    if (list.length && sh.scene && !String(sh.scene).trim()) err('SHOT', `${where} 有素材却没有画面描述`, where);

    // 声音
    if (sh.sound !== undefined) {
      if (!Array.isArray(sh.sound)) err('SHOT', `${where} 的 sound 必须是数组`, where);
      else {
        for (const s of sh.sound) {
          if (!s || typeof s !== 'object') { err('SHOT', `${where} sound 条目必须是对象`, where); continue; }
          if (!s.event) err('SHOT', `${where} 的 sound 缺少 event`, where);
          if (!SOUND_SOURCES.has(s.source)) err('SHOT', `${where} 的音效来源非法：${s.source}`, where);
          if (s.source === '开源库' && !String(s.detail || '').trim()) err('SHOT', `${where} 的「开源库」音效缺少 detail（检索词）`, where);
        }
      }
    }

    // 读字速率：封面文字（onscreen）才是屏幕要读的字。
    // 没写 onscreen 的镜头，旁白是配音说的话，不是屏幕字，不参与读速计算。
    const text = Array.isArray(sh.onscreen) ? sh.onscreen.join('') : '';
    const chars = readableChars(text);
    if (chars > 0 && dur > 0 && chars / dur > READING_WARN_CPS) {
      warn('READ', `${where} 屏幕 ${chars} 字 / ${fmtDur(dur)} = ${(chars / dur).toFixed(1)} 字/秒，超 ${READING_WARN_CPS}`, where);
    }
  }

  // ---- 时间连续性 ----
  let cursor = 0;
  let prevId = null;
  for (const sh of sorted) {
    const from = parseTime(sh.from);
    const to = parseTime(sh.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const gap = from - cursor;
    if (prevId === null && gap > OVERLAP_TOL) err('TIMELINE', `首个镜头从 ${fmtTime(from)} 开始，前面有 ${fmtDur(gap)} 空档`, sh.id);
    if (prevId !== null) {
      if (gap > OVERLAP_TOL) err('TIMELINE', `${prevId} → ${sh.id} 之间有 ${fmtDur(gap)} 空档`, sh.id);
      if (gap < -OVERLAP_TOL) err('TIMELINE', `${prevId} → ${sh.id} 重叠 ${fmtDur(-gap)}`, sh.id);
    }
    cursor = to;
    prevId = sh.id;
  }
  if (Number.isFinite(duration) && Math.abs(cursor - duration) > 0.15) {
    const d = duration - cursor;
    err('TIMELINE', `镜头结束于 ${fmtTime(cursor)}，与片长 ${fmtTime(duration)} 差 ${fmtDur(Math.abs(d))}（${d > 0 ? '缺' : '超'}）`);
  }

  // ---- 段内至少一镜；段首尾接上 ----
  for (const s of segments) {
    if (!segBounds.has(s.id)) err('SEGMENTS', `段 ${s.id} 没有任何镜头`, s.id);
  }

  // ---- 未使用素材 ----
  for (const a of assets) {
    if (a.status === '不用') continue;
    if (proj.audio && a.id === proj.audio) continue;   // 旁白音频挂在 project.audio，不算镜头引用
    if (!usedAssets.has(a.id)) warn('UNUSED', `${a.id} 未被任何镜头引用`, a.id);
  }

  // ---- 统计 ----
  const todoAssets = assets.filter((a) => a.status === '待补' || a.status === '待确认授权');
  const syncCount = shots.filter((s) => s.sync === '句级对点' || s.sync === '词级对点').length;
  const stats = {
    duration,
    segments: segments.length,
    shots: shots.length,
    synced: syncCount,
    assets: assets.length,
    todoAssets: todoAssets.length,
    errors: errors.length,
    warnings: warnings.length,
    shotsBySeg: Object.fromEntries(segments.map((s) => [s.id, (segBounds.get(s.id)?.shots ?? []).length])),
    perShot: Object.fromEntries(shots.filter((s) => s.id).map((s) => {
      const f = parseTime(s.from), t = parseTime(s.to);
      const text = Array.isArray(s.onscreen) ? s.onscreen.join('') : '';
      return [s.id, {
        seg: s.seg,
        from: f, to: t,
        dur: Number.isFinite(t) && Number.isFinite(f) ? t - f : null,
        chars: readableChars(text),
        cps: Number.isFinite(t) && Number.isFinite(f) && t > f ? readableChars(text) / (t - f) : null,
        assets: (Array.isArray(s.assets) ? s.assets : []).map((r) => (typeof r === 'string' ? r : r?.id)).filter(Boolean),
        hasAction: Boolean(String(s.action ?? '').trim()),
        sounds: Array.isArray(s.sound) ? s.sound.length : 0,
      }];
    })),
  };

  return { errors, warnings, stats, ctx };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('用法：node scripts/validate.mjs --project <项目根> [--json]');
    process.exit(2);
  }
  const projectRoot = path.resolve(args.project);
  const r = validate(projectRoot);
  if (args.json) {
    console.log(JSON.stringify({ errors: r.errors, warnings: r.warnings, stats: r.stats }, null, 2));
  } else {
    console.log(`项目：${projectRoot}`);
    if (r.stats) {
      const s = r.stats;
      console.log(`片长 ${fmtTime(s.duration)}｜${s.segments} 段 / ${s.shots} 镜｜已对点 ${s.synced}/${s.shots}｜素材 ${s.assets}（待补 ${s.todoAssets}）`);
      console.log(`每段镜数：${Object.entries(s.shotsBySeg).map(([k, v]) => `${k}=${v}`).join('  ')}`);
    }
    if (r.errors.length) {
      console.log(csi(31, `\n✗ 错误 ${r.errors.length} 条（阻断，不生成审阅页）`));
      for (const e of r.errors) console.log(`  [${e.code}] ${e.msg}`);
    } else console.log(csi(32, '\n✓ 硬校验通过'));
    if (r.warnings.length) {
      console.log(csi(33, `\n! 风险 ${r.warnings.length} 条（不阻断，须在审阅页列出）`));
      for (const w of r.warnings) console.log(`  [${w.code}] ${w.msg}`);
    }
  }
  process.exit(r.errors.length ? 1 : 0);
}

if (isMain(import.meta.url)) main();
