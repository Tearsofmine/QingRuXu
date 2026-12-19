'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const recall = require('../recall.js');
const { answer, copyText, selectRow } = require('../ask.js');

const book = { chapters: [
  { text: '林风说：“我出生在江南。”\n柳月笑道：“林风与我从小一起长大。”' },
  { text: '林风离开了苏州。\n因为他想起了旧日的相识，林风决定回家。\n窗前写着 <img>。\n林风在未读段落见到了陆菲。' },
  { get text() { throw Error('Future chapter accessed'); } }
] };
const edge = book.chapters[1].text.indexOf('林风在未读');
const base = recall.analyze(book, 1, edge);
const ask = q => answer(q, base, key => recall.search(book, 1, edge, key));

test('earliest, latest, reason and paragraph count point to the right source', () => {
  const first = ask('林风第一次出现在哪一章？');
  assert.equal(first.rows[0].chapter, 0);
  assert.equal(first.rows[0].offset, 0);
  const last = ask('林风最近去了哪里？');
  assert.equal(last.rows[0].offset, book.chapters[1].text.indexOf('林风决定'));
  assert.match(ask('林风为什么要回家？').rows[0].text, /因为/);
  assert.match(ask('林风出现过多少次？').title, /4 个段落/);
  assert.match(ask('林风是谁？').rows[0].text, /出生/);
});

test('two names must share a snippet, unknown answers stay empty', () => {
  const both = ask('柳月和林风是什么关系？');
  assert.equal(both.rows.length, 1);
  assert.match(both.rows[0].text, /一起长大/);
  assert.equal(ask('柳月和苏州是什么关系？').rows.length, 0);
  assert.equal(ask('陆菲是谁？').rows.length, 0);
  assert.equal(ask('他是谁？').rows.length, 0);
  assert.match(ask('在哪儿见过「窗前」？').rows[0].text, /<img>/);
});

test('neither result nor user-initiated copy includes future excerpts', () => {
  for (const q of ['林风', '刚才发生了什么？', '林风最后一次出现在哪里？']) {
    const result = ask(q);
    assert.ok(result.rows.length && result.rows.length <= 4);
    assert.doesNotMatch(copyText(result), /未读段落|陆菲/);
    assert.match(copyText(result), /第 \d+ 章/);
  }
});

test('the local model is never created if not already available', async () => {
  let created = 0;
  for (const state of ['unavailable', 'downloadable', 'downloading', undefined]) {
    const model = { availability: async () => state, create: () => created++ };
    assert.equal(await selectRow(model, ask('林风'), new AbortController().signal), -1);
  }
  assert.equal(created, 0);
});

test('on-device suggestions may only choose existing excerpt numbers', async () => {
  const result = ask('林风');
  for (const [raw, expected] of [[' 2 ', 1], ['999', -1], ['0', -1], ['1.0', -1], ['1 以后会怎样', -1]]) {
    let released = false;
    const model = {
      availability: async options => options.expectedInputs[0].languages.includes('zh') ? 'available' : 'unavailable',
      create: async () => ({
        async prompt(text) { assert.doesNotMatch(text, /未读段落|陆菲/); return raw; },
        destroy() { released = true; }
      })
    };
    assert.equal(await selectRow(model, result, new AbortController().signal), expected);
    assert.equal(released, true);
  }
});
