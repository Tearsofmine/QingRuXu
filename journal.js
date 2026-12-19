// 阅读手记。只存日期、书籍 ID、时长与翻页次数，不复制正文、书名或书源。
globalThis.QrxJournal = (() => {
  const KEY = 'qingruxu-journal-v1';
  const IDLE_MS = 120000;
  const MAX_ROWS = 20000;
  const pad = n => String(n).padStart(2, '0');
  const dateKey = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
  const shift = (d, days = 0, months = 0) =>
    new Date(d.getFullYear(), d.getMonth() + months, d.getDate() + days, 12);
  const monthStart = d => new Date(d.getFullYear(), d.getMonth(), 1, 12);
  const weekday = d => (d.getDay() + 6) % 7;
  const bookIdOK = id => typeof id === 'string' && id.length > 0 && id.length <= 180;

  function validRow(row) {
    if (!Array.isArray(row) || row.length !== 4) return false;
    const [day, id, ms, flips] = row;
    return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day)
      && dateKey(new Date(day + 'T12:00:00')) === day && bookIdOK(id)
      && Number.isSafeInteger(ms) && ms >= 0 && ms <= 90000000
      && Number.isSafeInteger(flips) && flips >= 0 && flips <= 1000000
      && (ms > 0 || flips > 0);
  }

  // 以同一天同一本书的较大值合并，重复恢复或恢复旧备份均不会重复计时。
  function combine(ledger, source, remap = new Map()) {
    if (source == null) return true;
    if (source.version !== 1 || !Array.isArray(source.rows) ||
        source.rows.length > MAX_ROWS || !source.rows.every(validRow)) return false;
    for (const [day, original, ms, flips] of source.rows) {
      const id = remap.get(original) || original;
      const key = day + id;
      const prior = ledger.get(key);
      ledger.set(key, [day, id, Math.max(ms, prior?.[2] || 0), Math.max(flips, prior?.[3] || 0)]);
    }
    return ledger.size <= MAX_ROWS;
  }

  function tracker(now, read, write) {
    let ledger = new Map(), session = null, dirty = false, deferred = false;
    let unreadable = false;
    function reload() {
      try {
        const candidate = new Map(ledger);
        unreadable = !combine(candidate, read());
        if (!unreadable) ledger = candidate;
      } catch { unreadable = true; }
    }
    reload();
    const data = () => ({ version: 1, rows: [...ledger.values()].map(row => [...row]) });
    function save() {
      if (unreadable || ledger.size > MAX_ROWS) return false;
      if (!dirty) return true;
      try {
        write(data());
        dirty = deferred = false;
        return true;
      } catch {
        deferred = true;
        return false;
      }
    }
    function count(at, id, duration, flips) {
      if (!duration && !flips) return;
      const day = dateKey(new Date(at));
      const key = day + id;
      const entry = ledger.get(key) || [day, id, 0, 0];
      entry[2] = Math.min(90000000, entry[2] + duration);
      entry[3] = Math.min(1000000, entry[3] + flips);
      ledger.set(key, entry);
      dirty = true;
    }
    function tick(at = now()) {
      if (!session || session.paused) return;
      const end = Math.min(at, session.deadline);
      // 使用当地午夜，跨日以及夏令时切换时仍按正确日期记账。
      while (session.cursor < end) {
        const next = new Date(session.cursor);
        next.setHours(24, 0, 0, 0);
        const until = Math.min(+next, end);
        count(session.cursor, session.id, until - session.cursor, 0);
        session.cursor = until;
      }
    }
    function touch(id, page, hidden = false) {
      if (!bookIdOK(id)) return;
      const at = now();
      tick(at);
      if (!hidden && session?.id === id && !session.paused && session.page !== page) {
        count(at, id, 0, 1);
      }
      session = { id, page, cursor: at, deadline: at + IDLE_MS, paused: hidden };
    }
    function pause() {
      tick();
      if (session) session.paused = true;
      save();
    }
    function resume() {
      if (session?.paused) touch(session.id, session.page);
    }
    function stop() {
      if (!session) return;
      pause();
      session = null;
    }
    function merge(source, remap) {
      if (source == null) return true;
      tick();
      const candidate = new Map(ledger);
      if (!combine(candidate, source, remap)) return false;
      ledger = candidate;
      dirty = true;
      return save();
    }
    function flush() { tick(); save(); }
    return { touch, stop, pause, resume, reload, merge, flush,
      exportData() { flush(); return data(); },
      hasError: () => deferred || unreadable || ledger.size > MAX_ROWS };
  }

  function period(type, anchor) {
    if (type === 'week') {
      const start = shift(anchor, -weekday(anchor));
      return [start, shift(start, 7)];
    }
    const start = type === 'month' ? monthStart(anchor) : new Date(anchor.getFullYear(), 0, 1, 12);
    return [start, shift(start, 0, type === 'month' ? 1 : 12)];
  }

  function summarize(rows, from, to) {
    const daily = new Map(), books = new Map();
    let time = 0, turns = 0;
    for (const [day, id, ms, flips] of rows) {
      if (day < from || day >= to) continue;
      time += ms;
      turns += flips;
      daily.set(day, (daily.get(day) || 0) + ms);
      books.set(id, (books.get(id) || 0) + ms);
    }
    return { daily, books, time, turns };
  }

  function excerpts(books, query = '') {
    const results = [];
    const term = query.trim().toLowerCase();
    for (const book of books) {
      for (const mark of book.bookmarks || []) {
        const chapter = book.chapters[mark.chapter]?.title || mark.chapterTitle || '章节已变更';
        const excerpt = mark.excerpt || '';
        if (!term || [book.title, chapter, excerpt].some(text => text.toLowerCase().includes(term))) {
          results.push({ book, mark, chapter, excerpt });
        }
      }
    }
    return results.sort((a, b) => b.mark.createdAt - a.mark.createdAt);
  }

  if (typeof document === 'undefined') {
    return { tracker, summarize, period, dateKey, excerpts };
  }
  const log = tracker(() => Date.now(), () => JSON.parse(localStorage.getItem(KEY)),
    payload => localStorage.setItem(KEY, JSON.stringify(payload)));
  let timer = null;
  function touch(id, page) {
    log.touch(id, page, document.hidden);
    if (!timer) timer = setInterval(log.flush, 15000);
  }
  function stop() {
    log.stop();
    clearInterval(timer);
    timer = null;
  }
  document.addEventListener('visibilitychange', () => document.hidden ? log.pause() : log.resume());
  window.addEventListener('pagehide', log.pause);
  window.addEventListener('pageshow', () => { if (!document.hidden) log.resume(); });
  window.addEventListener('storage', event => { if (event.key === KEY) log.reload(); });

  function merge(source, incomingBooks = []) {
    if (!source) return true;
    const remap = new Map();
    const ids = new Map(library.filter(book => book.contentFingerprint)
      .map(book => [book.contentFingerprint, book.id]));
    for (const book of incomingBooks) {
      if (ids.has(book.contentFingerprint)) remap.set(book.id, ids.get(book.contentFingerprint));
    }
    return log.merge(source, remap);
  }

  function duration(ms) {
    const minutes = Math.floor(ms / 60000);
    if (ms === 0) return '0 分钟';
    if (minutes === 0) return ms < 1000 ? '不足 1 秒' : Math.floor(ms / 1000) + ' 秒';
    if (minutes < 60) return minutes + ' 分钟';
    return Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分' : '');
  }

  const shortDate = d => (d.getMonth() + 1) + '月' + d.getDate() + '日';
  function periodLabel(type, start, end) {
    if (type === 'week') return shortDate(start) + ' – ' + shortDate(shift(end, -1));
    return start.getFullYear() + '年' + (type === 'month' ? (start.getMonth() + 1) + '月' : '');
  }
  function calendar(type, start, end, stats, selected, today) {
    if (type === 'year') {
      const totals = Array(12).fill(0);
      for (const [day, ms] of stats.daily) totals[Number(day.slice(5, 7)) - 1] += ms;
      return '<div class="jr-year">' + totals.map((ms, i) => {
        const future = dateKey(shift(start, 0, i)) > today;
        return `<button data-month="${i}" ${future ? 'disabled' : ''} class="${ms ? 'jr-read' : ''}">
          ${i + 1}月<small>${ms ? duration(ms) : '—'}</small></button>`;
      }).join('') + '</div>';
    }
    let html = [...'一二三四五六日'].map(day => '<small>' + day + '</small>').join('');
    html += '<span></span>'.repeat(weekday(start));
    for (let d = start; d < end; d = shift(d, 1)) {
      const key = dateKey(d), ms = stats.daily.get(key);
      const label = shortDate(d) + (ms == null ? ' 无记录' : ' ' + duration(ms));
      html += `<button data-day="${key}" ${key > today ? 'disabled' : ''} aria-label="${label}"
        class="${ms != null ? 'jr-read' : ''} ${key === today ? 'jr-today' : ''}"
        aria-pressed="${key === selected}">${d.getDate()}</button>`;
    }
    return '<div class="jr-grid">' + html + '</div>';
  }

  function details(rows, selected, stats) {
    const slice = selected ? summarize(rows, selected, selected + '~') : stats;
    const title = selected ? shortDate(new Date(selected + 'T12:00:00')) : '阅读书目';
    const names = new Map(library.map(book => [book.id, book.title]));
    const list = [...slice.books.entries()].sort((a, b) => b[1] - a[1])
      .map(([id, ms]) => `<li><strong>${escapeHTML(names.get(id) || '已移出书架')}</strong><span>${duration(ms)}</span></li>`).join('');
    return `<div class="jr-line"><h3>${title}</h3>${selected ? '<button data-all>查看全部</button>' : ''}</div>
      ${list ? '<ul>' + list + '</ul>' : '<p>这段时间还没有阅读记录。</p>'}`;
  }

  function download(quotes) {
    const lines = quotes.map(q => (q.excerpt || '〔仅记录位置〕') + '\n《' + q.book.title + '》 · ' + q.chapter);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\n\n')], { type: 'text/plain;charset=utf-8' }));
    a.download = '清如许-书摘-' + dateKey(new Date()) + '.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  // 只绘制书签文字、书名与章节。图像完全由本机 Canvas 绘制，不加载封面或外部字体。
  function cardImage({ excerpt, book, chapter }, warm) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const serif = '"Songti SC", STSong, "Noto Serif CJK SC", serif';
    const paper = warm ? '#fcf5e4' : '#f3f8ee';
    const ink = warm ? '#473325' : '#183f37';
    const pigment = warm ? '#8d6944' : '#396c63';
    const accent = warm ? '#b84329' : '#ac4934';
    const text = excerpt.trim().slice(0, 180).replace(/\s+/g, ' ');
    const size = text.length <= 66 ? 62 : text.length <= 108 ? 55 : 48;
    const font = '500 ' + size + 'px ' + serif;
    ctx.font = font;
    const lines = [];
    let current = '';
    // 短摘录优先按语句断行，避免把一句话的最后一字单独挤到下一行。
    const phrases = text.match(/[^，。；！？、]+[，。；！？、]*/g);
    const lyrical = text.length <= 66 && phrases && phrases.length <= 6 &&
      phrases.join('') === text && phrases.every(phrase => ctx.measureText(phrase).width <= 850);
    if (lyrical) lines.push(...phrases);
    else for (const glyph of text) {
      if (ctx.measureText(current + glyph).width > 800 && !'，。；：“”’、！？）》」』…'.includes(glyph)) {
        lines.push(current);
        current = '';
      }
      current += glyph;
    }
    if (current) lines.push(current);
    const leading = Math.ceil(size * 1.72);
    const height = Math.max(1440, 890 + lines.length * leading);
    canvas.width = 1080;
    canvas.height = height;
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, 1080, height);
    ctx.fillStyle = pigment;
    ctx.globalAlpha = .07;
    // 细微纸纹固定位置，切换样式后仍可还原。
    let seed = 7189;
    function rnd() { seed = seed * 16807 % 2147483647; return seed / 2147483647; }
    for (let i = 0; i < 42000; i++) ctx.fillRect(rnd() * 1080, rnd() * height, rnd() * 3, 1);
    ctx.globalAlpha = 1;
    ctx.fillStyle = accent;
    ctx.fillRect(112, 103, 68, 68);
    ctx.strokeStyle = paper;
    ctx.lineWidth = 2;
    ctx.strokeRect(118, 109, 56, 56);
    ctx.fillStyle = paper;
    ctx.font = 'bold 37px ' + serif;
    ctx.fillText('清', 128, 150);
    ctx.fillStyle = ink;
    ctx.font = 'bold 35px ' + serif;
    ctx.fillText('清 如 许', 205, 151);
    ctx.font = '32px ' + serif;
    ctx.fillText('书 摘', 884, 150);
    ctx.fillStyle = pigment;
    ctx.globalAlpha = .36;
    ctx.fillRect(112, 209, 854, 2);
    ctx.globalAlpha = 1;
    const first = Math.round((height - 268 - (lines.length - 1) * leading) / 2);
    ctx.fillStyle = ink;
    ctx.font = font;
    lines.forEach((line, i) => ctx.fillText(line, 112, first + i * leading, 855));
    const credit = first + (lines.length - 1) * leading + 120;
    ctx.fillStyle = accent;
    ctx.fillRect(112, credit - 16, 50, 4);
    function clip(value, width) {
      if (ctx.measureText(value).width <= width) return value;
      let shown = '';
      for (const ch of value) {
        if (ctx.measureText(shown + ch + '…').width > width) break;
        shown += ch;
      }
      return shown + '…';
    }
    ctx.fillStyle = ink;
    ctx.font = 'bold 39px ' + serif;
    ctx.fillText('《' + clip(book.title, 698) + '》', 174, credit);
    ctx.fillStyle = pigment;
    ctx.font = '32px ' + serif;
    ctx.fillText(clip(chapter, 746), 193, credit + 61);

    // 暮色远山，近岸、归鸟与一叶小舟。
    ctx.translate(0, height - 350);
    ctx.beginPath();
    ctx.arc(819, 117, 58, 0, Math.PI * 2);
    ctx.fillStyle = warm ? '#e2a16a' : '#dea380';
    ctx.fill();
    function wash(path, strength) {
      ctx.globalAlpha = strength;
      ctx.fillStyle = pigment;
      ctx.fill(new Path2D(path));
    }
    wash('M0 91Q58 106 131 145T266 174L352 135L409 158Q487 176 541 151L683 91L761 126Q863 188 942 136L1080 58V230H0Z', .14);
    wash('M0 137Q103 77 152 89L241 127L276 126Q308 126 389 165T539 196L639 215H0Z', .28);
    wash('M1080 108L996 137L953 133Q898 167 828 177L758 162Q713 157 603 213L455 234H1080Z', .33);
    wash('M0 178Q65 130 133 159Q231 201 271 197Q311 189 356 212L484 231L0 255Z', .48);
    wash('M1080 201Q1019 192 918 244L726 267L876 275L1080 268Z', .6);
    wash('M0 252Q103 244 166 280L311 302L452 315H0Z', .68);
    wash('M0 294L241 317L378 318L751 350H0Z', .92);
    wash('M1080 282L964 306L795 323L642 350H1080Z', .88);
    ctx.globalAlpha = .22;
    for (let i = 0; i < 60; i++) ctx.fillRect(rnd() * 1080, 238 + rnd() * 112, rnd() * 95, 1.4);
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink;
    ctx.fill(new Path2D('M485 263Q551 276 612 257L592 275L513 278ZM526 265Q548 221 573 265Z'));
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.stroke(new Path2D('M564 68Q580 65 590 78Q599 61 614 62M633 42Q643 40 652 48Q656 37 667 35'));
    return canvas.toDataURL('image/png');
  }

  function showCard(quote) {
    const preview = document.createElement('dialog');
    preview.className = 'jr-preview';
    preview.setAttribute('aria-label', '书摘制卡');
    preview.innerHTML = `<div><button data-style="cool" aria-pressed="true">竹青</button>
      <button data-style="warm" aria-pressed="false">暖纸</button><button data-done>关闭</button></div>
      <img alt="书摘卡片预览"><p>可长按图片保存到相册</p><a download="清如许书摘.png">保存图片</a>`;
    function draw(warm) {
      try {
        const url = cardImage(quote, warm);
        preview.querySelector('img').src = url;
        preview.querySelector('a').href = url;
        preview.querySelector('a').hidden = false;
        preview.querySelector('p').textContent = '可长按图片保存到相册';
        preview.querySelectorAll('[data-style]').forEach(btn =>
          btn.setAttribute('aria-pressed', (btn.dataset.style === 'warm') === warm));
      } catch {
        preview.querySelector('img').removeAttribute('src');
        preview.querySelector('p').textContent = '图片生成失败，请关闭后重试。';
        preview.querySelector('a').hidden = true;
      }
    }
    preview.querySelector('[data-done]').onclick = () => preview.close();
    preview.querySelectorAll('[data-style]').forEach(btn => {
      btn.onclick = () => draw(btn.dataset.style === 'warm');
    });
    preview.addEventListener('close', () => preview.remove(), { once: true });
    document.body.appendChild(preview);
    draw(false);
    preview.showModal();
  }

  function open(tab = 'calendar') {
    tab = tab === "quotes" ? "quotes" : "calendar";
    if (document.querySelector('.qrx-journal')) return;
    stop();
    const { rows } = log.exportData();
    const modal = document.createElement('dialog');
    modal.className = 'qrx-journal';
    modal.setAttribute('aria-labelledby', 'jr-title');
    modal.innerHTML = `<header><div class="jr-line"><h2 id="jr-title">阅读手记</h2><button data-close>完成</button></div>
      <nav><button data-tab="calendar">阅读日历</button><button data-tab="quotes">书摘集</button></nav></header>
      <section></section>`;
    const pane = modal.querySelector('section');
    let type = 'month', anchor = new Date(), selected = '', query = '', limit = 30, quotes = [];
    const today = dateKey(anchor);
    function paintStats() {
      const [start, end] = period(type, anchor);
      const stats = summarize(rows, dateKey(start), dateKey(end));
      const label = periodLabel(type, start, end);
      const metric = (label, value) => `<div><small>${label}</small><b>${value}</b></div>`;
      pane.innerHTML = `<div class="jr-period">${['week', 'month', 'year'].map((key, i) =>
        `<button data-period="${key}" aria-pressed="${key === type}">${['周', '月', '年'][i]}</button>`).join('')}</div>
        <div class="jr-line jr-range"><button data-move="-1" aria-label="上一时段">‹</button>
        <strong>${label}</strong><button data-move="1" aria-label="下一时段" ${dateKey(end) > today ? 'disabled' : ''}>›</button></div>
        <div class="jr-summary">
          ${metric('阅读时长', duration(stats.time))}${metric('天数', stats.daily.size)}
          ${metric('书目', stats.books.size)}${metric('翻页', stats.turns)}
        </div>
        ${calendar(type, start, end, stats, selected, today)}
        ${details(rows, selected, stats)}
        ${log.hasError() ? '<p role="alert">阅读统计未能正常存取，请检查本机存储空间。</p>' : ''}
        <p class="jr-help">从 v38.0 开始记录。后台暂停计时，停留同一页超过 2 分钟的时间不计入。</p>`;
    }
    function paintQuotes() {
      quotes = excerpts(library, query);
      pane.querySelector('.jr-results').innerHTML = `
        <div class="jr-line"><span aria-live="polite">${quotes.length} 条书摘</span>
        ${quotes.length ? '<button data-export>导出 TXT</button>' : ''}</div>
        ${quotes.slice(0, limit).map((q, i) => `<article class="jr-entry"><button class="jr-quote" data-quote="${i}">
          <strong>${escapeHTML(q.excerpt || '回到书签所在页')}</strong>
          <small>《${escapeHTML(q.book.title)}》 · ${escapeHTML(q.chapter)}</small></button>
          ${q.excerpt.trim() ? '<button class="jr-make" data-card="' + i + '">制卡</button>' : ''}</article>`).join('')}
        ${quotes.length > limit ? '<button data-more>查看更多</button>' : ''}
        ${quotes.length ? '' : '<p>' + (query ? '没有匹配的书摘，换个词试试。' : '阅读时轻点页面，添加书签后就可以在这里回顾摘录。') + '</p>'}`;
    }
    function paint() {
      modal.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-pressed', button.dataset.tab === tab));
      if (tab === 'quotes') {
        pane.innerHTML = '<label>' + uiIcon('search', 19) + '<input type="search" aria-label="搜索书摘" placeholder="搜索书名、章节或摘录"></label><div class="jr-results"></div>';
        pane.querySelector('input').value = query;
        paintQuotes();
      } else paintStats();
    }
    modal.addEventListener('input', e => {
      if (e.target.tagName === 'INPUT') { query = e.target.value.trim(); limit = 30; paintQuotes(); }
    });
    modal.addEventListener('click', e => {
      const button = e.target.closest('button');
      if (!button || button.disabled) return;
      const data = button.dataset;
      if ('close' in data) return modal.close();
      if (data.tab) { tab = data.tab; paint(); modal.scrollTop = 0; return; }
      if ('export' in data) return download(quotes);
      if ('more' in data) { limit += 30; paintQuotes(); return; }
      if ('card' in data) return showCard(quotes[Number(data.card)]);
      if ('quote' in data) {
        const { book, mark } = quotes[Number(data.quote)];
        modal.close();
        Qrx38.jump(book.id, mark.chapter, mark.charOffset, mark.id);
        return;
      }
      if (data.period) { type = data.period; anchor = new Date(); }
      if (data.move) {
        const n = Number(data.move), [start] = period(type, anchor);
        anchor = type === 'week' ? shift(start, n * 7) : shift(start, 0, type === 'month' ? n : n * 12);
      }
      if ('month' in data) { anchor = new Date(anchor.getFullYear(), Number(data.month), 1, 12); type = 'month'; }
      selected = data.day && data.day !== selected ? data.day : '';
      paintStats();
    });
    modal.addEventListener('close', () => modal.remove(), { once: true });
    document.body.appendChild(modal);
    paint();
    modal.showModal();
  }
  return { touch, stop, open, exportData: log.exportData, merge };
})();
