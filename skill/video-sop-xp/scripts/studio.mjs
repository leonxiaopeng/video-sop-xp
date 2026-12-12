#!/usr/bin/env node
import { writeOverview } from './overview.mjs';
// 本地工作台：只读文件 → 浏览器里看/改 → 保存回 03_视觉设计/脚本.json 与 04_素材/索引.json。
// 用法：node scripts/studio.mjs --project <项目根> [--port 7787] [--open]
//
// 只绑定 127.0.0.1；不开外网、不装依赖、不碰项目根以外的路径。

import fs from 'node:fs';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseTime, parseArgs, exists, csi, isMain } from './lib.mjs';
import { validate } from './validate.mjs';
import {
  readIndex, writeIndex, readSegments, reconcileIndex, adoptExternal,
  planRegistration, applyRegistration,
} from './assets.mjs';
import { thumbBuffer, KIND_DIR, kindOf } from './media.mjs';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = path.join(SKILL_DIR, 'assets', 'studio.html');

const SEG_COLORS = ['#e0653a', '#4b8ff0', '#d9a72b', '#3aa578', '#9a6ae0', '#d94a8a', '#3fa8bd', '#a3a33a'];
const ASSET_STATUS = ['已有', '待补', '我来做', '待确认授权', '不用'];

const thumbCache = new Map();   // key: id → { sig, data }

/* ---------------- 读模型 ---------------- */

function readScript(root) {
  const p = path.join(root, '03_视觉设计', '脚本.json');
  if (!exists(p)) return null;
  const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
  j.segments = Array.isArray(j.segments) ? j.segments : [];
  j.shots = Array.isArray(j.shots) ? j.shots : [];
  j.project = j.project || {};
  return j;
}

function thumbFor(root, a) {
  if (!a.file || (a.kind !== 'image' && a.kind !== 'video')) return null;
  const abs = path.join(root, '04_素材', a.file);
  let st;
  try { st = fs.statSync(abs); } catch { return null; }
  const sig = `${st.size}:${Math.round(st.mtimeMs)}`;
  const hit = thumbCache.get(a.id);
  if (hit && hit.sig === sig) return hit.data;
  const buf = thumbBuffer(abs, a.kind, 240);
  const data = buf ? `data:image/jpeg;base64,${buf.toString('base64')}` : null;
  thumbCache.set(a.id, { sig, data });
  return data;
}

const DOCS = ['03_视觉设计/导演说明.md', '03_视觉设计/制作交接.md', '02_配音/逐字稿.md', '03_视觉设计/大纲.md', '03_视觉设计/用户建议.md'];
function documents(root) {
  const names = ['03_视觉设计/分镜与素材总览.md', ...DOCS];
  const dir = path.join(root, 'work/input/audio');
  if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) {
    if (/\.(srt|txt|md)$/i.test(name)) names.push(`work/input/audio/${name}`);
  }
  return names.map(file => ({ file, editable: DOCS.includes(file),
    text: exists(path.join(root, file)) ? fs.readFileSync(inside(root, file), 'utf8') : '' }));
}
function revision(root) {
  const hash = createHash('sha256');
  for (const file of ['03_视觉设计/脚本.json', '04_素材/索引.json', ...documents(root).map(d => d.file)]) {
    hash.update(file); if (exists(path.join(root, file))) hash.update(fs.readFileSync(path.join(root, file)));
  }
  return hash.digest('hex');
}
function checkRevision(root, value) {
  if (value !== revision(root)) throw new Error('工程已被其他页面或 AI 修改，请先重新加载，再合并本页改动');
}
function inside(root, rel) {
  const base = fs.realpathSync(root);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) throw new Error('路径超出工程');
  let parent = abs;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const real = fs.realpathSync(parent);
  if (real !== base && !real.startsWith(base + path.sep)) throw new Error('软链接超出工程');
  return abs;
}

export function buildState(root) {
  const script = readScript(root);
  const index = readIndex(root);
  const segs = script?.segments || [];
  const shots = (script?.shots || []).slice().sort((a, b) => parseTime(a.from) - parseTime(b.from));
  const segById = new Map(segs.map((s, i) => [s.id, { ...s, color: SEG_COLORS[i % SEG_COLORS.length] }]));

  // 素材引用关系
  const usedBy = new Map();
  for (const sh of shots) {
    for (const r of Array.isArray(sh.assets) ? sh.assets : []) {
      const id = typeof r === 'string' ? r : r?.id;
      if (!id) continue;
      if (!usedBy.has(id)) usedBy.set(id, []);
      usedBy.get(id).push(sh.id);
    }
  }

  const assets = index.assets.map((a) => {
    const fileOk = Boolean(a.file && exists(path.join(root, '04_素材', a.file)));
    return {
      ...a,
      fileOk,
      thumb: fileOk ? thumbFor(root, a) : null,
      usedBy: usedBy.get(a.id) || [],
    };
  });

  const result = validate(root);
  const risks = [
    ...result.errors.map((e) => ({ level: 'error', code: e.code, msg: e.msg, where: e.where })),
    ...result.warnings.map((w) => ({ level: 'warn', code: w.code, msg: w.msg, where: w.where })),
  ];

  const dur = parseTime(script?.project?.duration);
  const audio = assets.find((a) => a.id === script?.project?.audio);

  return {
    root,
    revision: revision(root),
    documents: documents(root),
    project: script?.project || {},
    version: script?.version || '',
    changes: Array.isArray(script?.changes) ? script.changes : [],
    segments: segs.map((s) => ({ ...s, color: segById.get(s.id)?.color ?? '#888' })),
    shots: shots.map((sh) => {
      const seg = segById.get(sh.seg);
      const from = parseTime(sh.from), to = parseTime(sh.to);
      return {
        ...sh,
        segName: seg?.name ?? '',
        color: seg?.color ?? '#888',
        fromSec: from, toSec: to,
        dur: Number.isFinite(from) && Number.isFinite(to) ? to - from : null,
      };
    }),
    assets,
    risks,
    stats: {
      duration: Number.isFinite(dur) ? dur : 0,
      segments: segs.length,
      shots: shots.length,
      synced: shots.filter((s) => s.sync === '句级对点' || s.sync === '词级对点').length,
      todo: assets.filter((a) => a.status === '待补' || a.status === '待确认授权').length,
      errors: result.errors.length,
      warnings: result.warnings.length,
      audio: audio ? { id: audio.id, file: audio.file, duration: audio.duration, fileOk: audio.fileOk } : null,
    },
    meta: {
      assetStatuses: ASSET_STATUS,
      generatedAt: new Date().toISOString(),
    },
  };
}

/* ---------------- 写模型 ---------------- */

const SHOT_EDITABLE = new Set(['seg', 'from', 'to', 'sync', 'vo', 'scene', 'onscreen', 'assets', 'action', 'transition', 'sound', 'note']);
const ASSET_EDITABLE = new Set(['file', 'kind', 'size', 'duration', 'seg', 'status', 'source', 'note']);
const SEG_EDITABLE = new Set(['name', 'dir', 'from', 'to']);
const PROJ_EDITABLE = new Set(['title', 'version', 'width', 'height', 'fps', 'duration', 'audio', 'bgm']);

function pick(src, allowed) {
  const out = {};
  for (const k of allowed) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

function diffLine(root, before, after) {
  const changedShots = new Set();
  const beforeShots = new Map(before.shots.map((s) => [s.id, s]));
  for (const s of after.shots) {
    const b = beforeShots.get(s.id);
    if (!b) { changedShots.add(s.id); continue; }
    for (const k of SHOT_EDITABLE) {
      if (JSON.stringify(s[k]) !== JSON.stringify(b[k])) { changedShots.add(s.id); break; }
    }
  }
  const changedAssets = new Set();
  const beforeAssets = new Map(before.assets.map((a) => [a.id, a]));
  for (const a of after.assets) {
    const b = beforeAssets.get(a.id);
    if (!b) { changedAssets.add(a.id); continue; }
    for (const k of ASSET_EDITABLE) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { changedAssets.add(a.id); break; }
    }
  }
  const changedSegs = new Set();
  const beforeSegs = new Map(before.segments.map((s) => [s.id, s]));
  for (const s of after.segments) {
    const b = beforeSegs.get(s.id);
    if (!b) { changedSegs.add(s.id); continue; }
    for (const k of SEG_EDITABLE) if (JSON.stringify(s[k]) !== JSON.stringify(b[k])) { changedSegs.add(s.id); break; }
  }
  const projChanged = Object.keys(pick(after.project, PROJ_EDITABLE))
    .some((k) => JSON.stringify(after.project[k]) !== JSON.stringify(before.project[k]));

  const parts = [];
  if (changedShots.size) parts.push(`镜头 ${[...changedShots].sort().join(' ')}`);
  if (changedAssets.size) parts.push(`素材 ${[...changedAssets].sort().join(' ')}`);
  if (changedSegs.size) parts.push(`段落 ${[...changedSegs].sort().join(' ')}`);
  if (projChanged) parts.push('项目');
  return parts.length ? `工作台：改了 ${parts.join('；')}` : '';
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/** 段名/段 ID 变了：三处同名目录一起改，索引里的 file 由调用方 reconcile 对齐。 */
function renameSegmentDirs(root, before, after) {
  const oldSeg = new Map(before.map((s) => [s.id, s]));
  const renames = [];
  for (const s of after) {
    const b = oldSeg.get(s.id);
    if (!b) continue;
    const oldDir = path.basename(b.dir || `${s.id}`);
    const newDir = path.basename(s.dir || `${s.id}`);
    if (oldDir !== newDir) renames.push([oldDir, newDir]);
  }
  for (const [oldDir, newDir] of renames) for (const base of ['03_视觉设计/分段', '04_素材', '05_制作工程']) {
    if (fs.existsSync(path.join(root, base, oldDir)) && fs.existsSync(path.join(root, base, newDir))) throw new Error(`目标段目录已存在：${base}/${newDir}`);
  }
  for (const [oldDir, newDir] of renames) {
    for (const base of ['03_视觉设计/分段', '04_素材', '05_制作工程']) {
      const from = path.join(root, base, oldDir);
      const to = path.join(root, base, newDir);
      // 注意：本文件的 exists() 只认文件，判目录要用 existsSync。
      if (!fs.existsSync(from) || from === to) continue;
      if (fs.existsSync(to)) {           // 目标已存在：不合并、不覆盖，留给校验器报
        console.warn(`! 段目录已存在，跳过改名：${base}/${newDir}`);
        continue;
      }
      fs.renameSync(from, to);
    }
  }
  return renames.length;
}

function nextAssetId(assets) {
  let n = 0;
  for (const a of assets) {
    const m = /^M(\d+)$/.exec(a.id || '');
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `M${String(n + 1).padStart(2, '0')}`;
}

export function saveState(root, body) {
  checkRevision(root, body.revision);
  const docEdits = Array.isArray(body.documents) ? body.documents : [];
  for (const d of docEdits) {
    if (!DOCS.includes(d.file) || typeof d.text !== 'string') throw new Error('不允许编辑该文稿');
    inside(root, d.file);
  }
  const script = readScript(root);
  if (!script) throw new Error('03_视觉设计/脚本.json 不存在，先跑 init.mjs');
  const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
  // 快照必须先深拷贝：下面 Object.assign 会就地改对象，引用共享会让 diff 永远为空。
  const before = {
    shots: clone(script.shots), assets: clone(readIndex(root).assets),
    segments: clone(script.segments), project: clone(script.project),
  };

  for (const segment of body.segments || []) {
    if (!/^D\d+$/.test(segment.id || '')) throw new Error('段落编号无效');
    const dir = segment.dir || `${segment.id}_${segment.name || segment.id}`;
    if (dir !== path.basename(dir) || /[\\/]/.test(dir) || dir === '..') throw new Error('段目录名无效');
    for (const base of ['03_视觉设计/分段', '04_素材', '05_制作工程']) inside(root, `${base}/${dir}`);
  }
  for (const asset of body.assets || []) {
    if (asset.file) inside(root, `04_素材/${asset.file}`);
    if (asset.seg !== '公共' && !(body.segments || script.segments).some(s => s.id === asset.seg)) throw new Error('素材归段不存在');
  }

  // 项目
  if (body.project) Object.assign(script.project, pick(body.project, PROJ_EDITABLE));

  // 段落
  if (Array.isArray(body.segments)) {
    const byId = new Map(script.segments.map((s) => [s.id, s]));
    for (const s of body.segments) {
      if (!s.id) continue;
      const cur = byId.get(s.id);
      if (cur) {
        const nameChanged = typeof s.name === 'string' && s.name !== cur.name;
        Object.assign(cur, pick(s, SEG_EDITABLE));
        // 只改名、没给新目录时，目录名跟着段名走（Dxx_中文名 是全片约定）
        if (nameChanged && !s.dir) cur.dir = `${cur.id}_${cur.name}`;
      } else {
        script.segments.push({ id: s.id, name: s.name || s.id, dir: s.dir || `${s.id}_${s.name || s.id}`, from: s.from, to: s.to });
      }
    }
    // 删除客户端没有的段（仅当没镜头引用；validate 会报错兜底）
    const keep = new Set(body.segments.map((s) => s.id));
    script.segments = script.segments.filter((s) => keep.has(s.id));
  }

  // 段目录跟着段名走：三处同名目录一起改
  const renamedDirs = renameSegmentDirs(root, before.segments, script.segments);

  // 镜头：按 id 合并；客户端新增的（id 为空）自动编号
  if (Array.isArray(body.shots)) {
    const byId = new Map(script.shots.map((s) => [s.id, s]));
    let maxShot = 0;
    for (const id of byId.keys()) {
      const m = /^S(\d+)$/.exec(id || '');
      if (m) maxShot = Math.max(maxShot, Number(m[1]));
    }
    const seen = new Set();
    const next = [];
    for (const s of body.shots) {
      let id = s.id;
      if (!id || !byId.has(id)) {
        id = `S${String(++maxShot).padStart(2, '0')}`;
        const created = { id, seg: s.seg, from: s.from, to: s.to, sync: '未对点', vo: '', scene: '', onscreen: [], assets: [], action: '', transition: '', sound: [], note: '' };
        Object.assign(created, pick(s, SHOT_EDITABLE));
        next.push(created);
        seen.add(id);
        continue;
      }
      seen.add(id);
      const cur = byId.get(id);
      Object.assign(cur, pick(s, SHOT_EDITABLE));
      next.push(cur);
    }
    // 客户端删掉的镜头：从文件里移除（validate 会报时间轴不连续）
    script.shots = next.sort((a, b) => parseTime(a.from) - parseTime(b.from));
  }

  // 素材
  if (Array.isArray(body.assets)) {
    const idx = readIndex(root);
    const byId = new Map(idx.assets.map((a) => [a.id, a]));
    const next = [];
    const seen = new Set();
    for (const a of body.assets) {
      if (a._new || !a.id || !byId.has(a.id)) {
        const id = a.id && /^M\d+$/.test(a.id) && !byId.has(a.id) ? a.id : nextAssetId([...idx.assets, ...next]);
        const created = { id, file: '', kind: a.kind || 'image', size: '未测', duration: null, seg: a.seg || '公共', status: a.status || '待补', source: '', sha256: '', note: '' };
        Object.assign(created, pick(a, ASSET_EDITABLE));
        next.push(created);
        seen.add(id);
        continue;
      }
      seen.add(a.id);
      const cur = byId.get(a.id);
      Object.assign(cur, pick(a, ASSET_EDITABLE));
      // 状态改回「已有」但文件不在 → 保持原状态不动，交给校验器报错
      next.push(cur);
    }
    for (const a of idx.assets) if (!seen.has(a.id)) next.push(a);   // 客户端没带上来的不删
    writeIndex(root, { assets: next });
  }

  // 段变化后把文件挪到对应目录，并清理「已有」但文件缺失的状态漂移。
  // 传入刚改过的段落表：脚本.json 还没落盘，不能靠 readSegments 读旧值。
  reconcileIndex(root, { segments: script.segments });

  // 变更记录
  {
    const line = diffLine(root, before, { shots: script.shots, assets: readIndex(root).assets, segments: script.segments, project: script.project });
    if (line) {
      script.changes = Array.isArray(script.changes) ? script.changes : [];
      script.changes.push(line);
      if (script.changes.length > 60) script.changes = script.changes.slice(-60);
    }
  }

  for (const d of docEdits) atomicWrite(inside(root, d.file), d.text);
  atomicWrite(path.join(root, '03_视觉设计', '脚本.json'), JSON.stringify(script, null, 2) + '\n');
  writeOverview(root);
  return buildState(root);
}

/* ---------------- HTTP ---------------- */

function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function json(res, code, obj) {
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj));
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error(`JSON 解析失败：${e.message}`)); }
    });
    req.on('error', reject);
  });
}

function hostOk(req) {
  const host = String(req.headers.host || '');
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
}

export function startServer(root, { port = 7787 } = {}) {
  const server = http.createServer(async (req, res) => {
    if (!hostOk(req)) return json(res, 403, { error: '只接受本机访问' });
    const url = new URL(req.url, `http://${req.headers.host}`);

    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(PAGE));
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        return json(res, 200, buildState(root));
      }
      if (req.method === 'GET' && url.pathname === '/api/file') {
        // 预览素材原文件：只允许 04_素材/ 下的路径
        const rel = url.searchParams.get('p') || '';
        const abs = path.resolve(root, '04_素材', rel);
        const base = path.resolve(root, '04_素材');
        if (!abs.startsWith(base + path.sep) || !exists(abs) || !fs.realpathSync(abs).startsWith(fs.realpathSync(base) + path.sep)) return send(res, 404, 'text/plain', 'not found');
        const type = abs.toLowerCase().endsWith('.mp4') ? 'video/mp4'
          : abs.toLowerCase().endsWith('.webm') ? 'video/webm'
            : abs.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'application/octet-stream';
        return send(res, 200, type, fs.readFileSync(abs));
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });

      // POST 要求自定义头，浏览器跨站请求会卡在预检上。
      if (req.headers['x-studio'] !== '1') return json(res, 403, { error: '缺少 X-Studio 头' });

      if (url.pathname === '/api/upload') {
        checkRevision(root, req.headers['x-revision']);
        const name = path.basename(url.searchParams.get('name') || '');
        if (!name || name.startsWith('.') || name.includes('\\')) throw new Error('文件名无效');
        const kind = kindOf(name);
        const text = /\.(srt|txt|md)$/i.test(name);
        if (!kind && !text) throw new Error('请选择音频、视频、图片、SRT 或文稿');
        const folder = kind === 'image' ? 'images' : kind === 'video' ? 'video' : 'audio';
        const target = inside(root, `work/input/${folder}/${name}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = inside(root, `work/input/${folder}/.upload-${randomUUID()}`);
        const fd = fs.openSync(tmp, 'wx');
        let size = 0;
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 256 * 1024 * 1024) throw new Error('单文件上限 256MB，大文件请放入 input 后扫描');
            fs.writeSync(fd, chunk);
          }
          checkRevision(root, req.headers['x-revision']);
          fs.linkSync(tmp, target); // exclusive: never overwrite an original
        } finally { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); }
        const p = planRegistration(root, {});
        applyRegistration(root, { plan: p.plan, index: p.index });
        return json(res, 200, { ok: true, state: (writeOverview(root), buildState(root)) });
      }
      if (url.pathname === '/api/save') {
        const body = await readBody(req);
        const state = saveState(root, body);
        return json(res, 200, { ok: true, state });
      }
      if (url.pathname === '/api/adopt') {
        checkRevision(root, req.headers['x-revision']);
        const { adopted } = adoptExternal(root);
        const rec = reconcileIndex(root);
        return json(res, 200, { ok: true, adopted, promoted: rec.promoted, state: (writeOverview(root), buildState(root)) });
      }
      if (url.pathname === '/api/scan') {
        checkRevision(root, req.headers['x-revision']);
        const p = planRegistration(root, {});
        const r = applyRegistration(root, { plan: p.plan, index: p.index });
        adoptExternal(root);
        reconcileIndex(root);
        return json(res, 200, { ok: true, added: r.added, moved: r.moved, state: (writeOverview(root), buildState(root)) });
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('用法：node scripts/studio.mjs --project <项目根> [--port 7787] [--open]');
    process.exit(2);
  }
  const root = path.resolve(args.project);
  if (!exists(path.join(root, '03_视觉设计', '脚本.json'))) {
    console.error('找不到 03_视觉设计/脚本.json；先跑 init.mjs 和 draft.mjs。');
    process.exit(2);
  }
  const port = Number(args.port) || 7787;
  const server = await startServer(root, { port });
  const url = `http://127.0.0.1:${port}/`;
  console.log(csi(32, `✓ 工作台已启动  ${url}`));
  console.log(`  项目：${root}`);
  console.log(`  保存会直接改写 03_视觉设计/脚本.json 与 04_素材/索引.json；Ctrl+C 结束。`);
  if (args.open) {
    try { execFileSync('/usr/bin/open', [url]); } catch {}
  }
  const stop = () => { server.close(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (isMain(import.meta.url)) main();
