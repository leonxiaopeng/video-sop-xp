import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildState, saveState } from './studio.mjs';

test('60s timeline maps real shot references to segments, source trims and missing files', () => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'director-overview-'));
 try {
  execFileSync(process.execPath,[new URL('./init.mjs',import.meta.url).pathname,'--project',root]);
  const mediaDir=path.join(root,'04_素材/公共/图片');
  fs.writeFileSync(path.join(mediaDir,'开场.png'),'fixture');
  fs.writeFileSync(path.join(root,'04_素材/索引.json'),JSON.stringify({assets:[
   {id:'M01',file:'公共/图片/开场.png',kind:'image',seg:'公共',status:'已有'},
   {id:'M02',file:'公共/视频/操作.mp4',kind:'video',seg:'公共',status:'待补'},
   {id:'M03',file:'',kind:'audio',seg:'公共',status:'待补'}
  ]}));
  const state=buildState(root);
  const next=saveState(root,{revision:state.revision,project:{duration:'01:00.0',audio:'M03'},segments:[
   {id:'D01',name:'开场',from:'00:00.0',to:'00:10.0'},
   {id:'D02',name:'主体',from:'00:10.0',to:'01:00.0'}
  ],shots:[
   {seg:'D01',from:'00:00.0',to:'00:10.0',scene:'开场截图',assets:[{id:'M01'}]},
   {seg:'D02',from:'00:10.0',to:'01:00.0',scene:'操作演示',assets:[{id:'M02',in:'00:03.0',out:'00:08.0'}]}
  ]});
  const file=path.join(root,'03_视觉设计/分镜与素材总览.md');
  const text=fs.readFileSync(file,'utf8');
  const opening=text.split('\n').find(l=>l.startsWith('| 00:00.0–00:10.0'));
  assert.match(opening,/开场/); assert.match(opening,/M01/); assert.doesNotMatch(opening,/M02/);
  assert.match(text,/源片 00:03.0–00:08.0/); assert.match(text,/文件缺失/);
  assert.match(text,/全片旁白：M03/);
  const doc=next.documents.find(d=>d.file.endsWith('分镜与素材总览.md'));
  assert.equal(doc.editable,false);assert.equal(doc.text,text);
  saveState(root,{revision:next.revision,shots:[]});
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/\[M01/);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
