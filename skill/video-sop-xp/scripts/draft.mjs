#!/usr/bin/env node
import { writeOverview } from './overview.mjs';
// 按 SRT 和段落表生成脚本骨架：镜头 ID、时间、vo 原文、空字段。
// 故意把长句拆开、标「未对点」，交给总控补画面与动作。
// 用法：node scripts/draft.mjs --project <根> --segments seg.json [--max-sec 6] [--apply]

import fs from 'node:fs';
import path from 'node:path';
import { loadJSON, exists, parseTime, parseArgs, fmtTime, readableChars, csi, isMain } from './lib.mjs';

const SENT_SPLIT = /(?<=[。！？；!?;])|(?<=[，、,])/;

function readSRT(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const cues = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    let i = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
    const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(lines[i] || '');
    if (!m) continue;
    const sec = (h, mi, s, ms) => Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms) / 1000;
    cues.push({ from: sec(m[1], m[2], m[3], m[4]), to: sec(m[5], m[6], m[7], m[8]), text: lines.slice(i + 1).join(' ') });
  }
  return cues;
}

/** 把一条 SRT 块按标点 + 最大时长拆成句子，按字数比例分时间 */
function splitCue(cue, maxSec) {
  const pieces = cue.text.split(SENT_SPLIT).map((s) => s.trim()).filter(Boolean);
  const totalChars = pieces.reduce((n, s) => n + readableChars(s), 0) || 1;
  const span = cue.to - cue.from;
  const out = [];
  let cursor = cue.from;
  for (let i = 0; i < pieces.length; i++) {
    const share = readableChars(pieces[i]) / totalChars;
    let to = i === pieces.length - 1 ? cue.to : cursor + span * share;
    // 单句过长：按字数再均分，避免出现 10s 一镜
    if (to - cursor > maxSec) {
      const n = Math.ceil((to - cursor) / maxSec);
      const step = (to - cursor) / n;
      const chars = pieces[i];
      let p = 0;
      for (let k = 0; k < n; k++) {
        const a = Math.round(chars.length * (k / n));
        const b = Math.round(chars.length * ((k + 1) / n));
        const seg = chars.slice(a, b).trim();
        if (seg) out.push({ from: cursor + step * k, to: cursor + step * (k + 1), text: seg });
        p = b;
      }
    } else {
      out.push({ from: cursor, to, text: pieces[i] });
    }
    cursor = to;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project || !args.segments) {
    console.error('用法：node scripts/draft.mjs --project <根> --segments seg.json [--max-sec 6] [--apply]');
    process.exit(2);
  }
  const root = path.resolve(args.project);
  const maxSec = args['max-sec'] ? Number(args['max-sec']) : 6;

  const audioDir = path.join(root, 'work', 'input', 'audio');
  const srtName = fs.existsSync(audioDir) ? fs.readdirSync(audioDir).find((f) => f.toLowerCase().endsWith('.srt')) : null;
  if (!srtName) { console.error('work/input/audio/ 下没有 SRT'); process.exit(2); }
  const cues = readSRT(path.join(audioDir, srtName));

  const segs = loadJSON(path.resolve(args.segments)).map((s) => ({
    id: s.id, name: s.name, dir: s.dir || `${s.id}_${s.name}`,
    from: s.from, to: s.to,
  }));

  // 拆分句子
  const lines = [];
  for (const cue of cues) lines.push(...splitCue(cue, maxSec));

  // 片长以实测旁白音频为准；没有音频信息时退回 SRT/段落表的较大值，并提醒。
  let durationSec = null;
  let durationSource = '';
  let audioAssetId = null;
  const indexPath = path.join(root, '04_素材', '索引.json');
  if (exists(indexPath)) {
    try {
      const idx = loadJSON(indexPath);
      const audio = (idx.assets || []).find((a) => a.kind === 'audio' && Number.isFinite(a.duration));
      if (audio) { durationSec = audio.duration; durationSource = `音频 ${audio.id}`; audioAssetId = audio.id; }
    } catch {}
  }
  if (!Number.isFinite(durationSec)) {
    durationSec = Math.max(
      cues.length ? cues[cues.length - 1].to : 0,
      segs.length ? parseTime(segs[segs.length - 1].to) : 0,
    );
    durationSource = 'SRT/段落表较大值，未读音频实测';
  }
  const segEnd = segs.length ? parseTime(segs[segs.length - 1].to) : 0;
  if (segEnd > durationSec + 0.05) {
    console.log(csi(33, `! 段落表结束于 ${fmtTime(segEnd)}，超过片长 ${fmtTime(durationSec)}（${durationSource}）；请收短最后一段或补音频`));
  } else if (segs.length && durationSec > segEnd + 0.05) {
    // 段落表短于音频：把尾巴并入最后一段，保证时间轴覆盖全片。
    segs[segs.length - 1].to = fmtTime(durationSec);
    console.log(csi(33, `! 段落表只到 ${fmtTime(segEnd)}，已把最后一段延到片长 ${fmtTime(durationSec)}（${durationSource}）；尾段画面需自行安排`));
  }

  // 行跨段界时在边界处切开，保证每个镜头只属于一个段
  const segEdges = segs.map((s) => ({ id: s.id, at: parseTime(s.from) })).slice(1);
  const cutLines = [];
  for (const line of lines) {
    let start = line.from;
    const cuts = segEdges.filter((e) => e.at > start + 0.01 && e.at < line.to - 0.01).map((e) => e.at).sort((a, b) => a - b);
    for (const cut of [...cuts, line.to]) {
      if (cut - start > 0.05) cutLines.push({ from: start, to: cut, text: line.text });
      start = cut;
    }
  }

  // 分配段落：用镜头起点判定所属段，再夹到段边界内
  const segAt = (t) => segs.find((s) => t >= parseTime(s.from) - 0.01 && t < parseTime(s.to) + 0.01) ?? null;
  const shots = [];
  let n = 0;
  for (const line of cutLines) {
    const seg = segAt(line.from);
    if (!seg) continue;
    const segFrom = parseTime(seg.from);
    const segTo = parseTime(seg.to);
    const from = Math.max(line.from, segFrom);
    const to = Math.min(line.to, segTo);
    if (to - from <= 0.05) continue;   // 边界处切出来的零长度残片直接丢掉
    n++;
    shots.push({
      id: `S${String(n).padStart(2, '0')}`,
      seg: seg.id,
      from: fmtTime(from),
      to: fmtTime(to),
      sync: '未对点',
      vo: line.text,
      scene: '',
      onscreen: [],
      assets: [],
      action: '',
      transition: '',
      sound: [],
      note: '',
    });
  }

  // 分句后相邻镜头可能留下静音空档（SRT 块间空隙 < 段界）。
  // 把空档并给前一个镜头，但不越过段界，保证时间轴连续且不跨段。
  for (let i = 0; i < shots.length - 1; i++) {
    if (shots[i].seg !== shots[i + 1].seg) continue;
    const next = parseTime(shots[i + 1].from);
    const cur = parseTime(shots[i].to);
    if (next - cur > 0.02) shots[i].to = fmtTime(next);
  }

  // 段落首尾贴齐段界：段内第一镜从段起点开始，最后一镜到段终点结束。
  // 这样时间轴整片无缝，段界处的静音由相邻镜头的动作吸收。
  for (const seg of segs) {
    const list = shots.filter((s) => s.seg === seg.id);
    if (!list.length) continue;
    list[0].from = seg.from;
    list[list.length - 1].to = seg.to;
  }

  // 镜头之间仍可能有空档（同一段内两边都是空档吸收不到），并给前一镜。
  for (let i = 0; i < shots.length - 1; i++) {
    const next = parseTime(shots[i + 1].from);
    const cur = parseTime(shots[i].to);
    if (next - cur > 0.02) shots[i].to = fmtTime(next);
  }

  // 尾静音并入最后一镜，但不越过最后一段的段界。
  // 音频比段落表长时只提示，不擅自把镜头拉出段外。
  if (shots.length && Number.isFinite(durationSec)) {
    const last = shots[shots.length - 1];
    const lastSeg = segs.find((s) => s.id === last.seg);
    const limit = Math.min(durationSec, lastSeg ? parseTime(lastSeg.to) : durationSec);
    if (parseTime(last.to) < limit - 0.02) last.to = fmtTime(limit);
    if (lastSeg && durationSec > parseTime(lastSeg.to) + 0.05) {
      console.log(csi(33, `! 音频长 ${fmtTime(durationSec)}，段落表只到 ${fmtTime(parseTime(lastSeg.to))}；尾部 ${(durationSec - parseTime(lastSeg.to)).toFixed(1)}s 没有画面，需补一段或收尾`));
    }
  }

  // 没有镜头落进来的段
  const missing = segs.filter((s) => !shots.some((x) => x.seg === s.id));

  const scriptPath = path.join(root, '03_视觉设计', '脚本.json');
  let prev = null;
  if (exists(scriptPath)) {
    try { prev = loadJSON(scriptPath); } catch {}
  }
  const out = {
    version: prev?.version && prev.version !== 'v00' ? prev.version : 'v01',
    project: {
      ...(prev?.project ?? {}),
      width: prev?.project?.width ?? 1920,
      height: prev?.project?.height ?? 1080,
      fps: prev?.project?.fps ?? 30,
      duration: fmtTime(durationSec),
      audio: prev?.project?.audio ?? audioAssetId,
      bgm: prev?.project?.bgm ?? { present: false, note: '' },
    },
    segments: segs,
    shots,
    changes: [...(prev?.changes ?? []), `draft：按 SRT 切成 ${shots.length} 镜（每镜 ≤ ${maxSec}s），场景/动作待补`],
  };

  console.log(`SRT ${cues.length} 块 → ${lines.length} 句 → ${shots.length} 镜，共 ${segs.length} 段`);
  for (const s of segs) {
    const list = shots.filter((x) => x.seg === s.id);
    const len = list.reduce((a, x) => a + (parseTime(x.to) - parseTime(x.from)), 0);
    console.log(`  ${s.id} ${s.name}  ${list.length} 镜 / ${len.toFixed(1)}s`);
  }
  if (missing.length) console.log(csi(33, `! 这些段没有素材镜头落在段内：${missing.map((s) => s.id).join(', ')}`));

  if (!args.apply) {
    console.log(csi(90, '\n未写盘。确认后加 --apply（会覆盖 03_视觉设计/脚本.json 的 shots）。'));
    return;
  }
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  // 段定下来了就建三处同名目录，保证素材/设计/工程按段对齐
  for (const s of segs) {
    for (const rel of [
      `04_素材/${s.dir}/图片`, `04_素材/${s.dir}/视频`, `04_素材/${s.dir}/音频`,
      `03_视觉设计/分段/${s.dir}`, `05_制作工程/${s.dir}`,
    ]) {
      try { fs.mkdirSync(path.join(root, rel), { recursive: true }); } catch {}
    }
  }
  writeOverview(root);
  console.log(csi(32, `\n✓ 已写 03_视觉设计/脚本.json（${shots.length} 镜）`));
  console.log('  下一步：补 scene/onscreen/action/transition/assets，再跑 review.mjs');
}

if (isMain(import.meta.url)) main();
