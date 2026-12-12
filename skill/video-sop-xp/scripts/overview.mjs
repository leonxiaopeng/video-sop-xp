#!/usr/bin/env node
// Derived director view: one timeline, readable segment/shot/asset mapping.
import fs from 'node:fs';
import path from 'node:path';
import { parseTime, parseArgs, isMain, loadJSON } from './lib.mjs';

const FILE = '03_视觉设计/分镜与素材总览.md';
const cell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
const refs = shot => (shot.assets || []).map(r => typeof r === 'string' ? {id:r} : r).filter(Boolean);
const sort = (a,b) => (parseTime(a.from) || 0) - (parseTime(b.from) || 0);

export function renderOverview(root, script, index) {
  const assets = new Map((index.assets || []).map(a => [a.id,a]));
  const shots = [...(script.shots || [])].sort(sort);
  const byId = id => assets.get(id);
  function media(id) {
    const a = byId(id);
    if (!a) return `${cell(id)}（未登记）`;
    const label = `${id} ${a.file ? path.basename(a.file) : '待补文件'}`;
    const actual = a.file ? path.resolve(root,'04_素材',a.file) : null;
    const base = path.resolve(root,'04_素材');
    const safe = actual && actual.startsWith(base + path.sep);
    const link = safe ? `[${cell(label).replace(/[\[\]]/g,'')}](${encodeURI('../04_素材/'+a.file).replace(/[()]/g,c=>c==='('? '%28':'%29')})` : cell(label);
    return `${link}（${cell(a.status || '状态未填')}${!safe || !fs.existsSync(actual) ? '；文件缺失' : ''}）`;
  }
  function list(ids, kind) {
    return [...new Set(ids)].filter(id => !kind || byId(id)?.kind===kind).map(media).join('<br>') || '—';
  }
  function row(sh) {
    const used = refs(sh).map(r => media(r.id) + (r.in || r.out ? `；源片 ${cell(r.in || '未填')}–${cell(r.out || '未填')}` : '') + (r.region ? `；区域：${cell(r.region)}` : '')).join('<br>') || '无引用；纯示意或尚待补充';
    return `| ${cell(sh.from)}–${cell(sh.to)} | ${cell(sh.id)} | ${cell(sh.vo)} | ${cell(sh.scene)} | ${used} | ${cell(sh.action)} | ${cell(sh.transition)} | ${cell(sh.sync || '未对点')} |`;
  }
  const lines = ['# 分镜与素材总览', '',
    '> 自动生成自 脚本.json 与 ../04_素材/索引.json；请修改源文件或工作台，不手改本表。源片区间不等于成片时间，未对点仍是估计。', '',
    `项目：${cell(script.project?.title || '未命名')} ｜ 脚本版本：${cell(script.version || '未填')} ｜ 时长：${cell(script.project?.duration || '未定')}`, '',
    '## 时间段总览', '',
    '| 成片时间 | 段落 | 镜头 | 画面安排 | 图片／截图 | 视频／录屏 | 本段引用的音频 |',
    '| --- | --- | --- | --- | --- | --- | --- |'];
  const segs = [...(script.segments || [])].sort(sort);
  for (const seg of segs) {
    const group = shots.filter(s=>s.seg===seg.id);
    const ids = group.flatMap(s=>refs(s).map(r=>r.id));
    const scenes = group.map(s=>`${cell(s.id)}：${cell(s.scene || '画面待补')}`).join('<br>');
    lines.push(`| ${cell(seg.from)}–${cell(seg.to)} | ${cell(seg.id)} ${cell(seg.name)} | ${group.map(s=>cell(s.id)).join('、') || '待拆镜'} | ${scenes || '待补'} | ${list(ids,'image')} | ${list(ids,'video')} | ${list(ids,'audio')} |`);
  }
  if (!segs.length) lines.push('| 未定 | 尚无段落 | — | 请先生成首版分镜 | — | — | — |');
  lines.push('', `全片旁白：${script.project?.audio ? media(script.project.audio) : '未指定'}。公共素材只在实际引用处列入，不自动算入每段。`, '',
    '## 逐段镜头明细');
  const known = new Set(segs.map(s=>s.id));
  const groups = segs.map(seg=>({title:`${seg.id} ${seg.name}（${seg.from}–${seg.to}）`,shots:shots.filter(s=>s.seg===seg.id)}));
  const orphan = shots.filter(s=>!known.has(s.seg));
  if (orphan.length) groups.push({title:'归段异常（需修正）',shots:orphan});
  for (const group of groups) {
    lines.push('',`### ${cell(group.title)}`,'',
      '| 成片时间 | 镜头 | 旁白 | 看到什么 | 使用素材／源片区间 | 动作意图 | 衔接 | 对点依据 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |', ...group.shots.map(row));
  }
  return lines.join('\n')+'\n';
}

export function writeOverview(root) {
  const script = loadJSON(path.join(root,'03_视觉设计/脚本.json'));
  const indexFile = path.join(root,'04_素材/索引.json');
  const index = fs.existsSync(indexFile) ? loadJSON(indexFile) : {assets:[]};
  const target = path.join(root,FILE);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp,renderOverview(root,script,index),'utf8');
  fs.renameSync(tmp,target);
  return target;
}
if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project) { console.error('用法：node overview.mjs --project <工程根>'); process.exit(2); }
  console.log(writeOverview(path.resolve(args.project)));
}
