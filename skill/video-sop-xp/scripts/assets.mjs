#!/usr/bin/env node
// 扫描投料，登记素材索引；按段把素材链接（或复制）进 04_素材/<段>/。
// 也负责「反哺」：外部工具把成品丢进 04_素材/ 后，再扫一次就登记上；待补素材文件到位就转「已有」。
// 用法：
//   node scripts/assets.mjs --project <根>            # 只扫描，预览（不写盘）
//   node scripts/assets.mjs --project <根> --apply     # 写索引 + 建链接
//   node scripts/assets.mjs --project <根> --apply --move-video D01   # 把未归段素材指定给某段
//   node scripts/assets.mjs --project <根> --apply --assign map.json  # 按 {来源路径:段ID} 批量归段

import fs from 'node:fs';
import path from 'node:path';
import { loadJSON, exists, parseArgs, csi, isMain } from './lib.mjs';
import { KIND_DIR, sha256, probe, listInputFiles, kindOf } from './media.mjs';

const EMPTY_INDEX = { assets: [] };

export function readIndex(root) {
  const p = path.join(root, '04_素材', '索引.json');
  if (!exists(p)) return { ...EMPTY_INDEX };
  const idx = loadJSON(p);
  return { ...idx, assets: Array.isArray(idx.assets) ? idx.assets : [] };
}

export function writeIndex(root, index) {
  const p = path.join(root, '04_素材', '索引.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ ...index, assets: index.assets || [] }, null, 2) + '\n', 'utf8');
}

export function readSegments(root) {
  const p = path.join(root, '03_视觉设计', '脚本.json');
  if (!exists(p)) return [];
  try {
    return (loadJSON(p).segments || []).map((s) => ({ id: s.id, dir: s.dir || `${s.id}_${s.name}` }));
  } catch { return []; }
}

function maxAssetId(assets) {
  let n = 0;
  for (const a of assets) {
    const m = /^M(\d+)$/.exec(a.id || '');
    if (m) n = Math.max(n, Number(m[1]));
  }
  return n;
}

function segDirOf(seg, segNames) {
  return seg === '公共' ? '公共' : (segNames.find((s) => s.id === seg)?.dir || seg);
}

/**
 * 计算登记计划，不写盘。
 * @returns {{plan: object[], gone: object[], files: number}}
 */
export function planRegistration(root, { assign = {}, seg } = {}) {
  const index = readIndex(root);
  const byHash = new Map(index.assets.filter((a) => a.sha256).map((a) => [a.sha256, a]));
  const segNames = readSegments(root);
  const files = listInputFiles(root);
  const assignMap = assign || {};
  let maxId = maxAssetId(index.assets);

  const plan = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    const ext = path.extname(file).toLowerCase();
    const kind = kindOf(file);
    const hash = sha256(file);
    const prev = byHash.get(hash);
    const meta = probe(file, kind);
    const name = path.basename(file, path.extname(file));

    // 决定归段：音频只能公共；映射文件优先；其次 --seg 参数；否则公共
    const mapped = assignMap[rel];
    let want = '公共';
    if (kind !== 'audio') {
      if (mapped && (mapped === '公共' || segNames.some((s) => s.id === mapped))) want = mapped;
      else if (typeof seg === 'string' && (seg === '公共' || segNames.some((s) => s.id === seg))) want = seg;
    }

    if (prev) {
      if (prev.seg && prev.seg !== want && prev.file) {
        const dir = segDirOf(want, segNames);
        const base = path.basename(prev.file).replace(/^M\d+_/, '');
        plan.push({
          action: 'move', id: prev.id, rel, kind, meta, from: prev.file,
          fileRel: `${dir}/${KIND_DIR[kind]}/${prev.id}_${base}`,
          seg: want, reason: `${prev.seg} → ${want}`,
        });
      } else {
        plan.push({ action: 'skip', id: prev.id, rel, kind, meta, reason: '哈希与已有登记一致' });
      }
      continue;
    }

    const id = `M${String(++maxId).padStart(2, '0')}`;
    plan.push({
      action: 'add', id, rel, kind, meta, seg: want, hash,
      fileRel: `${segDirOf(want, segNames)}/${KIND_DIR[kind]}/${id}_${name}${ext}`,
    });
  }

  const inputRels = new Set(files.map((f) => path.relative(root, f)));
  const gone = index.assets.filter((a) => a.source && !inputRels.has(a.source) && !exists(path.join(root, '04_素材', a.file || '')));

  return { plan, gone, files: files.length, segNames, index };
}

/** 把 plan 落盘：建链接/复制、挪段、写索引。 */
export function applyRegistration(root, { plan, index }) {
  const assetDir = path.join(root, '04_素材');
  const assets = [...index.assets];
  let added = 0, moved = 0;

  for (const p of plan) {
    if (p.action === 'move') {
      const src = path.join(assetDir, p.from);
      const dest = path.join(assetDir, p.fileRel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (exists(src)) {
        try { fs.renameSync(src, dest); }
        catch { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
        moved++;
      } else if (!exists(dest)) {
        try { fs.linkSync(path.join(root, p.rel), dest); }
        catch { fs.copyFileSync(path.join(root, p.rel), dest); }
      }
      const a = assets.find((x) => x.id === p.id);
      if (a) { a.file = p.fileRel; a.seg = p.seg; }
      continue;
    }
    if (p.action !== 'add') continue;
    const dest = path.join(assetDir, p.fileRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!exists(dest)) {
      try { fs.linkSync(path.join(root, p.rel), dest); }
      catch { fs.copyFileSync(path.join(root, p.rel), dest); }
    }
    assets.push({
      id: p.id, file: p.fileRel, kind: p.kind, size: p.meta.size,
      duration: p.meta.duration, seg: p.seg, status: '已有',
      source: p.rel, sha256: p.hash,
      note: p.meta.hasAudio ? '带音轨' : '',
    });
    added++;
  }

  writeIndex(root, { assets });
  return { added, moved, total: assets.length };
}

/**
 * 索引自洽：文件位置跟着 seg 走、待补素材到位就转「已有」。
 * 工作台保存归段时用这个，不让「索引说 D02、文件还在公共」这种漂移发生。
 */
export function reconcileIndex(root, { segments } = {}) {
  const index = readIndex(root);
  // 段落可能刚被工作台改过、还没写回脚本.json，允许调用方传入最新段落表。
  const segNames = Array.isArray(segments)
    ? segments.map((s) => ({ id: s.id, dir: s.dir || `${s.id}_${s.name}` }))
    : readSegments(root);
  const assetDir = path.join(root, '04_素材');
  let moved = 0, promoted = 0;

  for (const a of index.assets) {
    // 1) 位置对齐
    if (a.file && a.seg) {
      const top = a.file.split('/')[0];
      const wantTop = segDirOf(a.seg, segNames);
      if (top !== wantTop) {
        const base = path.basename(a.file).replace(/^M\d+_/, '');
        const kindDir = a.kind && KIND_DIR[a.kind] ? KIND_DIR[a.kind] : '图片';
        const next = `${wantTop}/${kindDir}/${a.id}_${base}`;
        const src = path.join(assetDir, a.file);
        const dest = path.join(assetDir, next);
        if (exists(src)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          try { fs.renameSync(src, dest); }
          catch { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
          moved++;
        }
        a.file = next;
      }
    }
    // 2) 缺的素材有了文件就转「已有」。
    //    不包含「待确认授权」：文件到位不等于授权到手，那一条必须人来改。
    if (a.file && ['待补', '我来做'].includes(a.status) && exists(path.join(assetDir, a.file))) {
      a.status = '已有';
      promoted++;
    }
  }

  writeIndex(root, index);
  return { moved, promoted, index };
}

/** 只收 04_素材/ 下、索引里没有的媒体文件（外部模型产出的成品由此反哺）。 */
export function adoptExternal(root) {
  const index = readIndex(root);
  const segNames = readSegments(root);
  const assetDir = path.join(root, '04_素材');
  const known = new Set(index.assets.map((a) => a.file).filter(Boolean));
  const segIds = new Set(segNames.map((s) => s.id));
  let maxId = maxAssetId(index.assets);
  const adopted = [];

  let entries = [];
  try { entries = fs.readdirSync(assetDir, { withFileTypes: true }); } catch { return { adopted, index }; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const seg = e.name === '公共' ? '公共' : (segIds.has(e.name.split('_')[0]) ? e.name.split('_')[0] : '公共');
    for (const kindDir of Object.values(KIND_DIR)) {
      const dir = path.join(assetDir, e.name, kindDir);
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isFile() || f.name.startsWith('.')) continue;
        const rel = `${e.name}/${kindDir}/${f.name}`;
        if (known.has(rel)) continue;
        const kind = kindOf(f.name);
        if (!kind) continue;
        const abs = path.join(dir, f.name);
        const id = `M${String(++maxId).padStart(2, '0')}`;
        const meta = probe(abs, kind);
        const asset = {
          id, file: rel, kind, size: meta.size, duration: meta.duration,
          seg, status: '已有', source: '', sha256: sha256(abs),
          note: '外部产出，自动登记',
        };
        index.assets.push(asset);
        known.add(rel);
        adopted.push(asset);
      }
    }
  }
  if (adopted.length) writeIndex(root, index);
  return { adopted, index };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('用法：node scripts/assets.mjs --project <根> [--apply]');
    process.exit(2);
  }
  const root = path.resolve(args.project);
  const apply = Boolean(args.apply);

  // 归段映射：相对路径先按当前目录找，找不到再按项目根找。
  let assignMap = {};
  if (typeof args.assign === 'string') {
    const candidates = [path.resolve(args.assign), path.resolve(root, args.assign)];
    const found = candidates.find((p) => exists(p));
    if (!found) {
      console.error(`归段映射不存在：${args.assign}（也试过 ${candidates[1]}）`);
      process.exit(1);
    }
    try {
      assignMap = loadJSON(found);
    } catch (e) {
      console.error(`归段映射读取失败（${found}）：${e.message}`);
      process.exit(1);
    }
  }

  const { plan, gone, files: fileCount } = planRegistration(root, {
    assign: assignMap, seg: args['move-video'] || args.seg,
  });

  if (!fileCount) {
    console.log('work/input/ 下没有可登记的媒体文件（只认图片/视频/音频，字幕和文档跳过）。');
    process.exit(0);
  }

  console.log(`work/input/ 共 ${fileCount} 个可登记文件\n`);
  for (const p of plan) {
    if (p.action === 'skip') {
      console.log(`  ${csi(90, '=')} ${p.id}  ${p.rel}  （已登记，跳过）`);
    } else if (p.action === 'move') {
      console.log(`  ${csi(33, '→')} ${p.id}  ${p.rel}  （归段 ${p.reason}）`);
      console.log(`      → 04_素材/${p.fileRel}`);
    } else {
      console.log(`  ${csi(32, '+')} ${p.id}  ${p.rel}`);
      console.log(`      ${p.kind} · ${p.meta.size}${p.meta.duration ? ` · ${p.meta.duration}s` : ''} · 归段 ${p.seg} → 04_素材/${p.fileRel}`);
    }
  }
  if (gone.length) {
    console.log(csi(33, `\n! 索引中有 ${gone.length} 个素材的源文件已不在 work/input/，且目标文件也不存在：`));
    for (const a of gone) console.log(`  ${a.id}  ${a.source}`);
  }

  if (!apply) {
    console.log(csi(90, '\n未写盘。确认无误后加 --apply。'));
    return;
  }

  const { added, moved, total } = applyRegistration(root, { plan, index: readIndex(root) });
  const ext = adoptExternal(root);
  const rec = reconcileIndex(root);
  console.log(csi(32, `\n✓ 已写 04_素材/索引.json（${total} 条），新增 ${added} 个${moved ? `，移段 ${moved} 个` : ''}。`));
  if (ext.adopted.length) console.log(csi(32, `  外部产出登记 ${ext.adopted.length} 个：${ext.adopted.map((a) => a.id).join(' ')}`));
  if (rec.promoted) console.log(csi(32, `  ${rec.promoted} 个待补素材文件已到位，状态转「已有」`));
  console.log('  下一步：跑 scripts/validate.mjs，或 node scripts/studio.mjs 打开工作台。');
}

if (isMain(import.meta.url)) main();
