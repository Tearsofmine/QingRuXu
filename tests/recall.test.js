'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyze, search } = require('../recall.js');
const novel = (...texts) => ({ chapters: texts.map(text => ({ text })) });

test('No current page, chapter title, future chapter, or network access', () => {
  const prefix = '苏晚拿出钥匙。\n林舟说：“这里有一道门。';
  const book = novel('林舟和苏晚在山下相识。', '', prefix + '这是陷阱！张三说。');
  Object.defineProperty(book.chapters[2], 'title', { get() { throw Error('read title'); } });
  Object.defineProperty(book.chapters, 3, { get() { throw Error('read future'); } });
  const result = analyze(book, 2, prefix.length, '林舟');
  assert.equal(result.skipped, 1);
  assert.doesNotMatch(JSON.stringify(result), /陷阱|张三/);
  assert.deepEqual(result.related, [{name: '苏晚', count: 1}]);
  assert.equal(result.first.chapter, 0);
  assert.equal(result.last.chapter, 2);
  assert.equal(result.last.offset, prefix.indexOf('林舟'));
  assert.equal(result.count, 2);
  assert.equal(analyze(book, 2, prefix.length, '陷阱').count, 0);
  assert.equal(analyze(book, 2, 0, '林舟').count, 1);
});

test('Empty books, first page and malformed positions fail closed', () => {
  const book = novel('秘密');
  for (const [chapter, offset] of [[0, 0], [1, 0], [0, -1], [0, 20], [0, NaN], [0, '2'], [null, 2]]) {
    assert.deepEqual(analyze(book, chapter, offset, '秘密'), analyze(null, 0, 0));
  }
  const before = {chapters: [{ get text() { throw Error('unneeded'); } }]};
  assert.equal(analyze(before, 0, 0).first, null);
});

test('Literal query, hit order, first and last in same paragraph, UTF-16 offsets', () => {
  const text = '😀  [.*]提醒。\r\n正文\r\n[.*]看过了[.*]。';
  const result = analyze(novel(text), 0, text.length, ' [.*] ');
  assert.equal(result.count, 2);
  assert.equal(result.first.offset, text.indexOf('[.*]'));
  assert.equal(result.last.offset, text.lastIndexOf('[.*]'));
  assert.deepEqual(result.hits.map(row => row.offset), [text.lastIndexOf('[.*]'), text.indexOf('[.*]')]);
  for (const row of result.recap) assert.ok(text.startsWith(row.text, row.offset));
  const fast = search(novel(text), 0, text.length, '[.*]');
  assert.deepEqual(fast.hits, result.hits);
  assert.equal(fast.count, result.count);
  assert.equal(search(novel(text), 0, text.length, '提').count, 1);
});

test('Counts distinct co-occurring paragraphs and keeps searchable names out of later text', () => {
  const text = '张三与李四出发。李四说：“走吧。”\n李四听见张三的回答。\n欧阳修问：“你见过苏晚吗？”';
  const result = analyze(novel(text), 0, text.length, '张三');
  assert.deepEqual(result.related, [{name: '李四', count: 2}]);
  assert.ok(result.names.some(({ name }) => name === '欧阳修'));
  assert.ok(result.names.some(({ name }) => name === '苏晚'));
  assert.equal(result.count, 2);
  assert.equal(result.hits.length, 2);
});

test('Caps window by visited chapters before page and by character budget, retaining source offsets', () => {
  const book = novel(...Array.from({ length: 60 }, (_, i) => '情节' + i + '\n'));
  Object.defineProperty(book.chapters, 18, { get() { throw Error('old chapter'); } });
  const result = analyze(book, 59, 0, '情节');
  assert.equal(result.count, 40);
  assert.equal(result.hits.length, 20);
  assert.equal(result.first.chapter, 19);
  assert.equal(result.last.chapter, 58);
  assert.ok(result.truncated);
  assert.ok(result.recap.length > 0 && result.recap.length <= 6);
  const text = '旧线索' + '风'.repeat(160000) + '新线索';
  const other = analyze(novel(text), 0, text.length, '线索');
  assert.equal(other.first.offset, text.lastIndexOf('线索'));
  assert.ok(other.truncated);
  assert.equal(other.count, 1);
  assert.doesNotMatch(JSON.stringify(other), /旧线索/);
});
