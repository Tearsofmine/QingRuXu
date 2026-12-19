/* Local excerpts only. All offsets use the reader's UTF-16 chapter coordinates. */
globalThis.QrxRecall = (() => {
  'use strict';
  const MAX_CHAPTERS = 40;
  const MAX_CHARS = 160000;
  const MAX_HITS = 20;

  // This is the only function with access to the book. Do not inspect titles,
  // future chapters, or load uncached text when looking for a match.
  function history(chapters, chapter, offset, result) {
    if (!Array.isArray(chapters) || !Number.isSafeInteger(chapter) ||
        chapter < 0 || chapter >= chapters.length) return [];
    const sections = [];
    let budget = MAX_CHARS;
    let visited = 0;
    for (let i = chapter; i >= 0; i--) {
      if (i === chapter && (!Number.isSafeInteger(offset) || offset <= 0)) continue;
      if (!budget || visited === MAX_CHAPTERS) {
        result.truncated = true;
        break;
      }
      visited++;
      const source = chapters[i]?.text;
      if (typeof source !== 'string' || !source.length) {
        result.skipped++;
        continue;
      }
      const end = i === chapter ? offset : source.length;
      if (end > source.length) continue;
      let start = Math.max(0, end - budget);
      if (start > 0) {
        result.truncated = true;
        if (/[\uDC00-\uDFFF]/.test(source[start])) start++;
      }
      // Slice before any further processing. If the page breaks inside an
      // emoji, exclude the split surrogate from the extract as well.
      const text = source.slice(start, end).replace(/[\uD800-\uDBFF]$/, '');
      budget -= end - start;
      if (text.trim()) sections.push({ chapter: i, offset: start, text });
      else result.skipped++;
      if (start) break;
    }
    return sections.reverse();
  }

  // A surname with a plausible context is a hint, never proof of identity.
  // A reader can still look up nicknames, foreign names or arbitrary text.
  const family = '欧阳|诸葛|司马|上官|慕容|夏侯|司徒|南宫|东方|令狐|独孤|宇文|公孙|端木|长孙|皇甫|百里|西门|[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹苏潘葛范彭鲁韦马苗方俞任袁柳唐费薛雷贺倪汤罗毕安常乐于傅皮齐康伍余顾孟黄穆萧尹姚白夏丁程陆林钟徐高邓叶卓江黎向易阮杜邵宋包庞邱熊纪舒屈祝董梁贾路童梅盛霍凌虞万莫侯秋曾严裴楚温蓝厉聂石田崔戴洛季肖段乔景岳龙关武燕曲凤桑墨池闻殷尉宁简项司谭胡阎赖连辛颜郭游祝滕巫易樊龚汪代庄邢翟申连靳尚隋廖邸邝迟冷雪邵章顾]';
  const actions = '一起|一声|一笑|吗|呢|啊|吧|说|问|答|道|喊|叫|笑|点头|摇头|沉默|皱眉|叹|低声|轻声|转身|回头|来到|离开|忽然|突然|和|与|对|向|把|将|跟|在|正|却|也|又|被|从|给|听|看|见|想|走|去|站|坐|推|拿|带|接|来|喊|抬|望|递|拉|发现|决定|找到|遇见|打开|回到|知道|握|是|的';
  const candidate = new RegExp('(?:' + family + ')[\\u3400-\\u9fff]{1,2}?(?=' + actions + '|[^\\u3400-\\u9fff]|$)', 'g');
  const weak = /^(于是|只是|任意|常常|曾经|去向|发现|白天|白色|如今|叶子|周围|方面|周末|安静|安静地|高兴|声音|江湖|王爷|先生|方向|最后|后来|时间|许多|高高|过去|时候|终于|然后|夏天|夏日|冬天|秋天|黄昏|黄河|东西|东方|西门|身后|左右|白衣|金色|秋风|林中|其他|年代|少年|空间|金光|天空|原来|秋日|安慰|十分|直到|屋子|易于|冷风|冷笑|可能|结果|哪里|顾不上|突然|连忙|方才|唐朝|之后|看见)$/;
  function candidates(text, counts) {
    if (text.length < 2) return;
    let seen;
    candidate.lastIndex = 0;
    let match;
    while ((match = candidate.exec(text))) {
      const name = match[0];
      if (weak.test(name) || /[了的得着地上下里中外边这那不他她它很便才就又你我慢已经只]$/.test(name)) continue;
      const before = text[match.index - 1];
      if (before && /[\u3400-\u9fff]/.test(before) &&
          !/[叫名着是和与跟向对见过找被问请给从喊道说在让了把告诉看送带有由救等为住到将陪连想同和认望]/.test(before)) continue;
      if (!seen) seen = new Set();
      seen.add(name);
    }
    if (seen) for (const name of seen) counts.set(name, (counts.get(name) || 0) + 1);
  }

  function excerpt(section, position, length) {
    let start = Math.max(0, position - 32);
    let end = Math.min(section.text.length, position + Math.max(length, 64));
    if (/[\uDC00-\uDFFF]/.test(section.text[start])) start++;
    if (/[\uD800-\uDBFF]/.test(section.text[end - 1])) end--;
    return {
      chapter: section.chapter, offset: section.offset + position,
      text: (start ? '…' : '') + section.text.slice(start, end) + (end < section.text.length ? '…' : '')
    };
  }

  // Choose a few self-contained lines across each recent chapter. Prefer
  // story beats to fragments, retaining the original wording and order.
  function recap(sections) {
    const recent = sections.slice(-3);
    const seen = new Set();
    const excerpts = [];
    for (const section of recent) {
      const rooms = 6 / recent.length;
      const best = new Array(rooms);
      for (const match of section.text.matchAll(/[^。！？!?…\r\n\u2028\u2029]+[。！？!?…]*[”’」』]*/g)) {
        const text = match[0].trim();
        if (!text || seen.has(text) || !/[\p{L}\p{N}]/u.test(text)) continue;
        const index = match.index + match[0].indexOf(text);
        const room = Math.floor(index / section.text.length * rooms);
        const event = /发现|决定|得知|终于|原来|突然|答应|拒绝|告别|离开|带走|见到|交给|赶到|赶往|救下|说出|找到|打开|打算|约定|没想到|失踪|回来|追上|告诉|转身|认出|遇见/.test(text);
        const score = (event ? 4 : 0) + (text.length >= 10 ? 2 : 0) + (text.length <= 84 ? 1 : 0) + (/[。！？!?]/.test(text) ? 1 : 0);
        if (!best[room] || score >= best[room].score) {
          best[room] = { score, index, text };
        }
      }
      for (const line of best) {
        if (!line || seen.has(line.text)) continue;
        seen.add(line.text);
        const cut = line.text.length > 96;
        excerpts.push({ chapter: section.chapter, offset: section.offset + line.index,
          text: cut ? line.text.slice(0, 96).replace(/[\uD800-\uDBFF]$/, '') + '…' : line.text });
      }
    }
    return excerpts;
  }

  function ranked(counts, n) {
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({name, count}));
  }

  function analyze(book, chapter, offset, query = '', full = true) {
    const result = { recap: [], names: [], hits: [], first: null, last: null,
      related: [], count: 0, truncated: false, skipped: 0 };
    const sections = history(book?.chapters, chapter, offset, result);
    const term = typeof query === 'string' ? query.trim() : '';
    const counts = new Map();
    const matches = [];
    if (full) result.recap = recap(sections);
    for (const section of sections) {
      if (!full && (!term || !section.text.includes(term))) continue;
      for (const row of section.text.matchAll(/[^\r\n\u2028\u2029]+/g)) {
        const text = row[0];
        if (full) candidates(text, counts);
        if (!term) continue;
        const first = text.indexOf(term);
        if (first < 0) continue;
        const paragraph = { chapter: section.chapter, offset: section.offset + row.index, text };
        if (!result.first) result.first = excerpt(paragraph, first, term.length);
        matches.push(paragraph);
      }
    }
    result.count = matches.length;
    for (const row of matches.slice(-MAX_HITS).reverse()) {
      result.hits.push(excerpt(row, row.text.lastIndexOf(term), term.length));
    }
    result.last = result.hits[0] || null;
    if (full) {
      result.names = ranked(counts, 12);
      // Recount co-occurrence literally, even if the contextual clues for
      // recognising the name first appeared in a different paragraph.
      const shared = new Map();
      const shortlist = ranked(counts, 32).filter(item => item.name !== term);
      for (const row of matches) {
        for (const { name } of shortlist) {
          if (row.text.includes(name)) shared.set(name, (shared.get(name) || 0) + 1);
        }
      }
      result.related = ranked(shared, 8);
    }
    return result;
  }

  function search(book, chapter, offset, query) {
    return analyze(book, chapter, offset, query, false);
  }

  return Object.freeze({ analyze, search });
})();
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.QrxRecall;
