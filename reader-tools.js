/* 清如许 v38.0 — reading aids. No remote source or model credentials. */
globalThis.Qrx38 = (() => {
  let origin = null;
  let dialog = null;

  const icon = path => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
  function menu() {
    return `<button data-reader-action="recall">${icon('M3 12a9 9 0 1 0 3-6.7L3 9m0-6v6h6m3-2v5l3 2')}回顾</button>
      <button data-reader-action="narrate">${icon('M3 15v-3a9 9 0 0 1 18 0v3M3 14h4v7H5a2 2 0 0 1-2-2zm18 0h-4v7h2a2 2 0 0 0 2-2z')}听书</button>
      <button data-reader-action="pick-quote">${icon('M5 4v7h5v-7zM10 11q0 6-5 8M14 4v7h5v-7zM19 11q0 6-5 8')}摘句</button>`;
  }
  function journalLinks() {
    return `<section aria-label="阅读手记" class="r-journal-links">
      <button data-journal="stats">${icon('M4 5h16v16H4zM4 10h16M8 3v4m8-4v4m-8 8h2m4 0h2')}阅读日历</button>
      <button data-journal="quotes">${icon('M5 3h14v18l-7-5-7 5z')}我的书摘</button>
    </section>`;
  }

  // A look back never overwrites the saved reading position, even on pagehide.
  function previewing() { return Boolean(origin && origin.id === reader.bookId); }
  function sync() {
    QrxNarration.sync();
    document.querySelector('.r-return')?.remove();
    if (view !== 'reader' || !currentBook()) {
      origin = null;
      dialog?.close();
      QrxJournal.stop();
      return;
    }
    if (!reader.sheetOpen && !dialog?.open) QrxJournal.touch(reader.bookId, `${reader.chapter}:${reader.page}`);
    else QrxJournal.stop();
    if (!previewing() || reader.menuOpen || reader.sheetOpen) return;
    const strip = document.createElement('div');
    strip.className = 'r-return';
    strip.innerHTML = '<button data-return>↩ 回到原处</button><button data-stay>从这里读</button>';
    strip.querySelector('[data-return]').onclick = async () => {
      const { id, chapter, offset } = origin;
      await jump(id, chapter, offset, null, true);
    };
    strip.querySelector('[data-stay]').onclick = () => {
      origin = null;
      updateProgress(true);
      sync();
      showToast('已更新阅读位置');
    };
    document.querySelector('.reader')?.append(strip);
  }

  async function jump(bookId, chapter, offset, bookmarkId, returning = false) {
    const book = library.find(b => b.id === bookId);
    if (!book || !Number.isInteger(chapter) || !book.chapters[chapter]) {
      showToast('原文位置已变更');
      return false;
    }
    const fromReader = view === 'reader' && currentBook() === book;
    if (!returning && !previewing() && fromReader) updateProgress(true);
    if (!await ensureReadableChapter(book, chapter) || !library.includes(book)) return false;
    const mark = bookmarkId && book.bookmarks?.find(b => b.id === bookmarkId);
    const loc = resolveReadingPage(book, mark || { chapter, charOffset: offset });
    const target = book.chapters[loc.chapter];
    const pages = paginate(target.text, settings.fontSize, target.title);
    const anchor = Number.isFinite(offset) ? clamp(offset, 0, target.text.length) : pageStartOffset(target.text, pages, loc.page);
    if (returning) origin = null;
    else if (!previewing()) {
      const saved = book.readingPosition;
      if (saved && Number.isInteger(saved.chapter) && book.chapters[saved.chapter]?.text) {
        const old = book.chapters[saved.chapter];
        const oldOffset = saved.charOffset ?? pageStartOffset(old.text,
          paginate(old.text, settings.fontSize, old.title), resolveReadingPage(book, saved).page);
        origin = { id: book.id, chapter: saved.chapter, offset: oldOffset };
      }
    }
    dialog?.close();
    reader = { bookId, chapter: loc.chapter, page: loc.page, anchorOffset: anchor, menuOpen: false,
      sheetOpen: false, sheetTab: 'chapters', chapterOrder: 'asc', chapterQuery: '', settingsOpen: false, transitionDirection: '' };
    view = 'reader';
    if (!previewing()) updateProgress(true);
    render();
    return true;
  }

  function pickQuote() {
    const book = currentBook();
    if (!book || dialog?.open) return;
    cancelRemoteChapterRead();
    QrxNarration.stop();
    QrxJournal.stop();
    const chapter = reader.chapter, page = reader.page;
    const ch = book.chapters[chapter];
    const pages = paginate(ch.text, settings.fontSize, ch.title);
    const text = pages[page];
    const start = pageStartOffset(ch.text, pages, page);
    const parts = [];
    for (const match of text.matchAll(/[^\n。！？；]+[。！？；]*[”’」』]*/gu)) {
      let index = match.index;
      let remaining = match[0];
      while (remaining) {
        const chunk = Array.from(remaining).slice(0, 80).join('');
        if (chunk.trim()) parts.push({offset:index + chunk.indexOf(chunk.trim()), text:chunk.trim()});
        index += chunk.length;
        remaining = remaining.slice(chunk.length);
      }
    }
    if (!parts.length || !ch.text?.trim()) {
      showToast('本页没有可摘录的正文');
      sync();
      return;
    }
    const modal = dialog = document.createElement('dialog');
    modal.className = 'r-panel r-picker theme-' + settings.theme;
    modal.setAttribute('aria-label','摘录原句');
    modal.innerHTML = `<header><h2>摘录原句</h2><button data-dismiss>取消</button></header>
      <p>点选首句，再点末句可连选。再次点选可重选。</p>
      <section class="r-scroll">${parts.map((part,i) =>
        `<button data-part="${i}" aria-pressed="false">${escapeHTML(part.text)}</button>`).join('')}</section>
      <footer><span role="status">选取本页原文</span><button disabled data-save>保存书摘</button></footer>`;
    const save = modal.querySelector('[data-save]');
    const status = modal.querySelector('[role=status]');
    const dismiss = modal.querySelector('[data-dismiss]');
    const choices = [...modal.querySelectorAll('[data-part]')];
    let anchor = null, range = null, busy = false;
    dismiss.onclick = () => modal.close();
    modal.oncancel = e => { if (busy) e.preventDefault(); };
    choices.forEach((b,i) => b.onclick = () => {
      if (busy) return;
      if (anchor === null) anchor = i;
      const a = Math.min(anchor,i), z = Math.max(anchor,i);
      range = { charOffset: start + parts[a].offset, excerpt: text.slice(parts[a].offset, parts[z].offset + parts[z].text.length) };
      choices.forEach((btn,j) => btn.setAttribute('aria-pressed', String(j >= a && j <= z)));
      const tooLong = range.excerpt.length > 180;
      save.disabled = tooLong;
      status.textContent = tooLong ? '选段过长，请缩短' : `已选 ${z-a+1} 句`;
      if (a !== z || tooLong) anchor = null;
    });
    save.onclick = async () => {
      if (!range || busy || range.excerpt.length > 180 || currentBook() !== book) return;
      const mark = { id:newBookmarkId(), chapter, chapterTitle:ch.title, page, pageCount:pages.length,
        ...range, createdAt:Date.now(), kind:'quote' };
      if (book.bookmarks?.some(m => backupBookmarkKey(m) === backupBookmarkKey(mark))) {
        status.textContent = '这段原文已收藏';
        return;
      }
      busy = save.disabled = dismiss.disabled = true;
      const previous = book.bookmarks || [];
      book.bookmarks = previous.concat(mark);
      if (await persist({stateOnly:true,bookId:book.id})) {
        modal.close();
        render();
        showToast('已保存到「我的书摘」');
      } else {
        book.bookmarks = previous;
        busy = save.disabled = dismiss.disabled = false;
        status.textContent = '保存失败，请重试';
      }
    };
    modal.addEventListener('close', () => {
      modal.remove();
      if (dialog === modal) { dialog = null; sync(); }
    }, {once:true});
    document.body.append(modal);
    modal.showModal();
  }

  function open() {
    const book = currentBook();
    if (!book || dialog?.open) return;
    cancelRemoteChapterRead();
    QrxNarration.stop();
    QrxJournal.stop();
    const chapter = reader.chapter;
    const ch = book.chapters[chapter];
    const pages = paginate(ch.text, settings.fontSize, ch.title);
    // The anchor may point halfway into the visible page after changing fonts.
    const offset = pageStartOffset(ch.text, pages, reader.page);
    const data = QrxRecall.analyze(book, chapter, offset);
    const modal = dialog = document.createElement('dialog');
    modal.className = 'r-panel theme-' + settings.theme;
    modal.setAttribute('aria-labelledby', 'r-title');
    modal.innerHTML = `<header><div><h2 id="r-title">前情回顾</h2>
      <p>${escapeHTML(book.title)} · 第 ${chapter + 1} 章</p></div>
      <button data-finish autofocus>完成</button></header>
      <nav aria-label="回顾方式"><button data-panel="recap">前情</button><button data-panel="people">人物</button><button data-panel="ask">问书</button></nav>
      <section class="r-scroll"><p class="r-scope">仅查本页之前的本机正文${data.truncated ? ' · 仅最近部分' : ''}${data.skipped ? ' · 跳过 ' + data.skipped + ' 章未缓存内容' : ''}</p>
      <div data-content></div></section>`;
    document.body.append(modal);
    const content = modal.querySelector('[data-content]');
    const onJump = (idx, pos) => {
      if (idx < 0 || idx > chapter || !Number.isFinite(pos) || pos < 0 || (idx === chapter && pos >= offset)) return;
      if (book.chapters[idx]?.text) void jump(book.id, idx, pos);
    };
    function item(row, label = '', query = '') {
      const title = book.chapters[row.chapter].title;
      const line = query ? row.text.split(query).map(escapeHTML).join(`<mark>${escapeHTML(query)}</mark>`) : escapeHTML(row.text);
      return `<button class="r-passage" data-ch="${row.chapter}" data-pos="${row.offset}">
        <small>${label ? '<b>' + label + '</b>' : ''}<span>${escapeHTML(title)}</span>${uiIcon('arrow', 15)}</small>
        <span>${line}</span></button>`;
    }
    const chip = ({name, count}) => `<button data-name="${escapeHTML(name)}">${escapeHTML(name)}<small>${count}</small></button>`;
    // Lines show shared paragraphs only. The browser lays out the nodes so
    // larger text, longer names and small screens never require SVG scaling.
    function network(term, related) {
      if (related.length === 0) return '';
      const visible = related.slice(0,4);
      return `<div class="r-network" role="group" aria-label="同段人物图">
        <strong>${escapeHTML(term)}</strong>
        <div>${visible.map(({name,count}) => `<button data-name="${escapeHTML(name)}">
          <span>${escapeHTML(name)}</span><small>${count} 段</small></button>`).join('')}</div></div>
        ${related.length > 4 ? '<div class="r-chips">' + related.slice(4).map(chip).join('') + '</div>' : ''}
        <p>连线表示同段出现，数字为段落数。点按右侧名字可切换人物。</p>`;
    }
    function people(term = '') {
      const input = content.querySelector('input');
      input.value = term;
      const out = content.querySelector('[data-people]');
      if (!term) {
        out.innerHTML = data.names.length
          ? `<h3>可能的人名</h3><div class="r-chips">${data.names.map(chip).join('')}</div>
            <p>按称呼和对话推测，数字是识别到的段落数。可直接输入人名或其他关键词。</p>`
          : '<p>暂时没识别出人名。试试输入书中的名字或地点。</p>';
        return;
      }
      const res = QrxRecall.analyze(book, chapter, offset, term);
      if (!res.first) {
        out.innerHTML = '<p>回顾范围内没有找到这段文字。试试更短的名字。</p>';
        return;
      }
      const extra = res.hits.slice(1).filter(r => r.chapter !== res.first.chapter || r.offset !== res.first.offset);
      out.innerHTML = `<h3>${escapeHTML(term)} · ${res.count} 段</h3>
        ${network(term, res.related)}
        ${item(res.first, '范围内初见', term)}
        ${res.last.chapter !== res.first.chapter || res.last.offset !== res.first.offset ? item(res.last, '最近一次', term) : ''}
        ${extra.length ? '<h3>更多片段</h3>' + extra.map(r => item(r,'',term)).join('') : ''}`;
    }
    let cleanup;
    function tab(key) {
      cleanup?.();
      cleanup = null;
      modal.querySelectorAll('[data-panel]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.panel === key)));
      modal.querySelector('.r-scroll').scrollTop = 0;
      content.replaceChildren();
      if (key === 'ask') {
        const panel = document.createElement('div');
        content.appendChild(panel);
        cleanup = QrxAsk.mount(panel, {book, chapter, offset, onJump, base:data});
      } else if (key === 'people') {
        content.innerHTML = `<form class="r-find">${uiIcon('search', 19)}<input type="search" aria-label="查找人物或关键词" maxlength="48" placeholder="输入人名或关键词" autocomplete="off"><button>查找</button></form>
          <div data-people></div>`;
        content.querySelector('form').onsubmit = ev => {
          ev.preventDefault();
          const input = content.querySelector('input');
          input.blur();
          people(input.value.trim());
          modal.querySelector('.r-scroll').scrollTop = 0;
        };
        content.querySelector('input').oninput = ev => { if (!ev.target.value) people(); };
        people();
      } else {
        content.innerHTML = data.recap.length
          ? `<div class="r-caption"><h3>上回读到</h3><span>点按原句回看</span></div>${data.recap.map(row => item(row)).join('')}`
          : '<div class="r-empty">' + uiIcon('book', 38) + '<h3>故事刚开始</h3><p>翻过几页再回来，这里会摘出前文的关键句。</p></div>';
      }
    }
    modal.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-finish')) modal.close();
      else if (b.dataset.panel) tab(b.dataset.panel);
      else if (b.dataset.name) {
        people(b.dataset.name);
        modal.querySelector('.r-scroll').scrollTop = 0;
      } else if (b.hasAttribute('data-ch')) onJump(Number(b.dataset.ch), Number(b.dataset.pos));
    };
    modal.addEventListener('close', () => {
      cleanup?.();
      modal.remove();
      if (dialog === modal) { dialog = null; sync(); }
    }, {once:true});
    tab('recap');
    modal.showModal();
  }
  return { menu, journalLinks, sync, open, jump, previewing, pickQuote };
})();
