const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../journal.js');
const { tracker, summarize, period, dateKey, excerpts } = globalThis.QrxJournal;

function fixture() {
  let now = +new Date('2026-12-31T23:59:30'), saved = null;
  const clock = tracker(() => now, () => saved, data => { saved = data; });
  return { clock, wait: ms => { now += ms; }, rows: () => clock.exportData().rows };
}
test('按当地午夜拆分，重复渲染不重复翻页，离开后停止', () => {
  const { clock, wait, rows } = fixture();
  clock.touch('a', '1:0');
  wait(15000); clock.touch('a', '1:0');
  wait(30000); clock.touch('a', '1:1');
  wait(5000); clock.stop(); wait(30000);
  assert.deepEqual(rows(), [
    ['2026-12-31', 'a', 30000, 0],
    ['2027-01-01', 'a', 20000, 1]
  ]);
});
test('隐藏和闲置不持续计时，跨书不误记翻页', () => {
  const { clock, wait, rows } = fixture();
  clock.touch('a', 1, true);
  wait(600000); clock.resume(); wait(2000); clock.pause(); wait(300000);
  clock.resume(); wait(500000); clock.flush(); wait(100000); clock.touch('b', 2);
  wait(5000); clock.stop();
  assert.deepEqual(rows(), [['2027-01-01', 'a', 122000, 0], ['2027-01-01', 'b', 5000, 0]]);
});
test('旧备份及重复导入幂等，识别 ID 变化，错误备份整批拒绝', () => {
  const { clock, rows } = fixture();
  const old = { version: 1, rows: [['2026-11-01', 'old', 900, 4]] };
  const remap = new Map([['old', 'new']]);
  assert.equal(clock.merge(undefined), true);
  assert.equal(clock.merge(old, remap), true);
  assert.equal(clock.merge(old, remap), true);
  assert.equal(clock.merge({ version: 1, rows: [['2026-11-01', 'new', 1000, 3]] }), true);
  for (const bad of [['2026-02-29', 'a', 900, 0], ['2026-01-01', 'a', -5, 1], ['2026-01-01', '', 9, 0]]) {
    assert.equal(clock.merge({ version: 1, rows: [...old.rows, bad] }), false);
  }
  assert.deepEqual(rows(), [['2026-11-01', 'new', 1000, 4]]);
});
test('本机统计无法保存或读取时不中断阅读、不覆盖损坏数据', () => {
  const payload = { version: 1, rows: [['2026-01-02', 'x', 300, 2]] };
  const denied = tracker(Date.now, () => null, () => { throw new Error('QuotaExceededError'); });
  assert.equal(denied.merge(payload), false);
  assert.deepEqual(denied.exportData(), payload);
  assert.ok(denied.hasError());
  let writes = 0;
  const broken = tracker(Date.now, () => JSON.parse('{'), () => writes++);
  assert.equal(broken.merge(payload), false);
  assert.equal(writes, 0);
});
test('跨年周、闰月和整年边界按本地日期计算', () => {
  const list = (type, date) => period(type, new Date(date + 'T12:00:00')).map(dateKey);
  assert.deepEqual(list('week', '2027-01-01'), ['2026-12-28', '2027-01-04']);
  assert.deepEqual(list('month', '2024-02-29'), ['2024-02-01', '2024-03-01']);
  assert.deepEqual(list('year', '2026-12-31'), ['2026-01-01', '2027-01-01']);
  const summary = summarize([
    ['2026-12-31', 'a', 7000, 2], ['2026-12-31', 'b', 5000, 1], ['2027-01-01', 'b', 10000, 4]
  ], ...list('year', '2026-12-31'));
  assert.equal(summary.time, 12000);
  assert.equal(summary.turns, 3);
  assert.equal(summary.daily.size, 1);
  assert.equal(summary.books.size, 2);
});
test('书摘按最近收藏排序，支持书名、章节、关键词，仍保留原书签 ID', () => {
  const shelf = [{ title: '春江', chapters: [{ title: '清晨' }], bookmarks: [
    { id: '1', chapter: 0, excerpt: 'River', createdAt: 110 },
    { id: '2', chapter: 0, excerpt: '月色', createdAt: 220 }
  ] }];
  assert.deepEqual(excerpts(shelf, '春江').map(x => x.mark.id), ['2','1']);
  assert.equal(excerpts(shelf, '清晨').length, 2);
  assert.equal(excerpts(shelf, 'river')[0].mark.id, '1');
  assert.equal(excerpts(shelf, '月色')[0].mark.id, '2');
  assert.equal(excerpts(shelf, '晴雪').length, 0);
});
test('模拟弹窗事件验证日历切换、摘录转义、搜索与原位跳转参数', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const calls = [], handlers = {};
  const results = {};
  const pane = { querySelector: sel => sel === '.jr-results' ? results : {} };
  const dialog = {
    setAttribute() {}, querySelector: () => pane, querySelectorAll: () => [],
    addEventListener: (name, listener) => { handlers[name] = listener; },
    showModal() {}, close() { handlers.close(); }, remove() {}
  };
  const mock = { clearInterval,
    localStorage: { getItem: () => null },
    window: { addEventListener() {} }, document: {
      addEventListener() {}, querySelector() {}, createElement: () => dialog,
      body: { appendChild() {} }
    },
    Qrx38: { jump: (...args) => calls.push(args) }, uiIcon: () => '',
    escapeHTML: value => value.replaceAll('<', '&lt;'),
    library: [{ id: 'b', title: '山月', chapters: [{ title: '清晨' }],
      bookmarks: [{ id: 'q', chapter: 0, charOffset: 42, excerpt: '<a>群山' }] }]
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../journal.js'), 'utf8'), mock);
  mock.QrxJournal.open('stats');
  const click = dataset => handlers.click({ target: { closest: () => ({ dataset }) } });
  assert.match(pane.innerHTML, /jr-grid/);
  click({ period: 'year' });
  assert.match(pane.innerHTML, /jr-year/);
  click({ month: '0' });
  assert.match(pane.innerHTML, /jr-grid/);
  click({ tab: 'quotes' });
  assert.match(results.innerHTML, /&lt;a>群山/);
  assert.match(results.innerHTML, /data-card="0"/);
  handlers.input({ target: { tagName: 'INPUT', value: '云海' } });
  assert.match(results.innerHTML, /没有匹配/);
  handlers.input({ target: { tagName: 'INPUT', value: '山月' } });
  click({ quote: '0' });
  assert.deepEqual(calls, [['b', 0, 42, 'q']]);
});
