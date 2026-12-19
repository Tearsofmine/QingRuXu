const test = require('node:test');
const assert = require('node:assert/strict');
const { segments, localVoices, createPlayer } = require('../narration.js');

test('local voices only, prefer Chinese', () => {
  const voices = [
    {lang:'zh-CN', localService:false},
    {lang:'en-US', localService:true},
    {lang:'en-GB'},
    {lang:'zh-TW', localService:true},
    {lang:'zh-Hans-CN', localService:true}
  ];
  assert.deepEqual(localVoices({getVoices:()=>voices}),[voices[4], voices[3], voices[1]]);
  assert.deepEqual(localVoices(null),[]);
});
test('dialogue, quoted page continuation and UTF-16 highlight anchors', () => {
  const text = '🍃她说：“夜深了。要回家吗？”\n他笑了。';
  const parts = segments(text);
  assert.deepEqual(parts.map(i => i.dialogue), [false,true,true,false]);
  for (const p of parts) assert.equal(text.slice(p.start, p.start+p.text.length),p.text);
  assert.deepEqual(segments('你回去吧」他笑。','她说「').map(i=>i.dialogue),[true,false]);
  assert.deepEqual(segments('…\n。！？'),[]);
  assert.deepEqual(segments('甲'.repeat(200)).map(i=>i.text.length),[64,64,64,8]);
});
function harness() {
  const events = [], requests = [];
  const h = {page:0, aligned:true, local:true, events, requests};
  const pages = ['月落。“回来！”','好。'];
  h.player = createPlayer({
    synth:{
      speak: req => requests.push(req),
      cancel: () => requests.at(-1).onerror()
    },
    utterance: text => ({text}),
    voiceFor: dialogue => ({localService:h.local,lang:'zh-CN',dialogue}),
    readPage: () => segments(pages[h.page]),
    advance: () => h.page === 1 ? '未缓存' : (++h.page, ''),
    aligned: () => h.aligned, changed: () => {},
    finish: message => events.push(message)
  });
  return h;
}
test('pause cancels once, resume replays sentence, stale events cannot advance', () => {
  const {player,requests,events} = harness();
  player.play(); player.play();
  assert.equal(requests.length,1);
  player.pause();
  assert.equal(player.playing,false);
  player.play();
  requests[0].onend();
  assert.equal(requests[1].text, requests[0].text);
  assert.equal(requests.length,2);
  player.stop();
  requests[1].onend();
  assert.equal(events.length,1);
  assert.equal(player.part,undefined);
});
test('natural page turn, quote voice, stop on missing chapter', () => {
  const h = harness();
  h.player.play();
  h.requests[0].onend();
  assert.equal(h.requests[1].voice.dialogue,true);
  h.requests[1].onend();
  assert.equal(h.page,1);
  assert.equal(h.requests[2].text,'好。');
  h.requests[2].onend();
  assert.deepEqual(h.events,['未缓存']);
  assert.equal(h.player.playing,false);
});
test('manual page change, missing local voice and error stop without advancing', () => {
  for (const scenario of ['manual','voice','error']) {
    const h = harness();
    h.player.play();
    if (scenario === 'manual') h.aligned = false;
    if (scenario === 'voice') h.local = false;
    if (scenario === 'error') h.requests[0].onerror();
    h.requests[0].onend();
    assert.equal(h.player.playing,false);
    assert.equal(h.page,0);
    assert.equal(h.requests.length,1);
    assert.equal(h.events.length,1);
  }
});

// Integration fixture for classic browser scripts. Never uses a network or real voice.
function readerFixture(voices) {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const requests = [], notes = [], ui = {}, events = {};
  const node = () => ({
    classList:{remove(){},toggle(){}},
    setAttribute(){},add(){}, append(){}, replaceChildren(){}, remove(){}, showModal(){},close(){},
    querySelector(key) {return ui[key] ??= node();}
  });
  const context = {
    setInterval, clearInterval, setTimeout, clearTimeout,
    SpeechSynthesisUtterance:class {constructor(text) {this.text=text;}},
    Option:class {}, Qrx38:{previewing:()=>false},
    showToast:msg => notes.push(msg), currentBook:()=>book, remoteReadRequest:{},
    setReaderAnchorFromPage(){}, updateProgress(){}, paginate:text=>text.split('|'),
    pageStartOffset:(text,pages,page)=>text.indexOf(pages[page]),
    reader:{chapter:0,page:0,menuOpen:true}, view:'reader', settings:{},
    document:{...node(),body:node(),createElement:tag=>ui[tag]=node(),addEventListener:(e,f)=>events[e]=f},
    window:{speechSynthesis:{speak:req=>requests.push(req),cancel(){},getVoices:()=>voices},addEventListener(){}}
  };
  const book = { chapters:[{text:'今天。|真好。'},{text:'“走吧。”'},{text:''}] };
  context.window.SpeechSynthesisUtterance=context.SpeechSynthesisUtterance;
  context.render = () => {
    const {chapter,page}=context.reader;
    context.document.querySelector('#reader-page .reader-text').textContent=book.chapters[chapter].text.split('|')[page];
    context.window.QrxNarration.sync();
  };
  context.QrxUpgrades={renderPage:context.render};
  vm.runInNewContext(fs.readFileSync(require.resolve('../narration.js'),'utf8'),context);
  return {context,requests,notes,events,ui,api:context.window.QrxNarration};
}
test('reader integration: unavailable device voices, including online-only, disable play', () => {
  const {api,ui}=readerFixture([{name:'online',lang:'zh-CN',localService:false}]);
  try {
    api.open();
    assert.equal(ui['[data-play]'].disabled,true);
    assert.match(ui['[data-note]'].textContent,/未检测/);
  } finally {api.stop();}
});
test('reader integration: switching voices, background pause and offline page boundary', () => {
  const voices=['A','B'].map(name=>({name,voiceURI:name,localService:true,lang:'zh-CN'}));
  const {api,ui,context,requests,events,notes}=readerFixture(voices);
  try {
    api.open();
    ui.dialog.onchange({target:{name:'actor',value:JSON.stringify(['B','B','zh-CN'])}});
    ui['[data-play]'].onclick();
    assert.equal(requests[0].voice.name,'A');
    context.document.hidden=true;
    events.visibilitychange();
    requests[0].onend();
    assert.equal(context.reader.page,0);
    context.document.hidden=false;
    ui['[data-toggle]'].onclick();
    requests[1].onend();
    assert.equal(context.reader.page,1);
    assert.equal(requests[2].text,'真好。');
    requests[2].onend();
    assert.equal(context.reader.chapter,1);
    assert.equal(context.reader.page,0);
    assert.equal(requests[3].voice.name,'B');
    requests[3].onend();
    assert.match(notes[0],/缓存/);
    assert.equal(context.reader.chapter,1);
  } finally {api.stop();}
});
test('reading a recalled excerpt stops at the end of its visible page', () => {
  const {api,ui,context,requests,notes}=readerFixture([{name:'A',lang:'zh-CN',localService:true}]);
  try {
    context.Qrx38.previewing=()=>true;
    api.open();
    assert.match(ui['[data-note]'].textContent,/当前页/);
    ui['[data-play]'].onclick();
    requests[0].onend();
    assert.equal(requests.length,1);
    assert.equal(context.reader.page,0);
    assert.equal(context.reader.chapter,0);
    assert.match(notes[0],/回顾页/);
  } finally {api.stop();}
});
