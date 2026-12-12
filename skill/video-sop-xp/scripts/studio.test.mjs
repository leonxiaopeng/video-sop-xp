import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildState, saveState, startServer } from './studio.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-studio-'));
  execFileSync(process.execPath, [new URL('./init.mjs', import.meta.url).pathname, '--project', root]);
  return root;
}
test('suggestions persist, stale pages cannot overwrite AI edits, input stays readonly', () => {
  const root = fixture();
  try {
    const state = buildState(root);
    assert.ok(state.documents.find(d => d.file === '03_视觉设计/导演说明.md')?.text.includes('观众'));
    const handoff = '03_视觉设计/制作交接.md';
    const updated = saveState(root, { revision: state.revision, documents:[{file:handoff,text:'只交接导演意图；S01 待确认'}] });
    assert.equal(updated.documents.find(d=>d.file===handoff).text, '只交接导演意图；S01 待确认');
    state.revision = updated.revision;

    const file = '03_视觉设计/用户建议.md';
    const saved = saveState(root, { revision: state.revision, documents:[{file,text:'S01：增加产品截图'}] });
    assert.equal(fs.readFileSync(path.join(root,file),'utf8'), 'S01：增加产品截图');
    assert.equal(saved.documents.find(d=>d.file===file).text, 'S01：增加产品截图');
    assert.throws(()=>saveState(root,{revision:state.revision,project:{title:'stale'}}), /重新加载/);
    assert.throws(()=>saveState(root,{revision:saved.revision,documents:[{file:'work/input/audio/a.srt',text:'overwrite'}]}), /不允许/);
    fs.writeFileSync(path.join(root,file), 'AI 已处理，保留建议');
    assert.throws(()=>saveState(root,{revision:saved.revision,project:{title:'stale'}}), /重新加载/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
test('HTTP imports SRT and media, rejects overwriting originals, serves built-in page', async () => {
  const root = fixture();
  const server = await startServer(root,{port:0});
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.match(await (await fetch(base)).text(), /文稿与建议/);
    const upload = async (name, content) => fetch(`${base}/api/upload?name=${encodeURIComponent(name)}`, {
      method:'POST',headers:{'X-Studio':'1','X-Revision':buildState(root).revision},body:content
    });
    const r = await upload('旁白.srt','1\n00:00:00,000 --> 00:00:02,000\n你好');
    assert.equal(r.status,200);
    assert.ok((await r.json()).state.documents.some(d=>d.file.endsWith('旁白.srt')));
    assert.equal((await upload('旁白.srt','bad')).status,500);
    assert.match(fs.readFileSync(path.join(root,'work/input/audio/旁白.srt'),'utf8'), /你好/);
    // Minimal valid PNG; registering it exercises the actual media pipeline.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
    assert.equal((await upload('截图.png',png)).status,200);
    const state = buildState(root);
    assert.equal(state.assets.length,1);
    assert.ok(fs.existsSync(path.join(root,'04_素材',state.assets[0].file)));
    assert.ok(fs.existsSync(path.join(root,'work/input/images/截图.png')));
    const forbidden = await fetch(base+'/api/scan',{method:'POST'});
    assert.equal(forbidden.status,403);
  } finally { await new Promise(resolve=>server.close(resolve)); fs.rmSync(root,{recursive:true,force:true}); }
});

test('standard project entry is created and reinitialization preserves user work', () => {
  const root = fixture();
  try {
    assert.ok(fs.existsSync(path.join(root,'项目入口.md')));
    assert.ok(fs.existsSync(path.join(root,'03_视觉设计/参考工程')));
    assert.ok(fs.existsSync(path.join(root,'03_视觉设计/用户建议.md')));
    const file = path.join(root,'项目入口.md');
    fs.writeFileSync(file,'用户自己的工程入口');
    const script = path.join(root,'03_视觉设计/脚本.json');
    const before = fs.readFileSync(script,'utf8');
    execFileSync(process.execPath,[new URL('./init.mjs',import.meta.url).pathname,'--project',root]);
    assert.equal(fs.readFileSync(file,'utf8'),'用户自己的工程入口');
    assert.equal(fs.readFileSync(script,'utf8'),before);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
