'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const files = fs.readdirSync(root,{recursive:true}).map(p=>path.join(root,p)).filter(p=>fs.statSync(p).isFile());
const results = JSON.parse(fs.readFileSync(path.join(__dirname,'results.json'),'utf8'));
const pictures = files.filter(p=>p.startsWith(path.join(root,'screenshots')+path.sep) && p.endsWith('.png'));
assert.equal(pictures.length,Object.keys(results.captures).length);
let links = 0;
for (const file of files) {
  if (!file.endsWith('.md')) continue;
  const text = fs.readFileSync(file,'utf8');
  for (const [,url] of text.matchAll(/\]\(([^ )]+)\)/g)) {
    if (/^(https?:|#)/.test(url)) continue;
    const relative = url.split('#')[0];
    assert.ok(fs.existsSync(path.resolve(path.dirname(file),decodeURIComponent(relative))),file+' → '+url);
    links++;
  }
}
const index = fs.readFileSync(path.join(root,'screenshots','README.md'),'utf8');
for (const png of pictures) {
  const name = path.basename(png,'.png');
  const data = fs.readFileSync(png);
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const expected = results.captures[name];
  assert.ok(expected,name);
  assert.equal(data.readUInt32BE(16),expected.width);
  assert.equal(data.readUInt32BE(20),expected.height);
  assert.ok(index.includes(']('+name+'.png)'),name+' missing in screenshot index');
}
assert.deepEqual(results.remoteRequests,[]);
assert.deepEqual(results.browserErrors,[]);
console.log('PASS '+pictures.length+' PNG; '+links+' local Markdown links; '+files.length+' package files');
