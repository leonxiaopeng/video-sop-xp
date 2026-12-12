#!/usr/bin/env node
import { writeOverview } from './overview.mjs';
// Create the project skeleton: directories plus empty templates.
// Never overwrites existing files.
// Usage: node scripts/init.mjs --project <root> [--title "Title"] [--vertical|--horizontal]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists, parseArgs, csi, isMain } from './lib.mjs';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE_DIR = path.join(SKILL_DIR, 'assets', 'templates');

const DIRS = [
  'work/input/audio', 'work/input/images', 'work/input/video',
  '02_配音',
  '03_视觉设计/分段', '03_视觉设计/参考工程',
  '04_素材/公共/图片', '04_素材/公共/视频', '04_素材/公共/音频',
  '05_制作工程/公共', '05_制作工程/总装',
  '09_历史归档',
];

const INDEX_TEMPLATE = {
  assets: [],
  notes: [
    'id is globally unique, starts at M01, never reused; deleted ids stay empty',
    'file is relative to 04_素材/; seg is the owning segment, shared assets use「公共」',
    'status: 已有 | 待补 | 我来做 | 待确认授权 | 不用',
    'the physical location must match seg: D02 assets live under 04_素材/D02_xxx/',
  ],
};

const SCRIPT_TEMPLATE = {
  version: 'v01',
  project: { title: '', width: 1080, height: 1920, fps: 30, duration: '00:00.0', audio: null, bgm: { present: false, note: '' } },
  segments: [],
  shots: [],
  changes: ['initialized; run draft.mjs to build the shot skeleton from the SRT'],
};

function readTemplate(name) {
  const p = path.join(TEMPLATE_DIR, name);
  return exists(p) ? fs.readFileSync(p, 'utf8') : '';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) {
    console.error('Usage: node scripts/init.mjs --project <root> [--title "Title"] [--vertical|--horizontal]');
    process.exit(2);
  }
  const root = path.resolve(args.project);
  let created = 0, skipped = 0;

  for (const d of DIRS) {
    const p = path.join(root, d);
    if (fs.existsSync(p)) skipped++;
    else { fs.mkdirSync(p, { recursive: true }); created++; }
  }

  const writeIfAbsent = (rel, content) => {
    const p = path.join(root, rel);
    if (exists(p)) { skipped++; return; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
    created++;
  };

  writeIfAbsent('项目入口.md', readTemplate('project-entry.template.md'));
  writeIfAbsent('03_视觉设计/用户建议.md', '# 用户建议\n\n保存全片补充；逐镜建议可写在镜头备注中。\n');
  writeIfAbsent('04_素材/索引.json', JSON.stringify({ ...INDEX_TEMPLATE, assets: [] }, null, 2) + '\n');

  const script = JSON.parse(JSON.stringify(SCRIPT_TEMPLATE));
  script.project.title = typeof args.title === 'string' ? args.title : path.basename(root);
  if (args.horizontal) { script.project.width = 1920; script.project.height = 1080; }
  if (args.vertical) { script.project.width = 1080; script.project.height = 1920; }
  writeIfAbsent('03_视觉设计/脚本.json', JSON.stringify(script, null, 2) + '\n');
  writeIfAbsent('03_视觉设计/大纲.md', readTemplate('outline.template.md'));
  writeIfAbsent('03_视觉设计/导演说明.md', readTemplate('director.template.md'));
  writeIfAbsent('02_配音/逐字稿.md', readTemplate('transcript.template.md'));

  if (!exists(path.join(root, '03_视觉设计/分镜与素材总览.md'))) writeOverview(root);
  console.log(csi(32, `✓ skeleton ready (created ${created}, kept ${skipped})`));
  console.log('下一步：登记素材、核对字幕，填写导演说明与首版脚本，再运行 studio.mjs 打开审改页面。');
  console.log('后续对话从 项目入口.md 接续；初始化不会覆盖已有文件。');
}

if (isMain(import.meta.url)) main();
