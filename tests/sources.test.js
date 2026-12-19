// Isolated client regression tests. No real source, credentials, IndexedDB or network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const script = fs.readFileSync(require.resolve('../online-source.js'),'utf8');
const catalog = {sources: [{id:'fast',freeOnly:true},{id:'slow',freeOnly:true}]};
const json = (object, status = 200) => Response.json(object, {status});
const searchRow = id => json({outcomes:[{id,status:'ok',results:[{sourceId:id,title:'春江'}]}]});

async function client(handler) {
  const secret = randomBytes(24).toString('hex');
  const events = [];
  const env = {
    AbortSignal, AbortController, URLSearchParams, TextDecoder,
    localStorage: {getItem:() => secret, setItem() {}},
    navigator:{onLine:true}, window:{addEventListener(){}},
    setTimeout:fn=>queueMicrotask(fn),
    async fetch(address, options) {
      const route = new URL(address);
      const entry = {path:route.pathname.split('/').pop(),source:route.searchParams.get('sources')};
      events.push(entry);
      assert.equal(route.protocol,'https:');
      assert.equal(options.redirect,'error');
      assert.equal(options.cache,'no-store');
      assert.equal(options.credentials,'omit');
      assert.equal(options.referrerPolicy,'no-referrer');
      assert.ok(!address.includes(secret));
      assert.ok(options.headers.Authorization === 'Bearer ' + secret);
      return handler(entry, options.signal);
    }
  };
  vm.runInNewContext(script, env);
  await env.QrxSources.ready;
  return {api:env.QrxSources,events};
}

test('Fast results are visible before slow ones and only successful rows are cached',async()=>{
  let release;
  const slow = new Promise(resolve=>{release=resolve;});
  const {api,events} = await client(({path,source})=>path==='sources'?json(catalog):
    source==='fast'?searchRow(source):slow.then(()=>json({},429)));
  const a = new AbortController();
  let report;
  const early = new Promise(resolve=>{report=resolve;});
  const complete = api.search('春江',a.signal,report);
  const partial = await early;
  assert.equal(partial.results[0].sourceId,'fast');
  assert.equal(partial.outcomes.length,1);
  release();
  const result = await complete;
  assert.equal(result.outcomes.length,2);
  assert.equal(result.results.length,1);
  await api.search('春江',a.signal);
  assert.equal(events.filter(e=>e.source==='fast').length,1);
  assert.equal(events.filter(e=>e.source==='slow').length,2);
});

test('Transient failures retry once, cancellation never takes effect as a successful search',async()=>{
  let calls=0;
  const {api} = await client(({path,source})=>{
    if (path==='sources') return ++calls === 1 ? json({},503) : json(catalog);
    return searchRow(source);
  });
  await api.list();
  assert.equal(calls,2);
  const a = new AbortController();
  a.abort();
  await assert.rejects(api.search('春江',a.signal),{name:'AbortError'});
  assert.equal((await api.search('春江',new AbortController().signal)).results.length,2);
});

test('Wrong chapter IDs, blank chapters and invalid credentials are rejected',async()=>{
  let status = 0;
  const {api} = await client(()=>[json({sourceChapterId:'33',text:'另一章'}),
    json({sourceChapterId:'34',text:'   '}),json({},401)][status++]);
  const book = {remoteSource:'test',remoteBookId:'7'};
  for(let i=0;i<2;i++) await assert.rejects(api.chapter(book,{sourceChapterId:'34'}),/阅读位置已保留/);
  await assert.rejects(api.list(),e=>e.auth===true);
  assert.ok(api.available);
});
