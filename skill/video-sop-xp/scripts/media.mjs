// 媒体探测与登记用的共用常量（assets.mjs / studio.mjs 都用这一份）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const KIND_DIR = { image: '图片', video: '视频', audio: '音频' };

export const EXT_KIND = {
  '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.webp': 'image', '.gif': 'image', '.svg': 'image',
  '.mp4': 'video', '.mov': 'video', '.m4v': 'video', '.webm': 'video', '.mkv': 'video',
  '.wav': 'audio', '.mp3': 'audio', '.m4a': 'audio', '.aac': 'audio', '.flac': 'audio',
};

export const SKIP_EXT = new Set(['.srt', '.ass', '.vtt', '.txt', '.md', '.json']);

export function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

/** 量规格与时长；量不到返回 未测 / null，不抛错。 */
export function probe(file, kind) {
  if (kind === 'image') {
    try {
      const out = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { encoding: 'utf8' });
      const w = /pixelWidth:\s*(\d+)/.exec(out)?.[1];
      const h = /pixelHeight:\s*(\d+)/.exec(out)?.[1];
      if (w && h) return { size: `${w}x${h}`, duration: null };
    } catch {}
    return { size: '未测', duration: null };
  }
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_type,width,height,duration,sample_rate,channels:format=duration',
      '-of', 'json', file], { encoding: 'utf8' });
    const d = JSON.parse(out);
    const v = d.streams.find((s) => s.codec_type === 'video');
    const a = d.streams.find((s) => s.codec_type === 'audio');
    const dur = Number(v?.duration || a?.duration || d.format?.duration);
    if (kind === 'video') {
      const size = v ? `${v.width}x${v.height}` : '未测';
      return { size, duration: Number.isFinite(dur) ? Number(dur.toFixed(3)) : null, hasAudio: Boolean(a) };
    }
    if (kind === 'audio') {
      const size = a ? `${a.sample_rate}Hz/${a.channels}ch` : '未测';
      return { size, duration: Number.isFinite(dur) ? Number(dur.toFixed(3)) : null };
    }
  } catch {}
  return { size: '未测', duration: null };
}

export function walk(dir, out = []) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** 可登记的投料文件（排掉字幕、隐藏文件和不认识的扩展名）。 */
export function listInputFiles(root) {
  const inputDir = path.join(root, 'work', 'input');
  return walk(inputDir).filter((f) => {
    const e = path.extname(f).toLowerCase();
    return !SKIP_EXT.has(e) && EXT_KIND[e] && !path.basename(f).startsWith('.');
  });
}

export function kindOf(file) {
  return EXT_KIND[path.extname(file).toLowerCase()] || null;
}

/**
 * 缩略图（JPEG buffer）。图片走 sips，视频用 ffmpeg 取一帧。
 * 失败返回 null，调用方自己降级成占位块。
 */
export function thumbBuffer(file, kind, maxPx = 200) {
  const tmp = path.join(process.env.TMPDIR || '/tmp', `vsp-thumb-${process.pid}-${Math.random().toString(36).slice(2)}.jpg`);
  try {
    if (kind === 'image') {
      execFileSync('/usr/bin/sips', ['-Z', String(maxPx), '-s', 'format', 'jpeg', file, '--out', tmp], { stdio: 'ignore' });
    } else if (kind === 'video') {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '1', '-i', file, '-map', '0:v:0',
        '-frames:v', '1', '-vf', `scale=${maxPx}:-1`, tmp], { stdio: 'ignore' });
    } else return null;
    const buf = fs.readFileSync(tmp);
    fs.unlinkSync(tmp);
    return buf;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return null;
  }
}
