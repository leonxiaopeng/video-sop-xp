#!/usr/bin/env node
// SRT 体检：句级时间、时长异常、读字速率、疑似转写问题、与音频实测对齐。
// 用法：node scripts/srt.mjs --project <根> [--audio <wav>] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseTime, fmtTime, readableChars, exists, parseArgs, csi, isMain } from './lib.mjs';

const DUR_MIN = 0.5;
const DUR_MAX = 10;
const CPS_WARN = 6;

function parseSRT(text) {
  const blocks = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    let i = 0;
    if (/^\d+$/.test(lines[0].trim())) i = 1;
    const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(lines[i] || '');
    if (!m) continue;
    const toSec = (h, mi, s, ms) => Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms) / 1000;
    cues.push({
      index: cues.length + 1,
      from: toSec(m[1], m[2], m[3], m[4]),
      to: toSec(m[5], m[6], m[7], m[8]),
      text: lines.slice(i + 1).join(' ').trim(),
    });
  }
  return cues;
}

function probeDuration(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
    const n = Number(String(out).trim());
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

/** ffmpeg silencedetect：给出静音区间（切镜候选，不是句界证明） */
function silences(file, noise = -35, min = 0.18) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', `silencedetect=noise=${noise}dB:d=${min}`, '-f', 'null', '-'],
    { encoding: 'utf8' });
  const text = `${r.stderr ?? ''}`;
  const res = [];
  let start = null;
  for (const line of text.split('\n')) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line);
    const t = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line);
    if (s) start = Math.max(0, Number(s[1]));
    if (t && start !== null) { res.push({ from: start, to: Number(t[1]) }); start = null; }
  }
  return res;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('用法：node scripts/srt.mjs --project <根> [--audio <文件>] [--json]');
    process.exit(2);
  }
  const root = path.resolve(args.project);
  const audioDir = path.join(root, 'work', 'input', 'audio');
  let srtFile = args.srt ? path.resolve(args.srt) : null;
  if (!srtFile) {
    const list = fs.existsSync(audioDir) ? fs.readdirSync(audioDir).filter((f) => f.toLowerCase().endsWith('.srt')) : [];
    if (list.length !== 1) {
      console.error(list.length ? `audio/ 下有多个 SRT：${list.join(', ')}，用 --srt 指定` : 'audio/ 下没有 .srt 文件');
      process.exit(2);
    }
    srtFile = path.join(audioDir, list[0]);
  }
  const cues = parseSRT(fs.readFileSync(srtFile, 'utf8'));

  let audioFile = args.audio ? path.resolve(args.audio) : null;
  if (!audioFile) {
    const others = fs.readdirSync(audioDir).filter((f) => /\.(wav|mp3|m4a|aac|flac)$/i.test(f));
    if (others.length === 1) audioFile = path.join(audioDir, others[0]);
  }
  const audioDur = audioFile ? probeDuration(audioFile) : null;
  const sil = audioFile ? silences(audioFile) : [];

  const rows = cues.map((c) => {
    const dur = c.to - c.from;
    const chars = readableChars(c.text);
    return { ...c, dur, chars, cps: dur > 0 ? chars / dur : null };
  });

  // 句间空隙：SRT 相邻块之间
  const gaps = [];
  for (let i = 1; i < cues.length; i++) {
    if (cues[i].from > cues[i - 1].to) gaps.push({ at: cues[i - 1].to, dur: cues[i].from - cues[i - 1].to, between: [i, i + 1] });
  }

  const stat = {
    srt: path.relative(root, srtFile),
    cues: rows.length,
    textChars: rows.reduce((n, r) => n + r.chars, 0),
    audioDur,
    srtEnd: rows.length ? rows[rows.length - 1].to : null,
    srtSpan: rows.length ? rows[rows.length - 1].to - rows[0].from : null,
    silences: sil.length,
  };

  if (args.json) {
    console.log(JSON.stringify({ ...stat, cues: rows, gaps, silences: sil }, null, 2));
    return;
  }

  console.log(`SRT：${stat.srt}`);
  console.log(`  ${stat.cues} 条 · 共 ${stat.textChars} 可读字` + (audioDur ? ` · 音频实测 ${audioDur.toFixed(3)}s` : ''));
  const long = rows.filter((r) => r.dur > DUR_MAX);
  const short = rows.filter((r) => r.dur < DUR_MIN);
  const fast = rows.filter((r) => r.cps && r.cps > CPS_WARN);

  console.log('\n逐条：');
  console.log('  #  起–止              时长   字   字/秒  文本');
  for (const r of rows) {
    const flag = r.dur > DUR_MAX ? csi(33, 'LONG') : r.dur < DUR_MIN ? csi(33, 'SHORT') : r.cps > CPS_WARN ? csi(33, 'FAST') : '    ';
    console.log(`  ${String(r.index).padStart(2)} ${fmtTime(r.from)}–${fmtTime(r.to)} ${r.dur.toFixed(2).padStart(5)}s ${String(r.chars).padStart(4)} ${(r.cps ?? 0).toFixed(2).padStart(5)}  ${flag} ${r.text.slice(0, 46)}`);
  }

  const issues = [];
  if (long.length) issues.push(`${long.length} 条 > ${DUR_MAX}s（一条字幕跨太久，必须按语义再切）`);
  if (short.length) issues.push(`${short.length} 条 < ${DUR_MIN}s（一闪而过）`);
  if (fast.length) issues.push(`${fast.length} 条 > ${CPS_WARN} 字/秒（不能上整句字幕，只能上关键词）`);
  if (audioDur && stat.srtEnd && stat.srtEnd > audioDur) issues.push(`SRT 结束 ${fmtTime(stat.srtEnd)} 超出音频 ${fmtTime(audioDur)}`);
  if (cues.length && stat.srtSpan && audioDur && stat.srtSpan / audioDur < 0.9) {
    issues.push(`SRT 只覆盖音频的 ${(stat.srtSpan / audioDur * 100).toFixed(0)}%（${cues.length} 条）——多半是块级字幕，不是逐句`);
  }
  if (gaps.length) {
    const big = gaps.filter((g) => g.dur > 1);
    if (big.length) issues.push(`${big.length} 处块间空隙 > 1s：${big.map((g) => `${fmtTime(g.at)} +${g.dur.toFixed(2)}s`).join('，')}`);
  }

  console.log(issues.length ? csi(33, `\n体检结论（${issues.length}）：`) : csi(32, '\n体检结论：无异常'));
  for (const i of issues) console.log(`  · ${i}`);

  if (sil.length) {
    console.log(`\n实测静音 ${sil.length} 处（切镜候选，非句界证明）：`);
    for (const s of sil) console.log(`  ${fmtTime(s.from)}–${fmtTime(s.to)}  ${(s.to - s.from).toFixed(2)}s`);
  }
  if (cues.length <= 3) {
    console.log(csi(33, '\n提示：SRT 只有块级时间。逐字稿里句级时间只能估算，脚本 sync 一律写「未对点」。'));
  }
}

if (isMain(import.meta.url)) main();
