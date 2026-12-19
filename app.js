const sourceConnection = { busy:false, message:"", error:false };
const STORAGE_KEY = "qingruxu-library-v1";
const SETTINGS_KEY = "qingruxu-settings-v1";
const LIBRARY_DB_NAME = "qingruxu-library-db";
const LIBRARY_DB_VERSION = 3;
const LIBRARY_RECORD_KEY = "library";
const BOOK_ORDER_KEY = "book-order";
const IMPORT_MAX_BYTES = 100 * 1024 * 1024;
const IMPORT_SAMPLE_BYTES = 96 * 1024;
const IMPORT_CHUNK_BYTES = 1024 * 1024;
const BACKUP_FORMAT = "qingruxu-backup";
const BACKUP_VERSION = 1;
const BACKUP_MAX_BYTES = 250 * 1024 * 1024;

const LEGACY_DEMO_IDS = new Set(["sample-spring", "sample-north", "sample-river"]);
function withoutDemoBooks(books) {
  // Identify bundled examples by their original ID and origin, never by title:
  // a user-imported novel with the same title must remain untouched.
  return books.filter(book => !(LEGACY_DEMO_IDS.has(book?.id) && book?.source === "原型示例"));
}

const onlineSearch = { query: "", phase: "idle", results: [], message: "", preview: null, controller: null, task: 0, progress: null, savedId: "", outcomes: [] };

let library = loadLibrary();
let settings = loadSettings();
let view = "shelf";
let reader = { bookId: null, chapter: 0, page: 0, anchorOffset: null, menuOpen: false, transitionDirection: "" };
let toastTimer;
let libraryReady = false;
let libraryReadyPromise = Promise.resolve();
let libraryWriteQueue = Promise.resolve();
let importSession = emptyImportSession();
let shelfAction = emptyShelfAction();
let progressPersistTimer;
let readerClockTimer;
let batteryManager;
let readerBatteryLevel = null;
let readerBatteryCharging = false;
let shelfQuery = "";
let shelfSearchOpen = false;
let backupSession = emptyBackupSession();
const paginationCache = [];
let readerViewportHeight = window.innerHeight;
const remoteReadRequest = { sequence: 0, controller: null };

const app = document.querySelector("#app");
const picker = document.querySelector("#file-picker");
const backupPicker = document.querySelector("#backup-picker");

function loadLibrary() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(saved) ? withoutDemoBooks(saved) : [];
  } catch { return []; }
}

function loadSettings() {
  const defaults = { theme: "bamboo", fontSize: 19, fontFamily: "sans", fontWeight: "strong", lineHeight: "comfortable", pageTurn: "slide", shelfSort: "recent" };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    const next = { ...defaults, ...(saved && typeof saved === "object" ? saved : {}) };
    next.fontSize = clamp(Number(next.fontSize) || defaults.fontSize, 16, 40);
    if (!["recent", "imported", "title"].includes(next.shelfSort)) next.shelfSort = defaults.shelfSort;
    if (!["slide", "cover", "fade"].includes(next.pageTurn)) next.pageTurn = defaults.pageTurn;
    delete next.pageWidth;
    return next;
  }
  catch { return defaults; }
}

function readLibraryFromDatabase(options = {}) { return QrxLibrary.load({ legacyBooks: loadLibrary(), adopt: Boolean(options.adopt) }); }
function saveLibraryToDatabase(books, options = {}) { return QrxLibrary.save(books, options); }
function persistSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); return true; } catch { return false; } }
function persist(options = {}) { return QrxUpgrades.persist(options); }
function hydrateLibrary() { return QrxUpgrades.hydrate(); }


function escapeHTML(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "'":"&#39;", '"': "&quot;" }[char]));
}

function currentBook() { return library.find((book) => book.id === reader.bookId); }
function lastBook() {
  const started = library.filter((book) => book.lastReadAt || book.progress > 0).sort((left, right) => (right.lastReadAt || 0) - (left.lastReadAt || 0));
  return started[0] || library[0];
}

function render() {
  syncReaderViewportHeight();
  const transitionDirection = reader.transitionDirection;
  let content;
  if (view === "reader") content = readerScreen();
  else if (view === "search") content = searchScreen();
  else if (view === "settings") content = settingsScreen();
  else content = shelfScreen();
  app.innerHTML = `${content}${importOverlay()}${shelfActionOverlay()}${backupOverlay()}${QrxUpgrades.notice()}`;
  document.body.classList.toggle("reader-active", view === "reader");
  if (transitionDirection && reader.transitionDirection === transitionDirection) reader.transitionDirection = "";
  bindEvents();
  Qrx38.sync();
  syncReaderStatus();
}

function syncReaderViewportHeight() {
  const browserHeight = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
  let targetHeight = browserHeight;
  if (standalone && window.screen) {
    const portrait = window.matchMedia?.("(orientation: portrait)").matches !== false;
    const screenHeight = portrait ? Math.max(window.screen.width, window.screen.height) : Math.min(window.screen.width, window.screen.height);
    targetHeight = Math.max(targetHeight, screenHeight || 0);
  }
  readerViewportHeight = Math.max(320, Math.round(targetHeight));
  document.documentElement.style.setProperty("--reader-viewport-height", `${readerViewportHeight}px`);
}

function shell(content, active) {
  return `<section class="screen screen-${active}">${content}</section>${tabbar(active)}`;
}

function uiIcon(name, size = 22) {
  const paths = {
    shelf: '<path d="M4 4h5v16H4zM11 4h4v16h-4zM17 5l3-1 3 15-3 1z"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/>',
    settings: '<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="2.5" fill="currentColor" stroke="none"/><circle cx="16" cy="17" r="2.5" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    arrow: '<path d="m9 5 7 7-7 7"/>',
    book: '<path d="M12 6C8 3 4 4 2 5v14c3-1 6-1 10 1 4-2 7-2 10-1V5c-2-1-6-2-10 1Zm0 0v14M5 9l4 1M5 13l4 1M15 10l4-1M15 14l4-1"/>',
    upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>'
  };
  return `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.book}</svg>`;
}

function emptyImportSession() {
  return {
    visible: false,
    phase: "idle",
    file: null,
    encoding: "auto",
    detectedEncoding: "",
    progress: 0,
    message: "",
    detail: "",
    errorCode: "",
    pendingBook: null,
    existingBookId: null,
    title: "",
    author: "",
    chapterCount: 0,
    wordCount: 0,
    preview: "",
    sameTitle: false,
    cleanedPromotionBlocks: 0,
    cleanedPromotionCharacters: 0
  };
}

function emptyBackupSession() {
  return { visible: false, phase: "idle", operation: "", file: null, payload: null, bookCount: 0, bookmarkCount: 0, exportedAt: "", message: "", detail: "" };
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

function encodingName(encoding) {
  return ({ auto: "自动识别", "utf-8": "UTF-8", gb18030: "GB18030 / GBK", big5: "Big5", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" })[encoding] || encoding;
}

function importOverlay() {
  if (!importSession.visible) return "";
  const file = importSession.file;
  const fileLabel = file ? `${escapeHTML(file.name)} · ${formatFileSize(file.size)}` : "";
  const progress = Math.max(0, Math.min(100, Math.round(importSession.progress || 0)));
  const canReparse = file && !["file-type", "file-empty", "file-too-large", "storage"].includes(importSession.errorCode);
  const closeButton = `<button class="import-close" data-import-action="close" aria-label="关闭">×</button>`;

  if (importSession.phase === "choose") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <button class="import-backdrop" data-import-action="close" aria-label="关闭导入面板"></button>
      <section class="import-card import-choose-card"><div class="sheet-grab" aria-hidden="true"></div>${closeButton}
        <span class="import-symbol">＋</span><h2 id="import-title">导入到清如许</h2>
        <p class="subtle">支持 TXT（UTF-8、GB18030 / GBK、UTF-16）。书籍只保存在这台设备，不会移动或删除原文件。</p>
        <button class="primary-button import-main-action" data-import-action="choose-file">从“文件”选择 TXT</button>
        <p class="import-footnote">大文件会显示处理进度；遇到乱码时可更换编码重新解析。</p>
      </section>
    </aside>`;
  }

  if (importSession.phase === "working") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <section class="import-card import-working-card" aria-busy="true"><div class="sheet-grab" aria-hidden="true"></div>
        <span class="import-symbol import-symbol-working">◌</span><h2 id="import-title">正在导入</h2>
        <p class="import-file">${fileLabel}</p>
        <div class="import-progress" aria-label="导入进度 ${progress}%"><span style="width:${progress}%"></span></div>
        <p class="import-stage">${escapeHTML(importSession.message || "正在准备文件")}</p>
        <p class="import-footnote">${escapeHTML(importSession.detail || "文件较大时，请保持页面开启")}</p>
      </section>
    </aside>`;
  }

  if (importSession.phase === "preview") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <button class="import-backdrop" data-import-action="close" aria-label="放弃本次导入"></button>
      <section class="import-card"><div class="sheet-grab" aria-hidden="true"></div>${closeButton}
        <span class="import-symbol">✓</span><h2 id="import-title">检查一下内容</h2>
        <div class="import-metadata-form"><label><span>书名</span><input id="import-book-title" value="${escapeHTML(importSession.title)}" maxlength="80" autocomplete="off" /></label><label><span>作者</span><input id="import-book-author" value="${escapeHTML(importSession.author || "未知作者")}" maxlength="60" autocomplete="off" /></label></div>
        <p class="import-metadata-note">已根据文件名和正文开头自动识别，可在加入书架前修改。</p>
        <div class="import-summary"><span><b>${importSession.chapterCount}</b> 章</span><span><b>${Math.max(1, Math.round(importSession.wordCount / 10000))}</b> 万字</span><span>${encodingName(importSession.detectedEncoding)}</span></div>
        ${importSession.cleanedPromotionBlocks ? `<p class="import-cleaned-note">已自动剔除 ${importSession.cleanedPromotionBlocks} 处站外推广或导流信息；作者话、求票和章节收尾会保留，原始 TXT 不会被修改。</p>` : ""}
        ${importSession.sameTitle ? `<p class="import-notice">书架中已有同名小说；这份内容不同，会作为新副本保存。</p>` : ""}
        <div class="import-preview"><span>正文预览</span><p>${escapeHTML(importSession.preview)}</p></div>
        <div class="import-actions"><button class="secondary-button" data-import-action="reselect">重选文件</button><button class="primary-button" data-import-action="confirm">加入书架</button></div>
      </section>
    </aside>`;
  }

  if (importSession.phase === "duplicate") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <button class="import-backdrop" data-import-action="close" aria-label="关闭"></button>
      <section class="import-card"><div class="sheet-grab" aria-hidden="true"></div>${closeButton}
        <span class="import-symbol">＝</span><h2 id="import-title">书架中已有这本书</h2>
        <p class="subtle">检测到内容完全相同，因此没有重复保存。</p>
        <p class="import-file">${escapeHTML(importSession.title)}</p>
        <div class="import-actions"><button class="secondary-button" data-import-action="close">返回书架</button><button class="primary-button" data-import-action="open-existing">继续阅读已有书籍</button></div>
      </section>
    </aside>`;
  }

  if (importSession.phase === "success") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <button class="import-backdrop" data-import-action="close" aria-label="关闭"></button>
      <section class="import-card"><div class="sheet-grab" aria-hidden="true"></div>${closeButton}
        <span class="import-symbol">✓</span><h2 id="import-title">已加入书架</h2>
        <p class="import-file">${escapeHTML(importSession.title)}</p>
        <p class="subtle">已识别 ${importSession.chapterCount} 章 · ${encodingName(importSession.detectedEncoding)} · 文件仍保留在原来的位置。</p>
        <div class="import-actions"><button class="secondary-button" data-import-action="close">留在书架</button><button class="primary-button" data-import-action="read-imported">立即阅读</button></div>
      </section>
    </aside>`;
  }

  return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="import-title">
    <button class="import-backdrop" data-import-action="close" aria-label="关闭"></button>
    <section class="import-card"><div class="sheet-grab" aria-hidden="true"></div>${closeButton}
      <span class="import-symbol import-symbol-error">!</span><h2 id="import-title">没有导入成功</h2>
      <p class="import-error-message">${escapeHTML(importSession.message || "暂时无法读取这个文件")}</p>
      <p class="subtle">${escapeHTML(importSession.detail || "请重新选择一个 TXT 文件。")}</p>
      ${canReparse ? `<label class="encoding-select"><span>重新按此编码解析</span><select data-import-encoding><option value="auto" ${importSession.encoding === "auto" ? "selected" : ""}>自动识别</option><option value="utf-8" ${importSession.encoding === "utf-8" ? "selected" : ""}>UTF-8</option><option value="gb18030" ${importSession.encoding === "gb18030" ? "selected" : ""}>GB18030 / GBK</option><option value="big5" ${importSession.encoding === "big5" ? "selected" : ""}>Big5（繁体）</option><option value="utf-16le" ${importSession.encoding === "utf-16le" ? "selected" : ""}>UTF-16 LE</option><option value="utf-16be" ${importSession.encoding === "utf-16be" ? "selected" : ""}>UTF-16 BE</option></select></label>` : ""}
      <div class="import-actions ${canReparse ? "" : "single"}"><button class="secondary-button" data-import-action="reselect">重选文件</button>${canReparse ? `<button class="primary-button" data-import-action="retry">重新解析</button>` : ""}</div>
    </section>
  </aside>`;
}

function formatBackupDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function backupOverlay() {
  if (!backupSession.visible) return "";
  const fileLabel = backupSession.file ? `${escapeHTML(backupSession.file.name)} · ${formatFileSize(backupSession.file.size)}` : "";
  const retryAction = backupSession.operation === "export" ? "export" : "choose";
  const retryLabel = backupSession.operation === "export" ? "重新导出" : "重新选择";
  if (backupSession.phase === "working") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="backup-title"><section class="import-card import-working-card" aria-busy="true"><div class="sheet-grab" aria-hidden="true"></div><span class="import-symbol import-symbol-working">◌</span><h2 id="backup-title">${escapeHTML(backupSession.message || "正在读取备份")}</h2><p class="import-file">${fileLabel}</p><p class="import-footnote">${escapeHTML(backupSession.detail || "较大的书架可能需要一些时间")}</p></section></aside>`;
  }
  if (backupSession.phase === "preview") {
    return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="backup-title"><button class="import-backdrop" data-backup-action="close" aria-label="取消恢复"></button><section class="import-card"><div class="sheet-grab" aria-hidden="true"></div><button class="import-close" data-backup-action="close" aria-label="关闭">×</button><span class="import-symbol">✓</span><h2 id="backup-title">确认恢复这份备份？</h2><p class="import-file">${fileLabel}</p><div class="import-summary"><span><b>${backupSession.bookCount}</b> 本书</span><span><b>${backupSession.bookmarkCount}</b> 个书签</span></div><p class="subtle">备份时间：${escapeHTML(formatBackupDate(backupSession.exportedAt))}</p><p class="import-cleaned-note">现有书架不会被清空；相同小说会合并较新的进度和书签，同时恢复阅读外观与排序偏好。</p><div class="import-actions"><button class="secondary-button" data-backup-action="close">取消</button><button class="primary-button" data-backup-action="restore">合并并恢复</button></div></section></aside>`;
  }
  return `<aside class="import-layer" role="dialog" aria-modal="true" aria-labelledby="backup-title"><button class="import-backdrop" data-backup-action="close" aria-label="关闭"></button><section class="import-card"><div class="sheet-grab" aria-hidden="true"></div><button class="import-close" data-backup-action="close" aria-label="关闭">×</button><span class="import-symbol import-symbol-error">!</span><h2 id="backup-title">${backupSession.operation === "export" ? "无法导出这份备份" : "无法恢复这份备份"}</h2><p class="import-error-message">${escapeHTML(backupSession.message || "备份文件格式不正确")}</p><p class="subtle">${escapeHTML(backupSession.detail || "请重新选择由清如许导出的备份文件。")}</p><div class="import-actions"><button class="secondary-button" data-backup-action="close">取消</button><button class="primary-button" data-backup-action="${retryAction}">${retryLabel}</button></div></section></aside>`;
}

function emptyShelfAction() {
  return { visible: false, phase: "menu", bookId: null, title: "", error: "", coverCandidates: [] };
}

function shelfActionOverlay() {
  if (!shelfAction.visible) return "";
  const book = library.find((item) => item.id === shelfAction.bookId);
  const title = book?.title || shelfAction.title;
  if (!title) return "";

  if (["removing", "saving-edit", "matching-cover", "saving-cover"].includes(shelfAction.phase)) {
    const editing = shelfAction.phase === "saving-edit";
    const matching = shelfAction.phase === "matching-cover";
    const savingCover = shelfAction.phase === "saving-cover";
    const heading = editing ? "正在保存书籍信息" : matching ? "正在网上查找封面" : savingCover ? "正在保存封面" : "正在移出书架";
    const detail = editing ? "书名、作者、阅读进度和书签会一起安全保存。" : matching ? "只会发送书名和作者，不会上传小说正文。" : savingCover ? "封面来源和书架信息正在本地保存。" : `《${escapeHTML(title)}》的本地书架记录正在清理。`;
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title"><section class="shelf-action-card shelf-action-working" aria-busy="true"><div class="sheet-grab" aria-hidden="true"></div><span class="import-symbol import-symbol-working">◌</span><h2 id="shelf-action-title">${heading}</h2><p class="subtle">${detail}</p></section></aside>`;
  }

  if (shelfAction.phase === "cleaning") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title"><section class="shelf-action-card shelf-action-working" aria-busy="true"><div class="sheet-grab" aria-hidden="true"></div><span class="import-symbol import-symbol-working">◌</span><h2 id="shelf-action-title">正在清理正文</h2><p class="subtle">只处理高置信度的站外推广与导流；作者话、求票和章节收尾会保留。</p></section></aside>`;
  }

  if (shelfAction.phase === "cover-results") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
      <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="取消选择封面"></button>
      <section class="shelf-action-card cover-match-card"><div class="sheet-grab" aria-hidden="true"></div>
        <p class="shelf-action-kicker">网上匹配封面</p><h2 id="shelf-action-title">选择《${escapeHTML(title)}》的封面</h2>
        <p class="subtle">候选来自 Open Library。请确认书名和作者，避免同名作品配错。</p>
        <div class="cover-candidate-grid">${shelfAction.coverCandidates.map((candidate, index) => `<button data-cover-index="${index}" aria-label="选择 ${escapeHTML(candidate.title)} 的封面"><img src="${onlineCoverUrl(candidate.coverId, "M")}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span><strong>${escapeHTML(candidate.title)}</strong><em>${escapeHTML(candidate.author || "作者未知")}</em></span></button>`).join("")}</div>
        <p class="cover-source-note">封面数据来源：Open Library</p>
        <div class="shelf-action-buttons"><button class="secondary-button" data-shelf-action="close">取消</button><button class="clean-button" data-shelf-action="match-cover">重新查找</button></div>
      </section>
    </aside>`;
  }

  if (shelfAction.phase === "cover-error") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
      <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="关闭"></button>
      <section class="shelf-action-card"><div class="sheet-grab" aria-hidden="true"></div>
        <p class="shelf-action-kicker">网上匹配封面</p><h2 id="shelf-action-title">${escapeHTML(shelfAction.error || "暂时没有找到合适封面")}</h2>
        <p class="subtle">可以重新联网查找，也可以直接生成一张不依赖外部图片的清如许专属封面。</p>
        <div class="shelf-action-buttons"><button class="secondary-button" data-shelf-action="match-cover">重新查找</button><button class="clean-button" data-shelf-action="generate-cover">生成专属封面</button></div>
      </section>
    </aside>`;
  }

  if (shelfAction.phase === "confirm") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
      <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="取消"></button>
      <section class="shelf-action-card"><div class="sheet-grab" aria-hidden="true"></div>
        <h2 id="shelf-action-title">移出《${escapeHTML(title)}》？</h2>
        <p class="subtle">会移除清如许里的正文副本和阅读进度，但不会删除“文件”里的原始 TXT。</p>
        ${shelfAction.error ? `<p class="shelf-action-error">${escapeHTML(shelfAction.error)}</p>` : ""}
        <div class="shelf-action-buttons"><button class="secondary-button" data-shelf-action="close">取消</button><button class="danger-button" data-shelf-action="remove">移出书架</button></div>
      </section>
    </aside>`;
  }

  if (shelfAction.phase === "edit") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
      <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="取消编辑"></button>
      <section class="shelf-action-card"><div class="sheet-grab" aria-hidden="true"></div>
        <p class="shelf-action-kicker">编辑书籍信息</p><h2 id="shelf-action-title">整理书架显示</h2>
        <p class="subtle">只修改清如许里的名称和作者，不改原始 TXT、正文、进度或书签。</p>
        <form class="shelf-edit-form" id="shelf-edit-form">
          <label><span>书名</span><input id="shelf-edit-title" value="${escapeHTML(book.title)}" maxlength="80" autocomplete="off" required /></label>
          <label><span>作者</span><input id="shelf-edit-author" value="${escapeHTML(book.author || "未知作者")}" maxlength="60" autocomplete="off" /></label>
          ${shelfAction.error ? `<p class="shelf-action-error">${escapeHTML(shelfAction.error)}</p>` : ""}
          <div class="shelf-action-buttons"><button class="secondary-button" type="button" data-shelf-action="close">取消</button><button class="clean-button" type="submit">保存修改</button></div>
        </form>
      </section>
    </aside>`;
  }

  if (shelfAction.phase === "clean-confirm") {
    return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
      <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="取消"></button>
      <section class="shelf-action-card"><div class="sheet-grab" aria-hidden="true"></div>
        <h2 id="shelf-action-title">清理《${escapeHTML(title)}》？</h2>
        <p class="subtle">会移除站名、网址和明确导流语，并尽量保留同一行前面的正文；作者话、求票及“本章完 / 下一章”会保留。</p>
        ${shelfAction.error ? `<p class="shelf-action-error">${escapeHTML(shelfAction.error)}</p>` : ""}
        <div class="shelf-action-buttons"><button class="secondary-button" data-shelf-action="close">取消</button><button class="clean-button" data-shelf-action="clean">开始清理</button></div>
      </section>
    </aside>`;
  }

  return `<aside class="shelf-action-layer" role="dialog" aria-modal="true" aria-labelledby="shelf-action-title">
    <button class="shelf-action-backdrop" data-shelf-action="close" aria-label="关闭"></button>
    <section class="shelf-action-card"><div class="sheet-grab" aria-hidden="true"></div>
      <p class="shelf-action-kicker">书架管理</p><h2 id="shelf-action-title">${escapeHTML(title)}</h2>
      <p class="subtle">可修改书架显示、清理站外推广与导流，或将这本书移出书架；原始 TXT 不会受到影响。</p>
      ${isOnlineBook(book) ? `<button class="shelf-edit-option" data-check-updates="${escapeHTML(book.id)}"><span>↻</span>检查新章节</button>` : ""}
      <button class="shelf-edit-option" data-shelf-action="edit"><span>✎</span>编辑书名与作者</button>
      <button class="shelf-cover-option" data-shelf-action="match-cover"><span>▧</span>网上匹配封面</button>
      <button class="shelf-generate-option" data-shelf-action="generate-cover"><span>◇</span>${book.coverStyle ? "换一款专属封面" : "生成专属封面"}</button>
      ${book.coverId || book.coverStyle ? `<button class="shelf-cover-reset" data-shelf-action="remove-cover">恢复普通文字封面</button>` : ""}
      <button class="shelf-clean-option" data-shelf-action="confirm-clean"><span>✦</span>清理推广与导流</button>
      <button class="shelf-remove-option" data-shelf-action="confirm-remove"><span>−</span>移出书架</button>
      <button class="secondary-button shelf-action-cancel" data-shelf-action="close">取消</button>
    </section>
  </aside>`;
}

function tabbar(active) {
  return `<nav class="tabbar" aria-label="主导航">
    <button class="tab ${active === "shelf" ? "active" : ""}" data-nav="shelf" aria-current="${active === "shelf" ? "page" : "false"}">${uiIcon("shelf")}<span>书架</span></button>
    <button class="tab ${active === "search" ? "active" : ""}" data-nav="search" aria-current="${active === "search" ? "page" : "false"}">${uiIcon("search")}<span>找书</span></button>
    <button class="tab ${active === "settings" ? "active" : ""}" data-nav="settings" aria-current="${active === "settings" ? "page" : "false"}">${uiIcon("settings")}<span>我的</span></button>
  </nav>`;
}

function normalizeShelfText(value) {
  return String(value || "").trim().toLocaleLowerCase("zh-CN").replace(/\s+/g, "");
}

function shelfSearchText(book) {
  return normalizeShelfText([book?.title, book?.author, book?.source, book?.fileName].filter(Boolean).join(" "));
}

function shelfBooksInDisplayOrder(books = library) {
  const originalIndex = new Map(library.map((book, index) => [book.id, index]));
  const timestamp = (value) => Number(value) || 0;
  const readingTimestamp = (book) => timestamp(book.lastReadAt) || timestamp(book.importedAt);
  const fallbackOrder = (left, right) => (originalIndex.get(left.id) || 0) - (originalIndex.get(right.id) || 0);
  return [...books].sort((left, right) => {
    if (settings.shelfSort === "imported") {
      const importedDifference = timestamp(right.importedAt) - timestamp(left.importedAt);
      return importedDifference || fallbackOrder(left, right);
    }
    if (settings.shelfSort === "title") {
      return String(left.title || "").localeCompare(String(right.title || ""), "zh-Hans-CN", { numeric: true, sensitivity: "base" }) || fallbackOrder(left, right);
    }
    const readDifference = readingTimestamp(right) - readingTimestamp(left);
    return readDifference || fallbackOrder(left, right);
  });
}

function bookReadingStatus(book) {
  if (isOnlineBook(book)) return `已缓存 ${book.chapters.filter(chapter => chapter.text.trim()).length}/${book.chapters.length} 章`;
  if (book.progress >= 1) return '已读完';
  if (!book.lastReadAt && !book.progress) return '';
  return `已读 ${Math.min(99,Math.round((book.progress || 0)*100))}%`;
}

function onlineCoverUrl(coverId, size = "M") {
  const id = Math.max(0, Math.trunc(Number(coverId) || 0));
  return id ? `https://covers.openlibrary.org/b/id/${id}-${size}.jpg?default=false` : "";
}

const generatedCoverThemes = [
  ["#9FB8A7", "#BED0C2", "#244737"],
  ["#A2B6C0", "#CCDAE0", "#2A4656"],
  ["#C4B5A7", "#DFD2C4", "#5A4539"],
  ["#B6ACBB", "#DCD3DF", "#4D405C"],
  ["#BAB89C", "#D9D8BF", "#4B4B32"],
  ["#A3BCB4", "#C8DCD2", "#284D42"]
];

function generatedCoverIndex(book) {
  if (Number.isFinite(Number(book?.coverStyle)) && Number(book.coverStyle) > 0) return (Math.trunc(Number(book.coverStyle)) - 1) % generatedCoverThemes.length;
  let hash = 0;
  for (const character of `${book?.title || ""}${book?.author || ""}`) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return hash % generatedCoverThemes.length;
}

// Small woodcut landscapes use the same stable palette as the title slip.
function landscape(theme) {
  const pine = '<path d="M-1 1 0-51 2 1M0-56-6-41-2-43-10-31-3-34-14-19-4-23-16-8 0-15 16-8 5-23 14-19 3-34 10-31 2-43 6-41Z"/>';
  if (theme === 2 || theme === 4) {
    return `<svg class="woodcut" viewBox="0 0 180 270" preserveAspectRatio="none" fill="currentColor" aria-hidden="true">
      <circle cx="58" cy="112" r="38" fill="var(--sun)" opacity=".92"/>
      <path opacity=".21" d="M0 112 19 98 50 152 78 135 118 172 144 150 180 175V270H0Z"/>
      <path opacity=".43" d="M0 200 52 162 85 176 127 149 163 174 180 157V270H0Z"/>
      <path opacity=".75" d="m0 156 26 17 17-2 23 20 56 19 58-11v71H0Z"/>
      <path d="M0 38Q61 56 80 83 56 57 0 45ZM0 51Q40 29 57 23L0 57ZM25 45Q40 66 65 71 40 61 30 44Z"/>
      ${[[35,36],[42,29],[56,24],[49,32],[68,67],[73,74],[40,61],[55,53],[47,54],[29,55],[27,43],[20,68],[18,37],[80,86]].map(([x,y],i)=>`<ellipse cx="${x}" cy="${y}" rx="${i%3+3}" ry="2" transform="rotate(${i*47} ${x} ${y})"/>`).join('')}
      <path d="M0 245 46 229 65 232 94 218 140 217 180 198V270H0Z"/>
      <g transform="translate(45 234) scale(.89)">${pine}</g><g transform="translate(20 241) scale(1.55)">${pine}</g><g transform="translate(61 237) scale(.53)">${pine}</g>
    </svg>`;
  }
  const shore = [
    '<path d="M0 195q20-2 42 10l18 4 15 7-26-1 42 5-91 6Z"/><g transform="translate(31 201) scale(.81)">' + pine + '</g><g transform="translate(46 208) scale(.54)">' + pine + '</g><path d="M111 238q24 3 41-3l-9 6-24 1zm18-4 2-14 1 14z"/>',
    '<path d="m0 226 28-11 33-3 29-10 43-5 27-12 20-8v93H0Z"/><path d="M68 212v-28h14v25m-8-40 2-12 2 12 9 5-8 2v3l12 5-16 3-16-3 12-5v-3l-8-2zm-9 22 9-3 12 3 6 1-15 3-17-2Z"/>',
    '<path d="m0 171 13 4 12 17 13 2 5 13 8 2 6 16 34 9 24 4 65 5v27H0Z"/><g transform="translate(23 198) scale(1.25)">' + pine + '</g><g transform="translate(42 214) scale(.7)">' + pine + '</g>'
  ][theme % 3];
  return `<svg class="woodcut" viewBox="0 0 180 270" preserveAspectRatio="none" fill="currentColor" aria-hidden="true">
    <circle cx="${theme%2 ? 50 : 63}" cy="${theme%2 ? 84 : 110}" r="19" fill="var(--sun)"/>
    <path opacity=".2" d="M0 150 14 124 24 132 44 117 59 140 70 132 104 164 122 122 131 127 151 104 172 137 180 126V188H0Z"/>
    <path opacity=".37" d="M0 111 12 122 20 143 43 155 56 150 76 170 105 161 114 147 122 151 141 135 158 145 180 132V176L106 181 58 174 0 190Z"/>
    <path opacity=".59" d="m0 146 18 7 21 15 19 2 22 9 20 3-100 4zm180 2-23 5-16 11-26 10-11 7-28 6 104 4z"/>
    <path opacity=".46" fill="none" stroke="currentColor" stroke-width=".85" d="M6 193h64m26 2h54m-109 4h51m-28 7h49m-32 12h99M12 231h51m42 15h49"/>
    <path transform="translate(0 ${theme%2 ? -18 : 0})" d="M35 66q5-2 9 2 2-5 9-6-6 3-9 9-3-4-9-5m20-9q5-2 7 1 2-4 7-4-5 2-7 7-2-3-7-4"/>
    ${shore}
  </svg>`;
}

function bookCoverMarkup(book, className = "") {
  const coverUrl = onlineCoverUrl(book?.coverId, "M");
  const theme = generatedCoverIndex(book);
  const colors = generatedCoverThemes[theme];
  const style = !coverUrl ? ` style="--cover-deep:${colors[0]};--cover-mid:${colors[1]};--cover-light:${colors[2]}"` : "";
  const author = coverSearchAuthor(book);
  const longTitle = Array.from(String(book?.title || "")).length > 8;
  return `<span class="cover binding-${theme} ${className} ${coverUrl ? "has-image" : "generated-cover"} ${longTitle ? "cover-title-long" : ""}" aria-hidden="true"${style}>${!coverUrl && !className ? landscape(theme) : ""}<span class="cover-spine"></span><span class="cover-title">${escapeHTML(book?.title || "未命名小说")}</span>${!coverUrl && author ? `<span class="cover-author">${escapeHTML(author)} 著</span>` : ""}<span class="cover-ornament">清</span>${coverUrl ? `<img src="${coverUrl}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}</span>`;
}


function shelfScreen() {
  const book = lastBook();
  const progress = book?.progress >= 1 ? 100 : Math.min(99, Math.round((book?.progress || 0) * 100));
  const currentChapter = book?.chapters?.[Math.max(0, Math.min(book?.readingPosition?.chapter || 0, (book?.chapters?.length || 1) - 1))]?.title || "";
  const continueReading = book && (book.lastReadAt || book.progress > 0) ? `<button class="now-reading" data-open-book="${escapeHTML(book.id)}" aria-label="继续阅读《${escapeHTML(book.title)}》">
    <span class="ribbon" aria-hidden="true"></span><span class="now-copy"><strong class="now-title">${escapeHTML(book.title)}</strong><span class="now-meta"><span class="now-chapter">${escapeHTML(currentChapter)}</span><span class="now-percent">${progress}%</span></span></span><span class="resume">继续读 ${uiIcon("arrow",16)}</span>
  </button>` : "";
  const normalizedQuery = normalizeShelfText(shelfQuery);
  const books = shelfBooksInDisplayOrder();
  const matchedBooks = books.filter(item => !normalizedQuery || shelfSearchText(item).includes(normalizedQuery));
  const shelfControls = library.length ? `<div class="shelf-controls">
    <div class="shelf-search" id="shelf-filter" ${shelfSearchOpen || normalizedQuery ? "" : "hidden"}>${uiIcon("search",19)}<input id="shelf-query" value="${escapeHTML(shelfQuery)}" placeholder="搜索书架中的书" autocomplete="off" aria-label="搜索本地书架" /><button id="shelf-query-clear" type="button" data-shelf-control="clear-search" aria-label="清除搜索" ${normalizedQuery ? "" : "hidden"}>×</button></div>
    <div class="library-line"><h2>藏书 <span>${library.length}</span></h2><details class="sort-options"><summary>${({recent:"最近阅读", imported:"最近加入", title:"按书名"})[settings.shelfSort]} <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" stroke="currentColor" fill="none" stroke-width="1.6"/></svg></summary>
    <div class="shelf-sort-row" aria-label="书架排序"><button class="${settings.shelfSort === "recent" ? "active" : ""}" data-shelf-sort="recent" aria-pressed="${settings.shelfSort === "recent"}">最近阅读</button><button class="${settings.shelfSort === "imported" ? "active" : ""}" data-shelf-sort="imported" aria-pressed="${settings.shelfSort === "imported"}">最近加入</button><button class="${settings.shelfSort === "title" ? "active" : ""}" data-shelf-sort="title" aria-pressed="${settings.shelfSort === "title"}">按书名</button></div></details></div>
    <p class="shelf-search-result" id="shelf-search-result" ${normalizedQuery ? "" : "hidden"}>找到 ${matchedBooks.length} 本</p>
  </div>` : "";
  return shell(`
    <header class="topbar"><h1 class="wordmark">清如许</h1><div class="shelf-actions">${library.length ? `<button aria-label="搜索书架" data-filter-toggle aria-expanded="${Boolean(shelfSearchOpen || normalizedQuery)}" aria-controls="shelf-filter">${uiIcon('search',22)}</button>` : ''}<button class="text-button" data-action="import" aria-label="导入小说">${uiIcon('plus',19)}导入</button></div></header>

    ${continueReading}${shelfControls}
    ${library.length ? `<div class="shelf-grid" id="shelf-grid">${books.map(item => bookCard(item, normalizedQuery && !shelfSearchText(item).includes(normalizedQuery))).join("")}</div><p class="shelf-footnote">长按书封管理藏书</p><section class="shelf-filter-empty" id="shelf-filter-empty" ${matchedBooks.length ? "hidden" : ""}>${uiIcon("search",28)}<strong>没有找到这本书</strong><p>试试其他书名或作者。</p><button class="secondary-button" data-shelf-control="clear-search">查看全部</button></section>` : emptyShelf()}
  `, "shelf");
}


function bookCard(book, hidden = false) {
  const label = bookReadingStatus(book);
  return `<button class="book-card" data-open-book="${escapeHTML(book.id)}" data-shelf-book data-shelf-search="${escapeHTML(shelfSearchText(book))}" aria-label="打开《${escapeHTML(book.title)}》，长按可管理" ${hidden ? "hidden" : ""}>${bookCoverMarkup(book)}<span class="book-title">${escapeHTML(book.title)}</span><span class="book-author">${escapeHTML(book.author)}</span><span class="book-reading"><span class="book-reading-label">${escapeHTML(label)}</span></span></button>`;
}

function filterShelfBooks(query) {
  const normalizedQuery = normalizeShelfText(query);
  const cards = [...document.querySelectorAll("[data-shelf-book]")];
  let matched = 0;
  cards.forEach((card) => {
    const matches = !normalizedQuery || String(card.dataset.shelfSearch || "").includes(normalizedQuery);
    card.hidden = !matches;
    if (matches) matched += 1;
  });
  const result = document.querySelector("#shelf-search-result");
  if (result) {
    result.hidden = !normalizedQuery;
    result.textContent = `找到 ${matched} 本`;
  }
  const empty = document.querySelector("#shelf-filter-empty");
  if (empty) empty.hidden = matched > 0;
  const clear = document.querySelector("#shelf-query-clear");
  if (clear) clear.hidden = !normalizedQuery;
}

function clearShelfSearch() {
  shelfQuery = "";
  const input = document.querySelector("#shelf-query");
  if (input) input.value = "";
  filterShelfBooks("");
  input?.focus();
}

function emptyShelf() {
  return `<section class="empty-state shelf-empty"><div class="empty-book-art" aria-hidden="true"><span class="empty-spine spine-one"></span><span class="empty-spine spine-two"></span><span class="empty-spine spine-three"></span></div><h2>导入你的第一本小说</h2><p>选择 TXT 文件，正文、书签和进度<br>保存在这台设备。</p><button class="primary-button" data-action="import">${uiIcon("plus",18)}导入小说</button><button class="empty-find" data-nav="search">在线找书</button></section>`;
}


function searchScreen() {
  if (QrxSources.configuration().restoring) return shell('<p class="online-status" role="status">正在读取本机连接…</p>',"search");
  if (!QrxSources.available) return shell(`<header class="topbar"><h1 class="wordmark">找书</h1><button class="text-button" data-action="import">导入</button></header><div class="search-idle">${uiIcon("book",46)}<h2>连接私人书源</h2><p>在这台设备上保存密钥后，<br>下次打开就能直接找书。</p><button class="primary-button" data-nav="settings">去连接</button></div>`, "search");
  const busy = ["searching", "previewing", "downloading", "saving"].includes(onlineSearch.phase);
  const preview = onlineSearch.preview;
  const progress = onlineSearch.progress;
  let status = "";
  if (onlineSearch.phase === "searching") {
    const pending = onlineSearch.total - onlineSearch.outcomes.length;
    const label = pending ? `还有 ${pending} 个渠道正在查询` : onlineSearch.slow ? "后台可能正在唤醒，请稍候…" : "正在查询免费渠道…";
    status = `<div class="search-pending"><span role="status">${label}</span><button class="text-button" data-online-action="cancel">停止</button></div>`;
  }
  if (onlineSearch.phase === "previewing") status = '<p class="online-status" role="status">正在读取目录与正文预览…</p>';
  if (onlineSearch.phase === "results" && !onlineSearch.results.length) status = `<p class="online-status">${onlineSearch.outcomes.some(o => o.status === "ok") ? "已接入的免费渠道暂无匹配作品；这不代表全网没有这本书。你仍可导入自己的 TXT。" : "免费渠道暂未返回有效结果，请查看连接详情；这不表示没有这本书。"}</p>`;
  if (onlineSearch.phase === "error") status = `<p class="online-error" role="alert">${escapeHTML(onlineSearch.message)}</p>${onlineSearch.auth ? '<button class="secondary-button" data-nav="settings">检查私人书源</button>' : '<button class="secondary-button" data-retry-query>重新搜索</button>'}`;
  if (onlineSearch.phase === "idle") status = `<div class="search-idle">${uiIcon("book",46)}<h2>想读哪一本？</h2><p>输入书名或作者，<br>找到后再选择阅读来源。</p></div>`;
  if (onlineSearch.phase === "success") status = `<div class="online-status" role="status">${isOnlineBook(library.find(book => book.id === onlineSearch.savedId)) ? "目录和首章已保存，后续章节阅读时联网加载。" : "正文已保存到这台设备。"}<button class="primary-button" data-open-book="${escapeHTML(onlineSearch.savedId)}">开始阅读</button></div>`;
  if (onlineSearch.phase === "cancelled") status = '<p class="online-status">已停止请求。</p>';
  return shell(`
    <header class="topbar"><h1 class="wordmark">找书</h1><button class="text-button" data-action="import">${uiIcon("upload",17)}导入</button></header>

    <form class="search-box" id="search-form">${uiIcon("search",20)}<input id="book-query" placeholder="输入书名或作者" aria-label="搜索书名或作者" value="${escapeHTML(onlineSearch.query)}" maxlength="100" autocomplete="off" enterkeyhint="search" ${busy ? "disabled" : ""} /><button aria-label="搜索" ${busy ? "disabled" : ""}>搜索</button></form>
    ${status}
    ${onlineSearch.outcomes.length && onlineSearch.phase !== "searching" ? `<div class="search-results-caption"><span>${groupOnlineResults(onlineSearch.results).length} 部作品</span><details class="source-outcomes"><summary>${onlineSearch.outcomes.filter(o=>o.status==="ok").length} / ${onlineSearch.outcomes.length} 个渠道可用</summary>${onlineSearch.outcomes.map(o => `<p class="${o.status === "ok" ? "online-status" : "online-error"}"><strong>${escapeHTML(o.name)}</strong> · ${o.status === "ok" ? `匹配 ${o.results.length} 项` : escapeHTML(o.error)}</p>`).join("")}</details></div>` : ""}
    ${busy && onlineSearch.phase !== "searching" && onlineSearch.phase !== "saving" ? '<button class="secondary-button" data-online-action="cancel">取消</button>' : ""}
    ${preview ? `<article class="online-preview"><span class="source-tag">正文预览 · ${escapeHTML(preview.sourceName)}</span><h2>${escapeHTML(preview.title)}</h2><p class="subtle">${escapeHTML(preview.author)} · ${preview.chapterCount ? `${preview.chapterCount} 条目录` : "单篇作品"}</p><p class="online-preview-text">${escapeHTML(preview.first.text.slice(0, 420))}${preview.first.text.length > 420 ? "…" : ""}</p><details class="source-information"><summary>来源与版本说明</summary><p class="source-credit">${escapeHTML(preview.sourceNotice || "来源说明见原文页面")}</p><a href="${escapeHTML(safeSourceUrl(preview.sourceUrl))}" target="_blank" rel="noopener noreferrer">查看原站</a></details><p class="cache-note">${preview.readingMode === "online" ? "先保存首章，其他章节随读缓存。" : "下载成功后，可以离线阅读。"}</p>${onlineSearch.phase === "downloading" ? `<p id="online-progress" class="online-status" role="status">${progress ? `已获取 ${progress.done} 章 · ${escapeHTML(progress.title)}` : "正在准备下载…"}</p>` : ""}${onlineSearch.phase === "saving" ? '<p role="status">正在保存…</p>' : ""}<button class="primary-button" data-online-action="download" ${busy ? "disabled" : ""}>放入书架 ${uiIcon("plus",17)}</button></article>` : ""}
    <div class="result-list" id="result-list">${groupOnlineResults(onlineSearch.results, onlineSearch.query).map(group => resultGroupCard(group, busy && onlineSearch.phase !== "searching")).join("")}</div>
    <details class="source-information search-source-note"><summary>关于书源</summary><p>自动查询已接入的免费渠道，不是全网检索。同名不同作者分别展示。第三方转载来源的授权未核实；免费不等于已获版权授权。可在预览中查看来源、版本和读取范围。</p></details>
  `, "search");
}

function groupOnlineResults(items, query = "") {
  const normalize = value => String(value || "").normalize("NFKC").replace(/[\s\p{P}]/gu, "").toLowerCase();
  const groups = new Map(), seen = new Set();
  items.forEach((item, index) => {
    const identity = `${item.sourceId}/${item.id}`; if (seen.has(identity)) return; seen.add(identity);
    const author = normalize(item.author), uncertain = !author || /未知|不详|待|作者见/.test(author);
    const key = `${normalize(item.title)}|${author}${uncertain ? `|${identity}` : ""}`;
    if (!groups.has(key)) groups.set(key, { title: item.title, author: item.author, channels: [] });
    groups.get(key).channels.push({ item, index });
  });
  return [...groups.values()].sort((a, b) => Number(normalize(b.title) === normalize(query)) - Number(normalize(a.title) === normalize(query)));
}
function resultGroupCard(group, busy) {
  return `<article class="book-result-group"><div class="book-result-heading">${bookCoverMarkup(group)}<div><h2>${escapeHTML(group.title)}</h2><p class="result-meta">${escapeHTML(group.author)}</p></div></div><div class="book-result-channels">${group.channels.map(({item,index}) => `<div class="book-result-channel"><div><strong>${escapeHTML(item.sourceName)}</strong><small>${escapeHTML(item.accessLabel || "免费渠道 · 正文待核验")}</small></div><button class="add-button" data-online-preview="${index}" ${busy ? "disabled" : ""}>预览 ${uiIcon("arrow",13)}</button></div>`).join("")}</div></article>`;
}


function privateSourceCard() {
  const config = QrxSources.configuration();
  if (config.restoring) return '<p role="status">正在读取本机连接…</p>';
  const expanded = !config.configured || sourceConnection.busy || sourceConnection.message;
  return `<article class="settings-card private-source-card"><details class="connection-details" ${expanded ? "open" : ""}><summary><span class="setting-symbol" aria-hidden="true">${uiIcon("book",21)}</span><span><strong>私人书源</strong><small>${config.configured ? "已保存 · 找书时自动使用" : "连接后可在线找书"}</small></span><span class="disclosure-chevron" aria-hidden="true">⌄</span></summary><div class="connection-body"><p>${config.configured ? "可以直接找书，只有更换密钥时才需要重新输入。" : "首次连接请在常用的主屏幕 App 内保存一次。"}</p><span class="source-endpoint">${escapeHTML(config.url)}</span>${config.configured ? '<button class="secondary-button" data-test-source>测试已保存的连接</button><details class="change-key"><summary>更换密钥</summary>' : ""}<form id="source-connect-form"><label for="source-private-key">访问密钥</label><input id="source-private-key" type="password" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" maxlength="256" placeholder="${config.configured ? "粘贴新密钥" : "粘贴 Render 的 QRX_API_TOKEN"}" ${sourceConnection.busy ? "disabled" : ""} /><p class="source-key-note">仅保存在此设备，不随书架备份导出。请勿分享密钥或截图。</p><button class="primary-button" ${sourceConnection.busy ? "disabled" : ""}>${sourceConnection.busy ? "正在连接…" : config.configured ? "验证并更换" : "连接并保存"}</button></form>${config.configured ? "</details>" : ""}${sourceConnection.message ? `<p class="${sourceConnection.error ? "online-error" : "online-status"}" role="status">${escapeHTML(sourceConnection.message)}</p>` : ""}${config.configured ? '<div class="source-link-actions"><button class="text-button" data-nav="search">去找书</button><button class="text-button" data-forget-source>清除此设备密钥</button></div>' : ""}<details class="source-information"><summary>密钥在哪里？</summary><p>在 Render 的 Environment 页面复制 QRX_API_TOKEN 的值。免费后台休眠后，首次连接可能需要约一分钟。清除此设备密钥不会删除书籍，也不会撤销后台密钥；如需撤销，请到 Render 更换密钥。</p></details></div></details></article>`;
}


async function connectPrivateSource(testSaved = false) {
  if (sourceConnection.busy) return;
  const input = document.querySelector('#source-private-key');
  const value = testSaved ? '' : input?.value || '';
  if (!testSaved && !value.trim()) { input?.focus(); return; }
  if (input) input.value = '';
  sourceConnection.busy = true; sourceConnection.error = false;
  sourceConnection.message = '正在验证连接；免费后台可能正在唤醒，请稍等。'; render();
  try { const result = await QrxSources.connect(value); if (!testSaved) resetSearch(); sourceConnection.message = `连接成功，已接入 ${result.count} 个免费渠道。`; }
  catch (error) { sourceConnection.error = true; sourceConnection.message = error?.message || '连接没有成功，请稍后重试'; }
  finally { sourceConnection.busy = false; render(); }
}
function resetSearch() {
  onlineSearch.controller?.abort();
  onlineSearch.task++;
  Object.assign(onlineSearch, {query:'',phase:'idle',results:[],outcomes:[],preview:null,savedId:'',message:''});
}
async function forgetPrivateSource() {
  if (sourceConnection.busy) return;
  sourceConnection.busy = true;
  resetSearch();
  cancelRemoteChapterRead();
  try { await QrxSources.forget(); sourceConnection.error = false; sourceConnection.message = '密钥已清除。书籍、书签和进度已保留。'; }
  catch { sourceConnection.error = true; sourceConnection.message = '浏览器暂时无法清除密钥，请稍后重试。'; }
  sourceConnection.busy = false;
  render();
}

function settingsScreen() {
  const themeName = { bamboo: "竹影绿", paper: "纸本白", night: "松烟夜" }[settings.theme];
  return shell(`
    <header class="topbar"><h1 class="wordmark">我的</h1></header>

    <p class="privacy-note">书架和阅读记录，只留在这台设备。</p>
    ${Qrx38.journalLinks()}
    <div class="settings-group">
      <section class="settings-section" aria-labelledby="reading-preferences"><h2 id="reading-preferences">阅读偏好</h2><div class="settings-stack">
        <article class="settings-card theme-card"><div class="setting-heading"><span class="setting-symbol" aria-hidden="true">${uiIcon("book",21)}</span><div><h3>阅读主题</h3><p>当前：${themeName}</p></div></div><div class="theme-options"><button class="theme-choice ${settings.theme === "bamboo" ? "selected" : ""}" data-theme="bamboo" aria-label="竹影绿" aria-pressed="${settings.theme === "bamboo"}"><span>竹影绿</span></button><button class="theme-choice ${settings.theme === "paper" ? "selected" : ""}" data-theme="paper" aria-label="纸本白" aria-pressed="${settings.theme === "paper"}"><span>纸本白</span></button><button class="theme-choice ${settings.theme === "night" ? "selected" : ""}" data-theme="night" aria-label="松烟夜" aria-pressed="${settings.theme === "night"}"><span>松烟夜</span></button></div></article>

      </div></section>
      <section class="settings-section" aria-labelledby="local-library"><h2 id="local-library">本机书架</h2><div class="settings-stack">
        <article class="settings-card import-settings"><div class="setting-heading"><span class="setting-symbol" aria-hidden="true">${uiIcon("upload",21)}</span><div><h3>导入小说</h3><p>支持多种中文编码的 TXT，原文件不会改动。</p></div></div><button class="secondary-button" data-action="import">导入 TXT</button></article>
        <article class="settings-card backup-card"><div class="setting-heading"><span class="setting-symbol" aria-hidden="true">${uiIcon("shelf",21)}</span><div><h3>书架备份</h3><p>保存小说、进度、书签、阅读手记和阅读设置。</p></div></div><span class="backup-summary">当前 ${library.length} 本书；恢复时保留现有书架。</span><div class="backup-actions"><button class="secondary-button" data-backup-action="choose">恢复备份</button><button class="primary-button" data-backup-action="export">导出备份</button></div></article>
      </div></section>
      <section class="settings-section" aria-labelledby="source-settings"><h2 id="source-settings">书源与连接</h2>${privateSourceCard()}</section>
      <article class="settings-card about-edition"><h3>清如许 v38.0</h3></article>
    </div>
  `, "settings");
}


function readerScreen() {
  const book = currentBook();
  if (!book) { view = "shelf"; return shelfScreen(); }
  const chapter = book.chapters[reader.chapter] || book.chapters[0];
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  reader.page = Math.max(0, Math.min(reader.page, pages.length - 1));
  const progress = Math.round(calculateReadingProgress(book, reader.chapter, reader.page, pages) * 100);
  const fontFamily = settings.fontFamily === "song" ? "Songti SC, STSong, serif" : "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif";
  const fontWeight = settings.fontWeight === "regular" ? 520 : 650;
  const lineHeight = ({ compact: 1.72, comfortable: 1.9, relaxed: 2.08 })[settings.lineHeight] || 1.9;
  const bookmarks = getBookBookmarks(book);
  const currentOffset = currentReaderOffset(book, pages);
  const isBookmarked = bookmarks.some((bookmark) => bookmarkMatchesCurrentPosition(book, bookmark, currentOffset));
  const bookmarkLabel = isBookmarked ? "取消书签" : "添加书签";
  const transitionClass = reader.transitionDirection ? `page-turn-${settings.pageTurn}-${reader.transitionDirection}` : "";
  return `<section data-book-id="${escapeHTML(book.id)}" class="reader theme-${settings.theme} ${reader.menuOpen ? "menu-open" : ""}" style="--reader-font-size:${settings.fontSize}px;--reader-font-family:${fontFamily};--reader-font-weight:${fontWeight};--reader-line-height:${lineHeight}">
    <header class="reader-header"><button class="icon-button" data-reader-action="back" aria-label="返回书架">‹</button><span class="reader-chapter-label">${escapeHTML(chapter.title)}</span>${readerStatusMarkup()}</header>
    <div class="reader-top-menu ${reader.menuOpen ? "open" : ""}">${Qrx38.menu()}<button class="reader-bookmark-action ${isBookmarked ? "active" : ""}" data-reader-action="toggle-bookmark"><span aria-hidden="true">${isBookmarked ? "◆" : "◇"}</span><strong>${bookmarkLabel}</strong>${bookmarks.length ? `<em>${bookmarks.length}</em>` : ""}</button></div>
    <div class="reader-menu ${reader.menuOpen ? "open" : ""}" id="reader-menu">
      <div class="reader-settings ${reader.settingsOpen ? "open" : ""}">
        <div class="reader-settings-row"><span>字体</span><div class="reader-settings-control"><button class="${settings.fontFamily === "sans" ? "active" : ""}" data-reader-action="font-sans">黑体</button><button class="${settings.fontFamily === "song" ? "active" : ""}" data-reader-action="font-song">宋体</button></div></div>
        <div class="reader-settings-row"><span>字重</span><div class="reader-settings-control"><button class="${settings.fontWeight === "regular" ? "active" : ""}" data-reader-action="weight-regular">标准</button><button class="${settings.fontWeight !== "regular" ? "active" : ""}" data-reader-action="weight-strong">加粗</button></div></div>
        <div class="reader-settings-row"><span>字号</span><div class="reader-settings-control"><button data-reader-action="font-down">A−</button><span class="font-name">${settings.fontSize}px</span><button data-reader-action="font-up">A+</button></div></div>
        <div class="reader-settings-row"><span>行距</span><div class="reader-settings-control"><button class="${settings.lineHeight === "compact" ? "active" : ""}" data-reader-action="line-compact">紧凑</button><button class="${settings.lineHeight === "comfortable" ? "active" : ""}" data-reader-action="line-comfortable">舒适</button><button class="${settings.lineHeight === "relaxed" ? "active" : ""}" data-reader-action="line-relaxed">宽松</button></div></div>
        <div class="reader-settings-row"><span>翻页</span><div class="reader-settings-control"><button class="${settings.pageTurn === "slide" ? "active" : ""}" data-reader-action="turn-slide">平滑</button><button class="${settings.pageTurn === "cover" ? "active" : ""}" data-reader-action="turn-cover">覆盖</button><button class="${settings.pageTurn === "fade" ? "active" : ""}" data-reader-action="turn-fade">淡入</button></div></div>
        <div class="reader-settings-row"><span>背景</span><div class="reader-settings-control"><button class="swatch bamboo ${settings.theme === "bamboo" ? "active" : ""}" data-reader-action="theme-bamboo" aria-label="竹青背景"></button><button class="swatch paper ${settings.theme === "paper" ? "active" : ""}" data-reader-action="theme-paper" aria-label="纸白背景"></button><button class="swatch night ${settings.theme === "night" ? "active" : ""}" data-reader-action="theme-night" aria-label="松烟夜背景"></button></div></div>
      </div>
      <div class="reader-toolbar"><button class="reader-tool chapter-tool" data-reader-action="previous-chapter"><span class="tool-icon">‹</span><span>上一章</span></button><button class="reader-tool" data-reader-action="chapters"><span class="tool-icon">☷</span><span>目录</span></button><button class="reader-tool" data-reader-action="toggle-theme"><span class="tool-icon">${settings.theme === "night" ? "☀" : "☾"}</span><span>${settings.theme === "night" ? "白天" : "夜间"}</span></button><button class="reader-tool" data-reader-action="settings"><span class="tool-icon settings-icon">⚙</span><span>设置</span></button><button class="reader-tool chapter-tool" data-reader-action="next-chapter"><span class="tool-icon">›</span><span>下一章</span></button></div>
    </div>
    <article class="reader-page ${reader.menuOpen ? "with-controls" : ""} ${reader.settingsOpen ? "with-settings" : ""} ${transitionClass}" id="reader-page"><button class="tap-zone prev" aria-label="上一页"></button><button class="tap-zone next" aria-label="下一页"></button>${reader.page === 0 ? `<h1>${escapeHTML(chapter.title)}</h1>` : ""}<div class="reader-text">${escapeHTML(pages[reader.page])}</div></article>
    <footer class="reader-bottom"><div class="reader-progress"><span style="width:${progress}%"></span></div><div class="reader-footer"><span>${reader.page + 1} / ${pages.length}</span><span>${progress}%</span></div></footer>
  </section>${chapterSheet(book)}`;
}

function formatReaderTime() {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

function formattedBatteryLevel() {
  if (!Number.isFinite(readerBatteryLevel)) return "";
  const level = Math.round(clamp(readerBatteryLevel, 0, 1) * 100);
  return `${readerBatteryCharging ? "⚡" : "▱"} ${level}%`;
}

function readerStatusMarkup() {
  const time = formatReaderTime();
  const battery = formattedBatteryLevel();
  const label = battery ? `当前时间 ${time}，电量 ${battery.replace(/[^0-9%]/g, "")}` : `当前时间 ${time}`;
  return `<span class="reader-device-status" data-reader-status aria-label="${label}"><time data-reader-clock>${time}</time><span class="reader-battery" data-reader-battery ${battery ? "" : "hidden"}>${battery}</span></span>`;
}

function updateReaderStatus() {
  const time = formatReaderTime();
  const battery = formattedBatteryLevel();
  document.querySelectorAll("[data-reader-clock]").forEach((element) => { element.textContent = time; });
  document.querySelectorAll("[data-reader-battery]").forEach((element) => {
    element.hidden = !battery;
    element.textContent = battery;
  });
  document.querySelectorAll("[data-reader-status]").forEach((element) => {
    element.setAttribute("aria-label", battery ? `当前时间 ${time}，电量 ${battery.replace(/[^0-9%]/g, "")}` : `当前时间 ${time}`);
  });
}

function syncReaderStatus() {
  clearTimeout(readerClockTimer);
  if (view !== "reader") return;
  updateReaderStatus();
  const delay = 30000 - (Date.now() % 30000) + 20;
  readerClockTimer = setTimeout(syncReaderStatus, delay);
}

function initializeBatteryStatus() {
  if (!navigator.getBattery || batteryManager) return;
  navigator.getBattery().then((battery) => {
    batteryManager = battery;
    const refresh = () => {
      readerBatteryLevel = battery.level;
      readerBatteryCharging = battery.charging;
      updateReaderStatus();
    };
    battery.addEventListener("levelchange", refresh);
    battery.addEventListener("chargingchange", refresh);
    refresh();
  }).catch(() => {});
}

function chapterSheet(book) { return QrxUpgrades.sheet(book); }


function getBookBookmarks(book) {
  return Array.isArray(book.bookmarks) ? [...book.bookmarks].sort((left, right) => (right.createdAt || 0) - (left.createdAt || 0)) : [];
}

function bookmarkPanel(book, bookmarks) {
  if (!bookmarks.length) return `<div class="bookmark-empty"><span>⌑</span><strong>还没有书签</strong><p>阅读时点一下页面，再用顶部按钮收藏当前页。</p></div>`;
  return `<div class="bookmark-list">${bookmarks.map((bookmark) => {
    const title = book.chapters[bookmark.chapter]?.title || bookmark.chapterTitle || "章节已变更";
    const location = resolveReadingPage(book, bookmark);
    return `<div class="bookmark-item"><button data-bookmark="${escapeHTML(bookmark.id)}"><strong>${escapeHTML(title)}</strong><span>第 ${Math.max(1, location.page + 1)} 页</span>${bookmark.excerpt ? `<em>${escapeHTML(bookmark.excerpt)}</em>` : ""}</button><button class="bookmark-delete" data-remove-bookmark="${escapeHTML(bookmark.id)}" aria-label="删除书签">×</button></div>`;
  }).join("")}</div>`;
}

function paginate(text, fontSize, title = "章节标题") {
  const source = String(text || "");
  if (!source.trim()) return ["暂无正文。"]; 
  const normalizedFontSize = clamp(Number(fontSize) || 19, 16, 40);
  const signature = [normalizedFontSize, settings.fontFamily, settings.fontWeight, settings.lineHeight, window.innerWidth, readerViewportHeight, title].join("|");
  const cachedIndex = paginationCache.findIndex((entry) => entry.text === source && entry.signature === signature);
  if (cachedIndex >= 0) {
    const [cached] = paginationCache.splice(cachedIndex, 1);
    paginationCache.unshift(cached);
    return cached.pages;
  }
  const pages = paginateByVisibleHeight(source, normalizedFontSize, title);
  paginationCache.unshift({ text: source, signature, pages });
  if (paginationCache.length > 24) paginationCache.pop();
  return pages;
}

function paginateByVisibleHeight(source, fontSize, title) {
  const fontFamily = settings.fontFamily === "song" ? "Songti SC, STSong, serif" : "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif";
  const fontWeight = settings.fontWeight === "regular" ? 520 : 650;
  const lineHeight = ({ compact: 1.72, comfortable: 1.9, relaxed: 2.08 })[settings.lineHeight] || 1.9;
  const probe = document.createElement("section");
  probe.className = "reader pagination-probe";
  probe.style.cssText = `--reader-font-size:${fontSize}px;--reader-font-family:${fontFamily};--reader-font-weight:${fontWeight};--reader-line-height:${lineHeight}`;
  probe.innerHTML = `<header class="reader-header"></header><article class="reader-page"><h1>${escapeHTML(title || "章节标题")}</h1><div class="reader-text"></div></article><footer class="reader-bottom"><div class="reader-progress"><span></span></div><div class="reader-footer"><span>1 / 1</span><span>0%</span></div></footer>`;
  document.body.appendChild(probe);
  const pageBox = probe.querySelector(".reader-page");
  const heading = probe.querySelector("h1");
  const textBox = probe.querySelector(".reader-text");
  if (!pageBox || !heading || !textBox || pageBox.clientHeight < 120) {
    probe.remove();
    return paginateByEstimate(source, fontSize);
  }
  const fits = (value, firstPage) => {
    heading.style.display = firstPage ? "" : "none";
    textBox.textContent = value;
    return pageBox.scrollHeight <= pageBox.clientHeight + 1;
  };
  const pages = [];
  let cursor = 0;
  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
    if (cursor >= source.length) break;
    let low = cursor + 1;
    // Bound layout work to about one page, even for unchaptered TXT.
    let span = 384;
    while (cursor + span < source.length && fits(source.slice(cursor, cursor + span).trimEnd(), pages.length === 0)) {
      low = cursor + span + 1;
      span *= 2;
    }
    let high = Math.min(cursor + span, source.length);
    let best = low - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (fits(source.slice(cursor, middle).trimEnd(), pages.length === 0)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (best <= cursor) best = cursor + 1;
    const end = naturalPageBreak(source, cursor, best);
    const content = source.slice(cursor, end).trim();
    if (content) pages.push(content);
    cursor = Math.max(end, cursor + 1);
  }
  probe.remove();
  return pages.length ? pages : ["暂无正文。"]; 
}

function naturalPageBreak(text, start, fittedEnd) {
  if (fittedEnd >= text.length) return text.length;
  const minimum = start + Math.floor((fittedEnd - start) * .76);
  for (let index = fittedEnd; index > minimum; index -= 1) {
    const character = text[index - 1];
    if (character === "\n" || /[。！？；…]/.test(character)) return index;
  }
  // Keep a supplementary CJK character / emoji intact on hard breaks.
  if (fittedEnd > start && /[\uD800-\uDBFF]/.test(text[fittedEnd - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[fittedEnd])) return fittedEnd - start > 1 ? fittedEnd - 1 : fittedEnd + 1;
  return fittedEnd;
}

function paginateByEstimate(source, fontSize) {
  const baseCapacity = Math.round(180 * Math.pow(19 / fontSize, 1.7));
  const lineFactor = ({ compact: 1.08, comfortable: .92, relaxed: .78 })[settings.lineHeight] || .92;
  const perPage = Math.max(30, Math.round(baseCapacity * lineFactor));
  const pages = [];
  let cursor = 0;
  while (cursor < source.length) {
    const firstPageAllowance = pages.length === 0 ? .76 : 1;
    const fittedEnd = Math.min(source.length, cursor + Math.max(24, Math.floor(perPage * firstPageAllowance)));
    const end = naturalPageBreak(source, cursor, fittedEnd);
    const content = source.slice(cursor, end).trim();
    if (content) pages.push(content);
    cursor = Math.max(end, cursor + 1);
  }
  return pages.length ? pages : ["暂无正文。"]; 
}

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function pageStartOffset(text, pages, page) {
  const target = clamp(Number(page) || 0, 0, Math.max(0, pages.length - 1));
  let cursor = 0;
  for (let index = 0; index <= target; index += 1) {
    const content = pages[index] || "";
    const found = text.indexOf(content, cursor);
    const start = found >= 0 ? found : cursor;
    if (index === target) return clamp(start, 0, text.length);
    cursor = clamp(start + content.length, 0, text.length);
  }
  return 0;
}

function pageForCharacterOffset(text, pages, offset) {
  const target = clamp(Number(offset) || 0, 0, text.length);
  let cursor = 0;
  for (let index = 0; index < pages.length; index += 1) {
    const content = pages[index] || "";
    const found = text.indexOf(content, cursor);
    const start = found >= 0 ? found : cursor;
    const end = clamp(start + content.length, start, text.length);
    // At an exact page boundary, resume on the new page rather than showing
    // the final line of the previous one again. The last page still owns the
    // document-end offset.
    if (target < end || index === pages.length - 1) return index;
    cursor = end;
  }
  return 0;
}

function approximateReadingPosition(book) {
  if (!book?.chapters?.length || !(book.progress > 0)) return { chapter: 0, charOffset: 0 };
  const totalLength = book.chapters.reduce((sum, chapter) => sum + chapter.text.length, 0);
  let remaining = Math.floor(totalLength * clamp(book.progress, 0, 1));
  for (let index = 0; index < book.chapters.length; index += 1) {
    const length = book.chapters[index].text.length;
    if (remaining <= length || index === book.chapters.length - 1) return { chapter: index, charOffset: clamp(remaining, 0, length) };
    remaining -= length;
  }
  return { chapter: 0, charOffset: 0 };
}

function resolveReadingPage(book, position) {
  const fallback = approximateReadingPosition(book);
  const requestedChapter = Number(position?.chapter);
  const chapterIndex = clamp(Number.isFinite(requestedChapter) ? requestedChapter : fallback.chapter, 0, Math.max(0, book.chapters.length - 1));
  const chapter = book.chapters[chapterIndex];
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  if (Number.isFinite(position?.charOffset)) return { chapter: chapterIndex, page: pageForCharacterOffset(chapter.text, pages, position.charOffset) };
  if (Number.isFinite(position?.page)) {
    const previousPageCount = Math.max(1, Number(position.pageCount) || pages.length);
    return { chapter: chapterIndex, page: clamp(Math.round((position.page / Math.max(1, previousPageCount - 1)) * Math.max(0, pages.length - 1)), 0, Math.max(0, pages.length - 1)) };
  }
  return { chapter: chapterIndex, page: pageForCharacterOffset(chapter.text, pages, fallback.charOffset) };
}

function currentReaderOffset(book, pages) {
  const chapter = book?.chapters?.[reader.chapter];
  if (!chapter) return 0;
  const fallback = pageStartOffset(chapter.text, pages, reader.page);
  return Number.isFinite(reader.anchorOffset) ? clamp(reader.anchorOffset, 0, chapter.text.length) : fallback;
}

function setReaderAnchorFromPage(book) {
  const chapter = book?.chapters?.[reader.chapter];
  if (!chapter) { reader.anchorOffset = 0; return; }
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  reader.page = clamp(reader.page, 0, Math.max(0, pages.length - 1));
  reader.anchorOffset = pageStartOffset(chapter.text, pages, reader.page);
}

function bookmarkMatchesCurrentPosition(book, bookmark, currentOffset) {
  if (bookmark.kind === "quote" || bookmark.chapter !== reader.chapter) return false;
  if (Number.isFinite(bookmark.charOffset)) return bookmark.charOffset === currentOffset;
  return resolveReadingPage(book, bookmark).page === reader.page;
}

function calculateReadingProgress(book, chapterIndex, page, pages) {
  if (isOnlineBook(book)) return clamp((chapterIndex + (page + 1) / Math.max(1, pages.length)) / book.chapters.length, 0, 1);
  const totalLength = Math.max(1, book.chapters.reduce((sum, chapter) => sum + chapter.text.length, 0));
  const before = book.chapters.slice(0, chapterIndex).reduce((sum, chapter) => sum + chapter.text.length, 0);
  const chapter = book.chapters[chapterIndex];
  const start = pageStartOffset(chapter.text, pages, page);
  const currentPageLength = (pages[page] || "").length;
  const visibleEnd = clamp(start + currentPageLength, start, chapter.text.length);
  return clamp((before + visibleEnd) / totalLength, 0, 1);
}

function bindEvents() {
  app.querySelectorAll("[data-journal]").forEach(button =>
    button.addEventListener("click", () => QrxJournal.open(button.dataset.journal)));
  QrxUpgrades.bind();
  document.querySelector('#source-connect-form')?.addEventListener('submit', event => { event.preventDefault(); void connectPrivateSource(); });
  document.querySelector('[data-forget-source]')?.addEventListener('click', forgetPrivateSource);
  document.querySelector('[data-test-source]')?.addEventListener('click', () => connectPrivateSource(true));
  document.querySelectorAll("[data-nav]").forEach((el) => el.addEventListener("click", () => { cancelRemoteChapterRead(); view = el.dataset.nav; render(); if (view === 'search' && QrxSources.available && navigator.onLine) QrxSources.list().catch(() => {}); }));
  document.querySelectorAll("[data-open-book]:not(.book-card)").forEach((el) => el.addEventListener("click", () => openBook(el.dataset.openBook)));
  document.querySelectorAll(".book-card[data-open-book]").forEach(bindBookCardGesture);
  const shelfSearch = document.querySelector("#shelf-query");
  document.querySelector('[data-filter-toggle]')?.addEventListener('click', event => {
    const filter = document.querySelector('#shelf-filter');
    shelfSearchOpen = filter.hidden;
    filter.hidden = !shelfSearchOpen;
    event.currentTarget.setAttribute('aria-expanded',String(shelfSearchOpen));
    if (shelfSearchOpen) shelfSearch.focus();
    else { shelfQuery = shelfSearch.value = ''; filterShelfBooks(''); }
  });
  if (shelfSearch) {
    shelfSearch.addEventListener("input", () => {
      shelfQuery = shelfSearch.value;
      filterShelfBooks(shelfQuery);
    });
    filterShelfBooks(shelfQuery);
  }
  document.querySelectorAll("[data-shelf-sort]").forEach((el) => el.addEventListener("click", () => {
    const nextSort = el.dataset.shelfSort;
    el.closest('details')?.removeAttribute('open');
    if (!["recent", "imported", "title"].includes(nextSort) || nextSort === settings.shelfSort) return;
    settings.shelfSort = nextSort;
    persistSettings();
    render();
  }));
  document.querySelectorAll("[data-shelf-control='clear-search']").forEach((el) => el.addEventListener("click", () => clearShelfSearch()));
  document.querySelectorAll("[data-action='import']").forEach((el) => el.addEventListener("click", openImportFlow));
  document.querySelectorAll("[data-import-action]").forEach((el) => el.addEventListener("click", () => handleImportAction(el.dataset.importAction)));
  document.querySelectorAll("[data-backup-action]").forEach((el) => el.addEventListener("click", () => handleBackupAction(el.dataset.backupAction)));
  document.querySelectorAll("[data-shelf-action]").forEach((el) => el.addEventListener("click", () => handleShelfAction(el.dataset.shelfAction)));
  document.querySelectorAll("[data-cover-index]").forEach((el) => el.addEventListener("click", () => { const candidate = shelfAction.coverCandidates?.[Number(el.dataset.coverIndex)]; if (candidate) void saveMatchedCover(shelfAction.bookId, candidate.coverId); }));
  const shelfEditForm = document.querySelector("#shelf-edit-form");
  if (shelfEditForm) shelfEditForm.addEventListener("submit", (event) => { event.preventDefault(); void saveBookInfo(shelfAction.bookId); });
  const encodingControl = document.querySelector("[data-import-encoding]");
  if (encodingControl) encodingControl.addEventListener("change", () => { importSession.encoding = encodingControl.value; });
  document.querySelectorAll("[data-online-preview]").forEach((el) => el.addEventListener("click", () => previewOnlineBook(Number(el.dataset.onlinePreview))));
  document.querySelectorAll("[data-online-example]").forEach((el) => el.addEventListener("click", () => runOnlineSearch(el.dataset.onlineExample)));
  document.querySelectorAll("[data-online-action]").forEach((el) => el.addEventListener("click", () => el.dataset.onlineAction === "cancel" ? cancelOnlineTask() : downloadOnlineBook()));
  document.querySelectorAll("[data-theme]").forEach((el) => el.addEventListener("click", () => { settings.theme = el.dataset.theme; persist(); render(); }));
  const form = document.querySelector("#search-form");
  document.querySelector('[data-retry-query]')?.addEventListener('click', () => runOnlineSearch(onlineSearch.query));
  if (form) form.addEventListener("submit", (event) => { event.preventDefault(); runOnlineSearch(document.querySelector("#book-query").value); });
  document.querySelectorAll("[data-reader-action]").forEach((el) => el.addEventListener("click", () => readerAction(el.dataset.readerAction)));

  document.querySelectorAll("[data-bookmark]").forEach((el) => el.addEventListener("click", () => goToBookmark(el.dataset.bookmark)));
  document.querySelectorAll("[data-remove-bookmark]").forEach((el) => el.addEventListener("click", () => removeBookmark(el.dataset.removeBookmark)));
  const chapterSearch = document.querySelector("#chapter-search");
  if (chapterSearch) {
    const applyChapterSearch = () => {
      reader.chapterQuery = chapterSearch.value;
      filterChapterList(reader.chapterQuery);
    };
    chapterSearch.addEventListener("input", applyChapterSearch);
    chapterSearch.addEventListener("search", applyChapterSearch);
    chapterSearch.addEventListener("compositionend", applyChapterSearch);
    filterChapterList(reader.chapterQuery || "");

  }
  const chapterBackdrop = document.querySelector("#chapter-sheet .sheet-backdrop");
  if (chapterBackdrop) chapterBackdrop.addEventListener("touchmove", (event) => event.preventDefault(), { passive: false });
  const readerPage = document.querySelector("#reader-page");
  if (readerPage) bindSwipe(readerPage);
}

function bindBookCardGesture(card) {
  let longPressTimer;
  let longPressTriggered = false;
  let startX = 0;
  let startY = 0;
  const clearLongPress = () => { clearTimeout(longPressTimer); longPressTimer = undefined; };
  card.addEventListener("pointerdown", (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    longPressTriggered = false;
    startX = event.clientX;
    startY = event.clientY;
    clearLongPress();
    longPressTimer = setTimeout(() => {
      longPressTriggered = true;
      openShelfAction(card.dataset.openBook);
      if (navigator.vibrate) navigator.vibrate(8);
    }, 520);
  });
  card.addEventListener("pointermove", (event) => {
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > 12) clearLongPress();
  });
  card.addEventListener("pointerup", clearLongPress);
  card.addEventListener("pointercancel", clearLongPress);
  card.addEventListener("pointerleave", clearLongPress);
  card.addEventListener("contextmenu", (event) => { event.preventDefault(); openShelfAction(card.dataset.openBook); });
  card.addEventListener("click", (event) => {
    if (longPressTriggered) {
      event.preventDefault();
      event.stopPropagation();
      longPressTriggered = false;
      return;
    }
    openBook(card.dataset.openBook);
  });
}

function openShelfAction(bookId) {
  if (!libraryReady) { showToast("书架正在准备，请稍后"); return; }
  const book = library.find((item) => item.id === bookId);
  if (!book) return;
  shelfAction = { visible: true, phase: "menu", bookId, title: book.title, error: "" };
  render();
}

function handleShelfAction(action) {
  if (action === "close") { shelfAction = emptyShelfAction(); render(); return; }
  if (action === "edit") { shelfAction = { ...shelfAction, phase: "edit", error: "" }; render(); requestAnimationFrame(() => document.querySelector("#shelf-edit-title")?.focus()); return; }
  if (action === "match-cover") { void matchOnlineCover(shelfAction.bookId); return; }
  if (action === "generate-cover") { void saveGeneratedCover(shelfAction.bookId); return; }
  if (action === "remove-cover") { void saveMatchedCover(shelfAction.bookId, null); return; }
  if (action === "confirm-remove") { shelfAction = { ...shelfAction, phase: "confirm", error: "" }; render(); return; }
  if (action === "confirm-clean") { shelfAction = { ...shelfAction, phase: "clean-confirm", error: "" }; render(); return; }
  if (action === "remove") void removeBookFromShelf(shelfAction.bookId);
  if (action === "clean") void cleanBookPromotions(shelfAction.bookId);
}

function coverSearchAuthor(book) {
  const author = String(book?.author || "").trim();
  return /^(?:本地导入|未知作者|清如许原型)$/.test(author) ? "" : author;
}

async function matchOnlineCover(bookId) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  shelfAction = { ...shelfAction, phase: "matching-cover", error: "", coverCandidates: [] };
  render();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const author = coverSearchAuthor(book);
    const parameters = new URLSearchParams({ title: book.title, fields: "key,title,author_name,cover_i", limit: "12", lang: "zh" });
    if (author) parameters.set("author", author);
    const response = await fetch(`https://openlibrary.org/search.json?${parameters}`, { signal: controller.signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`cover-http-${response.status}`);
    const payload = await response.json();
    const seen = new Set();
    const candidates = (Array.isArray(payload.docs) ? payload.docs : []).map((item) => ({
      coverId: Math.max(0, Math.trunc(Number(item.cover_i) || 0)),
      title: String(item.title || book.title).slice(0, 100),
      author: String(Array.isArray(item.author_name) ? item.author_name[0] || "" : "").slice(0, 80)
    })).filter((item) => item.coverId && !seen.has(item.coverId) && seen.add(item.coverId)).slice(0, 6);
    if (!candidates.length) {
      await saveGeneratedCover(bookId, true);
      return;
    }
    shelfAction = { ...shelfAction, phase: "cover-results", coverCandidates: candidates, error: "" };
  } catch (error) {
    const message = error?.name === "AbortError" ? "网络响应时间过长" : "暂时无法连接封面服务";
    shelfAction = { ...shelfAction, phase: "cover-error", coverCandidates: [], error: message };
  } finally {
    clearTimeout(timeout);
  }
  render();
}

async function saveMatchedCover(bookId, coverId) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  const previousCoverId = book.coverId;
  const previousCoverStyle = book.coverStyle;
  const previousMetadataUpdatedAt = book.metadataUpdatedAt;
  shelfAction = { ...shelfAction, phase: "saving-cover", error: "" };
  render();
  if (coverId) {
    book.coverId = Math.max(0, Math.trunc(Number(coverId) || 0));
    delete book.coverStyle;
  } else {
    delete book.coverId;
    delete book.coverStyle;
  }
  book.metadataUpdatedAt = Date.now();
  if (!(await persist())) {
    if (previousCoverId) book.coverId = previousCoverId;
    else delete book.coverId;
    if (previousCoverStyle) book.coverStyle = previousCoverStyle;
    else delete book.coverStyle;
    book.metadataUpdatedAt = previousMetadataUpdatedAt;
    shelfAction = { ...shelfAction, phase: "cover-error", error: "暂时无法保存这张封面" };
    render();
    return;
  }
  shelfAction = emptyShelfAction();
  render();
  showToast(coverId ? "封面已更新" : "已恢复文字封面");
}

async function saveGeneratedCover(bookId, automatic = false) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  const previousCoverId = book.coverId;
  const previousCoverStyle = book.coverStyle;
  const previousMetadataUpdatedAt = book.metadataUpdatedAt;
  const baseStyle = Number(book.coverStyle) > 0 ? Math.trunc(Number(book.coverStyle)) : generatedCoverIndex(book) + 1;
  const nextStyle = Number(book.coverStyle) > 0 ? (baseStyle % generatedCoverThemes.length) + 1 : baseStyle;
  shelfAction = { ...shelfAction, phase: "saving-cover", error: "" };
  render();
  delete book.coverId;
  book.coverStyle = nextStyle;
  book.metadataUpdatedAt = Date.now();
  if (!(await persist())) {
    if (previousCoverId) book.coverId = previousCoverId;
    else delete book.coverId;
    if (previousCoverStyle) book.coverStyle = previousCoverStyle;
    else delete book.coverStyle;
    book.metadataUpdatedAt = previousMetadataUpdatedAt;
    shelfAction = { ...shelfAction, phase: "cover-error", error: "暂时无法保存生成的封面" };
    render();
    return;
  }
  shelfAction = emptyShelfAction();
  render();
  showToast(automatic ? "未找到公开封面，已生成专属封面" : "专属封面已生成");
}

async function saveBookInfo(bookId) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  const title = String(document.querySelector("#shelf-edit-title")?.value || "").trim().slice(0, 80);
  const author = String(document.querySelector("#shelf-edit-author")?.value || "").trim().slice(0, 60) || "未知作者";
  if (!title) {
    shelfAction = { ...shelfAction, phase: "edit", error: "书名不能为空。" };
    render();
    requestAnimationFrame(() => document.querySelector("#shelf-edit-title")?.focus());
    return;
  }
  if (title === book.title && author === (book.author || "未知作者")) { shelfAction = emptyShelfAction(); render(); return; }
  const snapshot = { title: book.title, author: book.author, metadataUpdatedAt: book.metadataUpdatedAt };
  shelfAction = { ...shelfAction, phase: "saving-edit", error: "" };
  render();
  book.title = title;
  book.author = author;
  book.metadataUpdatedAt = Date.now();
  if (!(await persist())) {
    book.title = snapshot.title;
    book.author = snapshot.author;
    book.metadataUpdatedAt = snapshot.metadataUpdatedAt;
    shelfAction = { ...shelfAction, phase: "edit", error: "暂时无法保存修改，请稍后重试。" };
    render();
    return;
  }
  shelfAction = emptyShelfAction();
  render();
  showToast(`已更新《${title}》`);
}

async function removeBookFromShelf(bookId) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  const previousLibrary = library;
  shelfAction = { ...shelfAction, phase: "removing", error: "" };
  render();
  library = library.filter((item) => item.id !== bookId);
  if (!(await persist({ deletedIds: [bookId] }))) {
    library = previousLibrary;
    shelfAction = { ...shelfAction, phase: "confirm", error: "暂时无法保存这次变更，请稍后重试。" };
    render();
    return;
  }
  shelfAction = emptyShelfAction();
  render();
  showToast(`已将《${book.title}》移出书架`);
}

function remapCleanedBookLocations(book, previousChapters) {
  const remapOffset = (chapterIndex, oldOffset) => {
    const previousText = previousChapters[chapterIndex]?.text || "";
    const nextText = book.chapters[chapterIndex]?.text || "";
    const safeOffset = clamp(Number(oldOffset) || 0, 0, previousText.length);
    const nearbyText = previousText.slice(safeOffset, safeOffset + 80).trim();
    const found = nearbyText.length >= 8 ? nextText.indexOf(nearbyText) : -1;
    return found >= 0 ? found : clamp(safeOffset, 0, nextText.length);
  };
  const remapPosition = (position) => {
    if (!position || !book.chapters.length) return position;
    const chapterIndex = clamp(Number(position.chapter) || 0, 0, book.chapters.length - 1);
    const previousPages = paginate(previousChapters[chapterIndex]?.text || "", settings.fontSize);
    const originalOffset = Number.isFinite(position.charOffset) ? position.charOffset : pageStartOffset(previousChapters[chapterIndex]?.text || "", previousPages, position.page);
    const charOffset = remapOffset(chapterIndex, originalOffset);
    const nextPages = paginate(book.chapters[chapterIndex].text, settings.fontSize, book.chapters[chapterIndex].title);
    return { ...position, chapter: chapterIndex, charOffset, page: pageForCharacterOffset(book.chapters[chapterIndex].text, nextPages, charOffset), pageCount: nextPages.length, updatedAt: Date.now() };
  };

  book.readingPosition = remapPosition(book.readingPosition);
  if (book.readingPosition) {
    const currentPages = paginate(book.chapters[book.readingPosition.chapter].text, settings.fontSize);
    book.progress = calculateReadingProgress(book, book.readingPosition.chapter, book.readingPosition.page, currentPages);
  }
  if (Array.isArray(book.bookmarks)) book.bookmarks = book.bookmarks.map(remapPosition);
}

async function cleanBookPromotions(bookId) {
  const book = library.find((item) => item.id === bookId);
  if (!book) { shelfAction = emptyShelfAction(); render(); return; }
  const cleanups = book.chapters.map((chapter) => cleanImportedText(chapter.text));
  const blocks = cleanups.reduce((sum, cleanup) => sum + cleanup.blocks, 0);
  const characters = cleanups.reduce((sum, cleanup) => sum + cleanup.characters, 0);
  if (!blocks) {
    shelfAction = emptyShelfAction();
    render();
    showToast("没有发现可安全清理的推广或导流信息");
    return;
  }
  const snapshot = { chapters: book.chapters, bookmarks: book.bookmarks, readingPosition: book.readingPosition, progress: book.progress, promotionCleanup: book.promotionCleanup };
  shelfAction = { ...shelfAction, phase: "cleaning", error: "" };
  render();
  book.chapters = book.chapters.map((chapter, index) => ({ ...chapter, text: cleanups[index].text }));
  const previousCleanup = book.promotionCleanup || {};
  book.promotionCleanup = { blocks: (Number(previousCleanup.blocks) || 0) + blocks, characters: (Number(previousCleanup.characters) || 0) + characters };
  remapCleanedBookLocations(book, snapshot.chapters);
  if (!(await persist())) {
    book.chapters = snapshot.chapters;
    book.bookmarks = snapshot.bookmarks;
    book.readingPosition = snapshot.readingPosition;
    book.progress = snapshot.progress;
    book.promotionCleanup = snapshot.promotionCleanup;
    shelfAction = { ...shelfAction, phase: "clean-confirm", error: "暂时无法保存这次清理，请稍后重试。" };
    render();
    return;
  }
  shelfAction = emptyShelfAction();
  render();
  showToast(`已清理 ${blocks} 处推广或导流信息`);
}

function isOnlineBook(book) { return ["tadu", "zongheng", "sudugu", "bqquge"].includes(book?.remoteSource) && /^\d{1,10}$/.test(book.remoteBookId || ""); }

function cancelRemoteChapterRead() {
  remoteReadRequest.sequence += 1;
  remoteReadRequest.controller?.abort();
  remoteReadRequest.controller = null;
}

async function ensureReadableChapter(book, chapterIndex) {
  cancelRemoteChapterRead();
  const chapter = book?.chapters?.[chapterIndex];
  if (!chapter) return false;
  if (chapter.text?.trim() || !isOnlineBook(book)) return true;
  if (!navigator.onLine) { showToast("这一章尚未缓存，请联网后再读；当前位置已保留"); return false; }
  const sequence = remoteReadRequest.sequence;
  const controller = new AbortController();
  remoteReadRequest.controller = controller;
  showToast("正在读取这一章…");
  try {
    const loaded = await QrxSources.chapter(book, chapter, controller.signal);
    if (sequence !== remoteReadRequest.sequence || !library.includes(book)) return false;
    chapter.text = loaded.text;
    const saved = await persist();
    if (!saved) { chapter.text = ""; showToast("本章缓存未保存，请检查存储空间；当前位置已保留"); return false; }
    if (sequence !== remoteReadRequest.sequence) return false;
    showToast("本章已缓存，可以离线重读");
    return true;
  } catch (error) {
    if (!controller.signal.aborted && sequence === remoteReadRequest.sequence) showToast(error?.message || "这一章暂时无法读取，当前位置已保留");
    return false;
  } finally { if (sequence === remoteReadRequest.sequence) remoteReadRequest.controller = null; }
}

async function openBook(id) {
  const book = library.find((item) => item.id === id);
  if (!book) return;
  const location = resolveReadingPage(book, book.readingPosition);
  if (!(await ensureReadableChapter(book, location.chapter))) return;
  const chapter = book.chapters[location.chapter];
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  const savedOffset = book.readingPosition?.charOffset;
  const anchorOffset = Number.isFinite(savedOffset) ? clamp(savedOffset, 0, chapter.text.length) : pageStartOffset(chapter.text, pages, location.page);
  reader = { bookId: id, chapter: location.chapter, page: location.page, anchorOffset, menuOpen: false, sheetOpen: false, sheetTab: "chapters", chapterOrder: "asc", chapterQuery: "", settingsOpen: false, transitionDirection: "" };
  view = "reader";
  render();
  // A gentle shortcut on resuming an older book. Never block the reading flow.
  if (book.lastReadAt && Date.now() - book.lastReadAt >= 7 * 86400000 &&
      (reader.chapter > 0 || reader.page > 0)) {
    const hint = document.createElement("button");
    hint.className = "r-resume";
    hint.textContent = "回顾前情";
    hint.onclick = () => { hint.replaceWith(chapter.title); Qrx38.open(); };
    document.querySelector(".reader-header .reader-chapter-label")?.replaceChildren(hint);
    setTimeout(() => { if (hint.isConnected) hint.replaceWith(chapter.title); }, 8000);
  }
}

function readerAction(action) {
  if (action === "pick-quote") return Qrx38.pickQuote();
  if (action === "recall") return Qrx38.open();
  if (action === "narrate") return QrxNarration.open();
  if (action === "back") { cancelRemoteChapterRead(); updateProgress(true); view = "shelf"; render(); return; }
  if (action === "chapters") { reader.sheetOpen = true; reader.sheetTab = "chapters"; reader.chapterQuery = ""; reader.menuOpen = false; reader.settingsOpen = false; render(); return; }
  if (action === "close-chapters") { cancelRemoteChapterRead(); reader.sheetOpen = false; reader.chapterQuery = ""; reader.menuOpen = true; render(); return; }
  if (action === "show-chapters") { reader.sheetTab = "chapters"; render(); return; }
  if (action === "show-bookmarks") { reader.sheetTab = "bookmarks"; render(); return; }
  if (action === "toggle-chapter-order") { reader.chapterOrder = reader.chapterOrder === "desc" ? "asc" : "desc"; render(); return; }
  if (action === "settings") { reader.settingsOpen = !reader.settingsOpen; render(); return; }
  if (action === "toggle-theme") { settings.theme = settings.theme === "night" ? "bamboo" : "night"; persist(); render(); return; }
  if (action === "theme-bamboo" || action === "theme-paper" || action === "theme-night") { settings.theme = action.replace("theme-", ""); persist(); render(); return; }
  if (action === "font-sans" || action === "font-song") { applyReaderLayout({ fontFamily: action.replace("font-", "") }); return; }
  if (action === "weight-regular" || action === "weight-strong") { applyReaderLayout({ fontWeight: action.replace("weight-", "") }); return; }
  if (action === "font-up") { adjustFontSize(1); return; }
  if (action === "font-down") { adjustFontSize(-1); return; }
  if (action === "line-compact" || action === "line-comfortable" || action === "line-relaxed") { applyReaderLayout({ lineHeight: action.replace("line-", "") }); return; }
  if (action === "turn-slide" || action === "turn-cover" || action === "turn-fade") { settings.pageTurn = action.replace("turn-", ""); persist(); render(); return; }
  if (action === "toggle-bookmark") { toggleBookmark(); return; }
  if (action === "previous-chapter") { previousChapter(); return; }
  if (action === "next-chapter") { nextChapter(); return; }
  if (action === "next") { nextPage(); return; }
  if (action === "prev") { previousPage(); return; }
}

async function nextPage() {
  cancelRemoteChapterRead();
  const book = currentBook();
  const pages = paginate(book.chapters[reader.chapter].text, settings.fontSize, book.chapters[reader.chapter].title);
  if (reader.page < pages.length - 1) reader.page += 1;
  else if (reader.chapter < book.chapters.length - 1) { if (!(await ensureReadableChapter(book, reader.chapter + 1))) return; reader.chapter += 1; reader.page = 0; }
  else { showToast("已经读到本书结尾"); return; }
  reader.transitionDirection = "next";
  setReaderAnchorFromPage(book);
  reader.menuOpen = false; reader.settingsOpen = false; updateProgress(); QrxUpgrades.renderPage();
}


async function previousPage() {
  cancelRemoteChapterRead();
  const book = currentBook();
  if (reader.page > 0) reader.page -= 1;
  else if (reader.chapter > 0) { if (!(await ensureReadableChapter(book, reader.chapter - 1))) return; reader.chapter -= 1; reader.page = paginate(book.chapters[reader.chapter].text, settings.fontSize, book.chapters[reader.chapter].title).length - 1; }
  else { reader.menuOpen = false; QrxUpgrades.renderPage(); return; }
  reader.transitionDirection = "previous";
  setReaderAnchorFromPage(book);
  reader.menuOpen = false; reader.settingsOpen = false; updateProgress(); QrxUpgrades.renderPage();
}


async function previousChapter() {
  if (reader.chapter === 0) { showToast("已经是第一章"); return; }
  const book = currentBook();
  if (!(await ensureReadableChapter(book, reader.chapter - 1))) return;
  reader.chapter -= 1;
  reader.page = paginate(book.chapters[reader.chapter].text, settings.fontSize, book.chapters[reader.chapter].title).length - 1;
  reader.transitionDirection = "previous";
  setReaderAnchorFromPage(book);
  updateProgress();
  QrxUpgrades.renderPage();
}


async function nextChapter() {
  const book = currentBook();
  if (reader.chapter >= book.chapters.length - 1) { showToast("已经是最后一章"); return; }
  if (!(await ensureReadableChapter(book, reader.chapter + 1))) return;
  reader.chapter += 1;
  reader.page = 0;
  reader.transitionDirection = "next";
  setReaderAnchorFromPage(book);
  updateProgress();
  QrxUpgrades.renderPage();
}


async function goToChapter(chapterIndex) {
  const book = currentBook();
  if (!book) return;
  if (!(await ensureReadableChapter(book, clamp(chapterIndex, 0, book.chapters.length - 1)))) return;
  reader.chapter = clamp(chapterIndex, 0, Math.max(0, book.chapters.length - 1));
  reader.page = 0;
  setReaderAnchorFromPage(book);
  reader.sheetOpen = false;
  reader.menuOpen = false;
  reader.settingsOpen = false;
  updateProgress(true);
  QrxUpgrades.renderPage();
}


function filterChapterList(query) { return QrxUpgrades.filterChapters(query); }


async function toggleBookmark() { return QrxUpgrades.toggleBookmark(); }


async function goToBookmark(bookmarkId) {
  const book = currentBook();
  const bookmark = book?.bookmarks?.find((item) => item.id === bookmarkId);
  if (!book || !bookmark) return;
  if (!(await ensureReadableChapter(book, clamp(bookmark.chapter, 0, book.chapters.length - 1)))) return;
  const location = resolveReadingPage(book, bookmark);
  reader.chapter = location.chapter;
  reader.page = location.page;
  const chapter = book.chapters[reader.chapter];
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  reader.anchorOffset = Number.isFinite(bookmark.charOffset) ? clamp(bookmark.charOffset, 0, chapter.text.length) : pageStartOffset(chapter.text, pages, reader.page);
  reader.sheetOpen = false;
  reader.menuOpen = false;
  reader.settingsOpen = false;
  updateProgress(true);
  QrxUpgrades.renderPage();
}


async function removeBookmark(bookmarkId) { return QrxUpgrades.removeBookmark(bookmarkId); }


function newBookmarkId() {
  if (globalThis.crypto?.randomUUID) return `bookmark-${globalThis.crypto.randomUUID()}`;
  return `bookmark-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function applyReaderLayout(nextSettings) {
  const book = currentBook();
  const chapter = book?.chapters?.[reader.chapter];
  const pagesBefore = chapter ? paginate(chapter.text, settings.fontSize, chapter.title) : null;
  const charOffset = chapter && pagesBefore ? currentReaderOffset(book, pagesBefore) : 0;
  Object.assign(settings, nextSettings);
  if (chapter) {
    const pagesAfter = paginate(chapter.text, settings.fontSize, chapter.title);
    reader.page = pageForCharacterOffset(chapter.text, pagesAfter, charOffset);
    reader.anchorOffset = charOffset;
    updateProgress();
  } else {
    void persist();
  }
  render();
}

function adjustFontSize(delta) {
  const nextSize = clamp(settings.fontSize + delta, 16, 40);
  if (nextSize === settings.fontSize) return;
  applyReaderLayout({ fontSize: nextSize });
}

function updateProgress(immediate = false) {
  if (view !== "reader" || Qrx38.previewing()) return;
  const book = currentBook();
  if (!book) return;
  const chapter = book.chapters[reader.chapter];
  const pages = paginate(chapter.text, settings.fontSize, chapter.title);
  reader.page = clamp(reader.page, 0, Math.max(0, pages.length - 1));
  const charOffset = currentReaderOffset(book, pages);
  reader.anchorOffset = charOffset;
  book.readingPosition = { chapter: reader.chapter, page: reader.page, pageCount: pages.length, charOffset, updatedAt: Date.now() };
  book.lastReadAt = Date.now();
  book.progress = calculateReadingProgress(book, reader.chapter, reader.page, pages);
  clearTimeout(progressPersistTimer);
  const isStableStoppingPoint = reader.page === 0 || reader.page === pages.length - 1 || (reader.page + 1) % 3 === 0;
  if (immediate || isStableStoppingPoint) { QrxUpgrades.saveProgress(); return; }
  progressPersistTimer = setTimeout(() => QrxUpgrades.saveProgress(), 650);
}

function bindSwipe(element) {
  let startX = 0;
  let startY = 0;
  let trackingPointer = false;
  element.addEventListener("pointerdown", (event) => {
    if (event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
    // Keep the left iPhone edge free for Safari / PWA's system-back gesture.
    if (event.pointerType === "touch" && event.clientX <= 24) return;
    trackingPointer = true;
    startX = event.clientX;
    startY = event.clientY;
    try { element.setPointerCapture(event.pointerId); } catch {}
  });
  element.addEventListener("touchmove", (event) => event.preventDefault(), { passive: false });
  element.addEventListener("dblclick", (event) => event.preventDefault());
  element.addEventListener("pointercancel", () => { trackingPointer = false; });
  element.addEventListener("pointerup", (event) => {
    if (event.isPrimary === false) return;
    if (!trackingPointer) return;
    trackingPointer = false;
    const diffX = event.clientX - startX;
    const diffY = event.clientY - startY;
    if (Math.abs(diffX) >= 42 && Math.abs(diffX) > Math.abs(diffY) * 1.2) {
      event.preventDefault();
      if (diffX < 0) nextPage(); else previousPage();
      return;
    }
    if (Math.abs(diffY) > 18 || Math.abs(diffX) > 18) return;
    const bounds = element.getBoundingClientRect();
    const relativeX = event.clientX - bounds.left;
    if (relativeX <= bounds.width * .3) { previousPage(); return; }
    if (relativeX >= bounds.width * .7) { nextPage(); return; }
    reader.menuOpen = !reader.menuOpen;
    if (!reader.menuOpen) reader.settingsOpen = false;
    render();
  });
  element.querySelectorAll(".tap-zone").forEach((zone) => zone.addEventListener("click", (event) => {
    // Touch and mouse taps are handled by pointerup above. Keep keyboard
    // activation available without letting a physical tap turn two pages.
    event.preventDefault();
    if (event.detail !== 0) return;
    if (zone.classList.contains("prev")) previousPage(); else nextPage();
  }));
}

function refreshOnlineSearch() { if (view === "search") render(); }

function beginOnlineTask(phase) {
  onlineSearch.controller?.abort();
  onlineSearch.controller = new AbortController();
  onlineSearch.task += 1;
  onlineSearch.phase = phase;
  onlineSearch.message = "";
  onlineSearch.progress = null;
  return { id: onlineSearch.task, signal: onlineSearch.controller.signal };
}

function cancelOnlineTask() {
  if (onlineSearch.phase === "saving") return;
  onlineSearch.controller?.abort();
  onlineSearch.task += 1;
  onlineSearch.phase = "cancelled";
  refreshOnlineSearch();
}

function onlineFailure(error, task) {
  if (task.id !== onlineSearch.task || task.signal.aborted) return;
  onlineSearch.phase = "error";
  onlineSearch.auth = Boolean(error?.auth);
  onlineSearch.message = error?.message || "暂时无法读取书源，请稍后重试。";
  refreshOnlineSearch();
}

async function runOnlineSearch(value) {
  if (["downloading", "saving"].includes(onlineSearch.phase)) return;
  const query = String(value || "").trim().slice(0, 100);
  if (!query) { showToast("请输入书名"); return; }
  const task = beginOnlineTask("searching");
  onlineSearch.slow = false;
  onlineSearch.total = 0;
  const slow = setTimeout(() => {
    if (task.id !== onlineSearch.task || onlineSearch.phase !== 'searching' || onlineSearch.outcomes.length) return;
    onlineSearch.slow = true;
    refreshOnlineSearch();
  }, 4500);
  onlineSearch.query = query;
  onlineSearch.results = [];
  onlineSearch.outcomes = [];
  onlineSearch.preview = null;
  refreshOnlineSearch();
  try {
    const data = await QrxSources.search(query, task.signal, partial => {
      if (task.id !== onlineSearch.task || task.signal.aborted || onlineSearch.phase !== 'searching') return;
      Object.assign(onlineSearch,partial);
      refreshOnlineSearch();
    });
    if (task.id !== onlineSearch.task) return;
    onlineSearch.results = data.results;
    onlineSearch.outcomes = data.outcomes;
    onlineSearch.phase = "results";
    refreshOnlineSearch();
  } catch (error) { onlineFailure(error, task); }
  finally { clearTimeout(slow); }
}

async function previewOnlineBook(index) {
  if (["downloading", "saving"].includes(onlineSearch.phase)) return;
  const item = onlineSearch.results[index];
  if (!item) return;
  const task = beginOnlineTask("previewing");
  onlineSearch.preview = null;
  refreshOnlineSearch();
  try {
    const preview = await QrxSources.prepare(item, task.signal);
    if (task.id !== onlineSearch.task) return;
    onlineSearch.preview = preview;
    onlineSearch.phase = "preview";
    refreshOnlineSearch();
  } catch (error) { onlineFailure(error, task); }
}

async function downloadOnlineBook() {
  if (!onlineSearch.preview || ["downloading", "saving"].includes(onlineSearch.phase)) return;
  const preview = onlineSearch.preview;
  const task = beginOnlineTask("downloading");
  refreshOnlineSearch();
  try {
    if (!libraryReady) await libraryReadyPromise;
    if (task.id !== onlineSearch.task) return;
    const existing = library.find((book) => book.sourceUrl === preview.sourceUrl);
    if (existing) {
      onlineSearch.savedId = existing.id;
      onlineSearch.preview = null;
      onlineSearch.phase = "success";
      showToast("这本书已经在书架中");
      refreshOnlineSearch();
      return;
    }
    const downloaded = await QrxSources.download(preview, task.signal, (progress) => {
      if (task.id !== onlineSearch.task) return;
      onlineSearch.progress = progress;
      const status = document.querySelector("#online-progress");
      if (status) status.textContent = `已获取 ${progress.done} 章 · 正在处理 ${progress.title}`;
    });
    if (task.id !== onlineSearch.task || task.signal.aborted) return;
    onlineSearch.phase = "saving";
    refreshOnlineSearch();
    const book = { ...downloaded, id: newLocalBookId(), progress: 0, bookmarks: [], importedAt: Date.now() };
    library.unshift(book);
    if (!(await persist())) {
      library = library.filter((entry) => entry.id !== book.id);
      if (view !== "search") render();
      throw new Error("正文下载完成，但本机保存失败。未加入书架，请检查可用存储空间后重试。");
    }
    onlineSearch.savedId = book.id;
    onlineSearch.phase = "success";
    onlineSearch.preview = null;
    showToast(isOnlineBook(book) ? "已放入书架，其他章节随读缓存" : `已保存 ${book.chapters.length} 章，可以离线阅读`);
    render();
  } catch (error) { onlineFailure(error, task); }
}

function safeSourceUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && ["zh.wikisource.org", "scp-wiki-cn.wikidot.com", "creativecommons.org", "www.gutenberg.org", "www.tadu.com", "www.zongheng.com", "read.zongheng.com", "www.suduguu.com", "www.bqquge.org"].includes(url.hostname) && !url.username && !url.password && !url.port ? url.href : "";
  } catch { return ""; }
}

function createBackupError(code, detail = "") {
  const error = new Error(code);
  error.code = code;
  error.detail = detail;
  return error;
}

function backupFailure(error, file) {
  const code = error?.code || "backup-json";
  const size = file ? formatFileSize(file.size) : "";
  const copy = {
    "backup-type": ["这不是清如许备份文件", "请选择以 .json 或 .qrxbackup 结尾的备份文件。"],
    "backup-empty": ["备份文件是空的", "请重新选择一份完整的清如许备份。"],
    "backup-too-large": ["备份文件超过当前安全上限", `当前文件为 ${size}，本原型一次最多恢复 250 MB。`],
    "backup-json": ["备份文件无法解析", "文件可能不完整或已损坏，请重新导出后再试。"],
    "backup-format": ["备份格式不属于清如许", "请选择由“我的 → 书架备份”导出的文件。"],
    "backup-version": ["这个备份来自更高版本", "请先升级清如许，再恢复这份备份。"],
    "backup-content": ["备份中的小说数据不完整", error?.detail || "章节内容缺失，未对现有书架做任何修改。"],
    storage: ["恢复内容没有保存成功", "现有书架已保持原样，请确认本机空间充足后重试。"],
    export: ["暂时无法导出备份", "浏览器没有完成文件导出；请关闭提示后重试。现有书架不会受到影响。"]
  };
  const [message, detail] = copy[code] || copy["backup-json"];
  return { message, detail };
}

function sanitizeBackupSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const choose = (allowed, candidate, fallback) => allowed.includes(candidate) ? candidate : fallback;
  return {
    theme: choose(["bamboo", "paper", "night"], source.theme, settings.theme),
    fontSize: clamp(Number(source.fontSize) || settings.fontSize, 16, 40),
    fontFamily: choose(["sans", "song"], source.fontFamily, settings.fontFamily),
    fontWeight: choose(["regular", "strong"], source.fontWeight, settings.fontWeight),
    lineHeight: choose(["compact", "comfortable", "relaxed"], source.lineHeight, settings.lineHeight),
    pageTurn: choose(["slide", "cover", "fade"], source.pageTurn, settings.pageTurn),
    shelfSort: choose(["recent", "imported", "title"], source.shelfSort, settings.shelfSort)
  };
}

function sanitizeBackupPosition(value, chapters) {
  if (!value || typeof value !== "object" || !chapters.length) return null;
  const chapter = clamp(Math.floor(Number(value.chapter) || 0), 0, chapters.length - 1);
  const textLength = chapters[chapter].text.length;
  const position = {
    chapter,
    page: Math.max(0, Math.floor(Number(value.page) || 0)),
    pageCount: Math.max(1, Math.floor(Number(value.pageCount) || 1)),
    updatedAt: Math.max(0, Number(value.updatedAt) || 0)
  };
  if (Number.isFinite(value.charOffset)) position.charOffset = clamp(value.charOffset, 0, textLength);
  return position;
}

function sanitizeBackupBook(value, index) {
  if (!value || typeof value !== "object" || !Array.isArray(value.chapters) || !value.chapters.length) throw createBackupError("backup-content", `第 ${index + 1} 本书缺少章节。`);
  const chapters = value.chapters.map((chapter, chapterIndex) => {
    if (!chapter || typeof chapter !== "object" || typeof chapter.text !== "string") throw createBackupError("backup-content", `第 ${index + 1} 本书的第 ${chapterIndex + 1} 章内容损坏。`);
    return { title: String(chapter.title || `第 ${chapterIndex + 1} 章`).slice(0, 120), text: chapter.text, sourceUrl: safeSourceUrl(chapter.sourceUrl), sourceRevision: Math.max(0, Number(chapter.sourceRevision) || 0), sourceChapterId: /^\d{1,20}$/.test(chapter.sourceChapterId || "") ? String(chapter.sourceChapterId) : undefined };
  });
  const sourceId = String(value.id || "");
  const id = /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(sourceId) ? sourceId : newLocalBookId();
  const readingPosition = sanitizeBackupPosition(value.readingPosition, chapters);
  const bookmarks = Array.isArray(value.bookmarks) ? value.bookmarks.map((bookmark) => {
    const position = sanitizeBackupPosition(bookmark, chapters);
    if (!position) return null;
    const sourceBookmarkId = String(bookmark.id || "");
    return {
      ...position,
      id: /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(sourceBookmarkId) ? sourceBookmarkId : newBookmarkId(),
      chapterTitle: String(bookmark.chapterTitle || chapters[position.chapter].title).slice(0, 120),
      ...(bookmark.kind === "quote" ? {kind: "quote"} : {}),
      excerpt: String(bookmark.excerpt || "").slice(0, 180),
      createdAt: Math.max(0, Number(bookmark.createdAt) || 0)
    };
  }).filter(Boolean) : [];
  const cleanup = value.promotionCleanup && typeof value.promotionCleanup === "object" ? value.promotionCleanup : {};
  return {
    id,
    title: String(value.title || `恢复的小说 ${index + 1}`).slice(0, 180),
    author: String(value.author || "本地恢复").slice(0, 120),
    source: String(value.source || "清如许备份").slice(0, 120),
    sourceUrl: safeSourceUrl(value.sourceUrl),
    sourceNotice: String(value.sourceNotice || "").slice(0, 8000),
    sourceLicenseUrl: safeSourceUrl(value.sourceLicenseUrl),
    remoteSource: ["tadu", "zongheng", "sudugu", "bqquge"].includes(value.remoteSource) && /^\d{1,10}$/.test(value.remoteBookId || "") ? value.remoteSource : undefined,
    remoteBookId: ["tadu", "zongheng", "sudugu", "bqquge"].includes(value.remoteSource) && /^\d{1,10}$/.test(value.remoteBookId || "") ? String(value.remoteBookId) : undefined,
    progress: clamp(Number(value.progress) || 0, 0, 1),
    contentFingerprint: String(value.contentFingerprint || "").slice(0, 220),
    importedAt: Math.max(0, Number(value.importedAt) || 0),
    lastReadAt: Math.max(0, Number(value.lastReadAt) || 0),
    fileName: String(value.fileName || "").slice(0, 300),
    fileSize: Math.max(0, Number(value.fileSize) || 0),
    textEncoding: String(value.textEncoding || "").slice(0, 40),
    coverId: Math.max(0, Math.trunc(Number(value.coverId) || 0)) || undefined,
    coverStyle: clamp(Math.trunc(Number(value.coverStyle) || 0), 0, generatedCoverThemes.length) || undefined,
    metadataUpdatedAt: Math.max(0, Number(value.metadataUpdatedAt) || 0),
    promotionCleanup: { blocks: Math.max(0, Number(cleanup.blocks) || 0), characters: Math.max(0, Number(cleanup.characters) || 0) },
    readingPosition,
    bookmarks,
    chapters
  };
}

function parseBackupPayload(text) {
  let source;
  try { source = JSON.parse(text); }
  catch { throw createBackupError("backup-json"); }
  if (!source || source.format !== BACKUP_FORMAT || !Array.isArray(source.books)) throw createBackupError("backup-format");
  if (Number(source.version) > BACKUP_VERSION) throw createBackupError("backup-version");
  const books = source.books.map(sanitizeBackupBook);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: source.exportedAt || "", settings: sanitizeBackupSettings(source.settings), books, journal: source.journal };
}

function backupBookmarkKey(bookmark) {
  const offset = Number.isFinite(bookmark.charOffset) ? bookmark.charOffset : `p${bookmark.page || 0}`;
  return `${bookmark.chapter || 0}:${offset}:${bookmark.excerpt || ""}`;
}

function mergeBackupBookmarks(existing, incoming) {
  const merged = [];
  const keys = new Set();
  [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])].forEach((bookmark) => {
    const key = backupBookmarkKey(bookmark);
    if (keys.has(key)) return;
    keys.add(key);
    merged.push(bookmark);
  });
  return merged;
}

function uniqueRestoredBookId(preferred, books) {
  if (!books.some((book) => book.id === preferred) && !QrxLibrary.wasDeleted(preferred)) return preferred;
  let id = newLocalBookId();
  while (books.some((book) => book.id === id)) id = newLocalBookId();
  return id;
}

function mergeBackupLibrary(incomingBooks) {
  const books = [...library];
  let added = 0;
  let merged = 0;
  incomingBooks.forEach((incoming) => {
    let matchIndex = incoming.contentFingerprint ? books.findIndex((book) => book.contentFingerprint && book.contentFingerprint === incoming.contentFingerprint) : -1;
    if (matchIndex < 0) matchIndex = books.findIndex((book) => book.id === incoming.id);
    if (matchIndex < 0) {
      books.push({ ...incoming, id: uniqueRestoredBookId(incoming.id, books) });
      added += 1;
      return;
    }
    const existing = books[matchIndex];
    if (existing.id === incoming.id && existing.contentFingerprint && incoming.contentFingerprint && existing.contentFingerprint !== incoming.contentFingerprint) {
      books.push({ ...incoming, id: uniqueRestoredBookId(newLocalBookId(), books) });
      added += 1;
      return;
    }
    const existingUpdatedAt = Math.max(Number(existing.readingPosition?.updatedAt) || 0, Number(existing.lastReadAt) || 0);
    const incomingUpdatedAt = Math.max(Number(incoming.readingPosition?.updatedAt) || 0, Number(incoming.lastReadAt) || 0);
    const shouldRestorePosition = Boolean(incoming.readingPosition) && incomingUpdatedAt > existingUpdatedAt;
    const shouldRestoreMetadata = (Number(incoming.metadataUpdatedAt) || 0) > (Number(existing.metadataUpdatedAt) || 0);
    books[matchIndex] = {
      ...existing,
      chapters: QrxUpgrades.mergeCached(existing, incoming),
      ...(shouldRestorePosition ? { readingPosition: incoming.readingPosition, progress: incoming.progress, lastReadAt: incomingUpdatedAt } : {}),
      ...(shouldRestoreMetadata ? { title: incoming.title, author: incoming.author, coverId: incoming.coverId, coverStyle: incoming.coverStyle, metadataUpdatedAt: incoming.metadataUpdatedAt } : {}),
      bookmarks: mergeBackupBookmarks(existing.bookmarks, incoming.bookmarks)
    };
    merged += 1;
  });
  return { books, added, merged };
}

async function exportLibraryBackup() {
  if (!libraryReady) { showToast("书架正在准备，请稍后"); return; }
  backupSession = { ...emptyBackupSession(), visible: true, phase: "working", operation: "export", message: "正在生成本地备份", detail: "备份只会交给你保存，不会上传" };
  render();
  try {
    const exportedAt = new Date().toISOString();
    const payload = { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt, settings: sanitizeBackupSettings(settings), books: library, journal: QrxJournal.exportData() };
    const blob = new Blob([JSON.stringify(payload)], { type: "application/json;charset=utf-8" });
    const day = exportedAt.slice(0, 10);
    const fileName = `清如许备份-${day}.qrxbackup.json`;
    backupSession = emptyBackupSession();
    render();
    try {
      if (typeof File === "function" && navigator.share && navigator.canShare) {
        const file = new File([blob], fileName, { type: blob.type });
        if (navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: "清如许本地备份" }); showToast("备份已交给系统保存"); }
          catch (error) { if (error?.name === "AbortError") return; throw error; }
          return;
        }
      }
    } catch { /* System sharing can be unavailable in embedded browsers; use a file download instead. */ }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("备份文件已导出");
  } catch (error) {
    const failure = backupFailure(createBackupError("export", error?.message || ""));
    backupSession = { ...emptyBackupSession(), visible: true, phase: "error", operation: "export", message: failure.message, detail: failure.detail };
    render();
  }
}

async function prepareBackupRestore(file) {
  backupSession = { ...emptyBackupSession(), visible: true, phase: "working", operation: "restore", file, message: "正在检查备份", detail: "检查完成后会先让你确认" };
  render();
  try {
    if (!/\.(?:json|qrxbackup)$/i.test(file.name)) throw createBackupError("backup-type");
    if (!file.size) throw createBackupError("backup-empty");
    if (file.size > BACKUP_MAX_BYTES) throw createBackupError("backup-too-large");
    const text = typeof file.text === "function" ? await file.text() : await new Response(file).text();
    const payload = parseBackupPayload(text);
    const bookmarkCount = payload.books.reduce((sum, book) => sum + book.bookmarks.length, 0);
    backupSession = { ...backupSession, phase: "preview", payload, bookCount: payload.books.length, bookmarkCount, exportedAt: payload.exportedAt };
    render();
  } catch (error) {
    const failure = backupFailure(error, file);
    backupSession = { ...emptyBackupSession(), visible: true, phase: "error", operation: "restore", file, message: failure.message, detail: failure.detail };
    render();
  }
}

async function restoreBackup() {
  const payload = backupSession.payload;
  if (!payload) return;
  const previousLibrary = library;
  const previousSettings = { ...settings };
  backupSession = { ...backupSession, phase: "working", message: "正在恢复书架", detail: "现有书架会保留，相同小说正在合并" };
  render();
  try {
    const result = mergeBackupLibrary(payload.books);
    library = result.books;
    settings = sanitizeBackupSettings(payload.settings);
    if (!(await persist())) throw createBackupError("storage");
    shelfQuery = "";
    backupSession = emptyBackupSession();
    view = "shelf";
    render();
    let statsOK = !payload.journal;
    if (payload.journal) {
      try { statsOK = QrxJournal.merge(payload.journal, payload.books); } catch { statsOK = false; }
    }
    showToast(statsOK ? `恢复完成：新增 ${result.added} 本，合并 ${result.merged} 本` : "书架已恢复，阅读统计未完整合并");
  } catch (error) {
    library = previousLibrary;
    settings = previousSettings;
    persistSettings();
    const failure = backupFailure(error, backupSession.file);
    backupSession = { ...backupSession, phase: "error", payload, message: failure.message, detail: failure.detail };
    render();
  }
}

function handleBackupAction(action) {
  if (action === "close") { backupSession = emptyBackupSession(); render(); return; }
  if (action === "export") { void exportLibraryBackup(); return; }
  if (action === "choose") {
    backupSession = emptyBackupSession();
    if (backupPicker) { backupPicker.value = ""; backupPicker.click(); }
    return;
  }
  if (action === "restore") void restoreBackup();
}

function openImportFlow() {
  if (!libraryReady) { showToast("书架尚未成功读取，请先重试"); return; }

  importSession = { ...emptyImportSession(), visible: true, phase: "choose" };
  render();
}

function closeImportFlow() {
  if (importSession.phase === "working") return;
  importSession = emptyImportSession();
  picker.value = "";
  render();
}

function handleImportAction(action) {
  if (action === "close") { closeImportFlow(); return; }
  if (action === "choose-file" || action === "reselect") {
    importSession = { ...emptyImportSession(), visible: true, phase: "choose" };
    picker.value = "";
    picker.click();
    render();
    return;
  }
  if (action === "retry" && importSession.file) { void startImport(importSession.file, importSession.encoding); return; }
  if (action === "confirm") { void savePendingImport(); return; }
  if (action === "open-existing" && importSession.existingBookId) {
    const bookId = importSession.existingBookId;
    importSession = emptyImportSession();
    openBook(bookId);
    return;
  }
  if (action === "read-imported" && importSession.pendingBook?.id) {
    const bookId = importSession.pendingBook.id;
    importSession = emptyImportSession();
    openBook(bookId);
  }
}

function createImportError(code, detail = "") {
  const error = new Error(code);
  error.code = code;
  error.detail = detail;
  return error;
}

function importFailure(error, file) {
  const code = error?.code || error?.name || "unknown";
  const size = file ? formatFileSize(file.size) : "";
  const copy = {
    "file-type": ["目前只能导入 TXT 文件", "EPUB 会在原生 App 阶段支持；请从“文件”中选择 .txt 文本。"],
    "file-empty": ["这个文件没有可阅读的正文", "请确认文件不是空文件后再试。"],
    "file-too-large": ["文件超过当前原型的安全上限", `当前文件为 ${size}。为了避免手机浏览器在处理中退出，本原型一次最多导入 100 MB TXT。`],
    binary: ["这个文件看起来不是纯文本", "它可能是压缩包、电子书或损坏的文件；请导入 TXT。"],
    encoding: ["没有可靠地识别出文本编码", "请在下方选择 UTF-8、GB18030 / GBK、UTF-16 或 Big5 后重新解析。"],
    storage: ["本机存储空间不足，暂未加入书架", "请清理一些浏览器空间后重试；原文件没有被修改。"],
    unreadable: ["系统暂时无法读取这个文件", "文件可能正在被其他应用占用，或读取权限已失效；请重新选择。"],
    "database-blocked": ["书架正在被另一个页面占用", "请关闭其他打开清如许的标签页后重试；原文件没有被修改。"],
    "database-aborted": ["本机书架没有保存成功", "浏览器中断了本次保存；原文件仍在，请稍后重试。"]
  };
  const [message, detail] = copy[code] || ["暂时无法读取这个文件", error?.detail || "请重新选择一个 TXT 文件后再试。"];
  return { code, message, detail };
}

function setImportWorking(progress, message, detail = "") {
  const nextProgress = Math.max(importSession.progress || 0, Math.min(99, progress));
  const shouldRender = message !== importSession.message || detail !== importSession.detail || nextProgress - (importSession.renderedProgress || 0) >= 5;
  importSession.progress = nextProgress;
  importSession.message = message;
  importSession.detail = detail;
  if (shouldRender) {
    importSession.renderedProgress = nextProgress;
    render();
  }
}

function isSupportedTextFile(file) {
  return /\.txt$/i.test(file.name) || file.type === "text/plain";
}

async function requestImportStorage(file) {
  try {
    const storage = navigator.storage;
    if (!storage?.estimate) return;
    const estimate = await storage.estimate();
    const available = Number(estimate.quota) - Number(estimate.usage);
    const expected = Math.max(8 * 1024 * 1024, file.size * 2);
    if (Number.isFinite(available) && available > 0 && available < expected) throw createImportError("storage");
    if (storage.persist) void storage.persist().catch(() => {});
  } catch (error) {
    if (error?.code === "storage") throw error;
  }
}

async function startImport(file, requestedEncoding = "auto") {
  importSession = {
    ...emptyImportSession(),
    visible: true,
    phase: "working",
    file,
    encoding: requestedEncoding,
    progress: 4,
    message: "正在准备书架",
    detail: "会自动识别中文编码"
  };
  render();
  try {
    if (!libraryReady) await libraryReadyPromise;
    if (!isSupportedTextFile(file)) throw createImportError("file-type");
    if (file.size === 0) throw createImportError("file-empty");
    if (file.size > IMPORT_MAX_BYTES) throw createImportError("file-too-large");
    setImportWorking(8, "正在检查可用空间", "会优先把书籍保存在本机数据库");
    await requestImportStorage(file);
    const { text, encoding } = await readTextFile(file, requestedEncoding, (progress, message) => setImportWorking(progress, message, "文件较大时，请保持页面开启"));
    if (!text.trim()) throw createImportError("file-empty");
    setImportWorking(74, "正在清理推广与导流信息", "保留作者话、求票和章节收尾，只处理明确站外导流");
    const cleanup = cleanImportedText(text);
    const readableText = cleanup.text;
    if (!readableText.trim()) throw createImportError("file-empty");
    setImportWorking(76, "正在确认是否重复导入", "不会覆盖已有阅读进度");
    const fingerprint = await textFingerprint(readableText, (progress) => setImportWorking(progress, "正在整理文本", "正在生成本地内容标识"));
    const existing = library.find((book) => book.contentFingerprint === fingerprint);
    const metadata = inferBookMetadata(file.name, readableText);
    const baseTitle = metadata.title;
    if (existing) {
      importSession = { ...importSession, phase: "duplicate", progress: 100, title: existing.title, existingBookId: existing.id, detectedEncoding: encoding };
      render();
      return;
    }
    setImportWorking(91, "正在识别中文章节", "目录识别完成后可以先预览正文");
    const chapters = parseChapters(readableText);
    const title = importedTitle(baseTitle);
    const book = {
      id: newLocalBookId(),
      title,
      author: metadata.author,
      source: "本机文件",
      progress: 0,
      contentFingerprint: fingerprint,
      importedAt: Date.now(),
      fileName: file.name,
      fileSize: file.size,
      textEncoding: encoding,
      promotionCleanup: { blocks: cleanup.blocks, characters: cleanup.characters },
      chapters
    };
    importSession = {
      ...importSession,
      phase: "preview",
      progress: 100,
      detectedEncoding: encoding,
      pendingBook: book,
      title,
      author: metadata.author,
      chapterCount: chapters.length,
      wordCount: readableText.replace(/\s/g, "").length,
      preview: makeTextPreview(readableText),
      sameTitle: title !== baseTitle,
      cleanedPromotionBlocks: cleanup.blocks,
      cleanedPromotionCharacters: cleanup.characters
    };
    render();
  } catch (error) {
    const failure = importFailure(error, file);
    importSession = { ...importSession, phase: "error", progress: 0, errorCode: failure.code, message: failure.message, detail: failure.detail, pendingBook: null };
    render();
  } finally {
    picker.value = "";
  }
}

async function savePendingImport() {
  const book = importSession.pendingBook;
  if (!book) return;
  const titleInput = document.querySelector("#import-book-title");
  const authorInput = document.querySelector("#import-book-author");
  const title = String(titleInput?.value || "").trim().slice(0, 80);
  const author = String(authorInput?.value || "").trim().slice(0, 60) || "未知作者";
  if (!title) {
    titleInput?.setCustomValidity("请输入书名");
    titleInput?.reportValidity();
    titleInput?.focus();
    return;
  }
  titleInput?.setCustomValidity("");
  book.title = title;
  book.author = author;
  book.metadataUpdatedAt = Date.now();
  importSession = { ...importSession, phase: "working", progress: 97, message: "正在保存到书架", detail: "保存完成后原文件仍会保留" };
  render();
  library.unshift(book);
  if (!(await persist())) {
    library = library.filter((item) => item.id !== book.id);
    const failure = importFailure(createImportError("storage"), importSession.file);
    importSession = { ...importSession, phase: "error", progress: 0, errorCode: failure.code, message: failure.message, detail: failure.detail, pendingBook: null };
    render();
    return;
  }
  view = "shelf";
  importSession = { ...importSession, phase: "success", progress: 100, pendingBook: book, title: book.title, chapterCount: book.chapters.length };
  render();
}

function newLocalBookId() {
  if (globalThis.crypto?.randomUUID) return `local-${globalThis.crypto.randomUUID()}`;
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function cleanImportedText(text) {
  // Policy: protect author notes and chapter endings first. For the rest,
  // only remove a short line when there is clear third-party promotion or
  // diversion evidence. An inline URL, site name, app, group number, or QR
  // code is deliberately not enough; a pure standalone web address is a
  // common watermark and can be removed.
  const sourceText = String(text || "").replace(/[\u200B-\u200D\uFEFF]/g, "");
  const siteLabel = /[【\[][^】\]\n]{0,48}(?:小说网|文学网|阅读网|书友网|书库|笔趣阁|笔趣|追书|看书)[^】\]\n]{0,48}[】\]]/i;
  const webAddress = /(?:https?:\/\/|www[.．])[a-z0-9][a-z0-9./_?=&%#．-]{1,}|(?:[a-z0-9][a-z0-9-]{0,62}[.．])+(?:com|cn|net|org|cc|co|info|vip|me|io|top|xyz|site|online|app|tv|club|mobi|pro|asia|us|uk|de|jp|ru|fr|ai)\b/i;
  const chapterHeading = /^[ \t　]*(?:(?:第[ \t　]*[〇零一二三四五六七八九十百千万两0-9]+[ \t　]*(?:章|节|卷|回|部|篇|集|话))|(?:楔子|序章|序言|引子|前言|后记|尾声|番外))/i;
  const authorHeading = /^[ \t　]*(?:[【\[（(]?[ \t　]*)?(?:作者(?:有话说|的话|公告|寄语)?|PS(?:[.．：:]|\s|$)|ＰＳ(?:[.．：:]|\s|$)|题外话|本章说)/i;
  const preservedInteraction = /^[ \t　]*(?:[【\[]?[ \t　]*)?(?:求(?:票|月票|推荐(?:票)?|收藏|订阅|评论|打赏|追读)|(?:跪求|求个|麻烦(?:大家|各位)?)(?:月票|推荐票|收藏|订阅|评论|打赏|追读)|感谢(?:大家|支持)?|本章(?:完|结束)|下一章|下章预告|未完待续)/i;
  const promoSignals = [/(?:更新快|更新及时|最快更新|最新章节)/i, /(?:无弹窗|弹窗少)/i, /(?:广告少|少广告|无广告)/i, /(?:免费阅读|免费(?:看|读)?书)/i, /(?:网站(?:页面)?清爽|阅读体验)/i, /(?:欢迎(?:收藏|访问|分享)|请(?:记住|收藏|访问))/i, /(?:最新地址|最新网址|备用网址|永久域名)/i];
  const addressDirective = /(?:最新网址|最新地址|备用网址|永久域名|官网地址|官方网址)/i;
  const bracketedAddressDirective = /[【\[][^】\]\n]{0,48}(?:最新网址|最新地址|备用网址|永久域名|官网地址|官方网址)[^】\]\n]{0,48}[】\]]/i;
  const externalDirectives = [
    /(?:请|请您).{0,10}(?:记住|收藏|访问).{0,20}(?:本站|本网站|最新网址|备用网址|网址|域名|官网)/i,
    /(?:手机用户|手机访问).{0,12}(?:请|可).{0,10}(?:浏览|访问|阅读)/i,
    /(?:更多(?:精彩|免费|内容).{0,36}(?:百度搜索|搜索|访问|阅读))/i,
    /(?:本书(?:来自|转载自|收录于)).{0,34}(?:小说网|网站|阅读|网址|域名)/i,
    /(?:关注|搜索).{0,18}(?:微信公众号|公众号|微信(?:号)?|小程序|微博|抖音).{0,48}(?:回复|领取|获取|免费|全集|福利|下载|阅读)/i,
    /(?:(?:书友|读者)(?:交流群|群)|QQ群|群号).{0,32}(?:加群|进群|欢迎加入|领取|获取|客服|福利|完整版)/i,
    /(?:扫码|扫描(?:二维码|码)|二维码).{0,48}(?:关注|加群|下载|领取|获取|免费|全集|阅读|客户端)/i,
    /(?:下载|安装|打开).{0,28}(?:APP|客户端|应用).{0,58}(?:小说|阅读|免费|会员|扫码|商店|福利)/i,
    /(?:小说|阅读|看书).{0,24}(?:APP|客户端|应用).{0,36}(?:下载|安装|扫码|商店)/i,
    /(?:安卓|Android|苹果|iOS).{0,32}(?:点击|请).{0,12}(?:下载|安装|搜索).{0,40}(?:APP|客户端|应用|App Store|https?:\/\/|www[.．])/i,
    /(?:本章(?:未完|未完待续)|未完待续).{0,35}(?:点击|请).{0,15}(?:下一页|继续阅读)/i
  ];
  const continuationPromotion = /(?:一定要好评|欢迎收藏(?:本站)?|请(?:记住|收藏|访问)|无弹窗|广告少|更新快|最新网址|备用网址|二维码|公众号|进群|加群|下载(?:APP|客户端)|客户端)/i;
  const maxCandidateLength = 280;
  let blocks = 0;
  let characters = Math.max(0, String(text || "").length - sourceText.length);
  let continuationLines = 0;
  let authorParagraph = false;
  let previousLineEnd = 0;

  const signalCount = (line) => promoSignals.reduce((count, pattern) => count + (pattern.test(line) ? 1 : 0), 0);
  const firstDirectiveMatch = (line) => {
    const matches = externalDirectives.map((pattern) => pattern.exec(line)).filter(Boolean);
    if (!matches.length) return null;
    return matches.reduce((first, match) => match.index < first.index ? match : first);
  };
  const isStandaloneAddress = (line, address) => {
    const remaining = `${line.slice(0, address.index)}${line.slice(address.index + address[0].length)}`.replace(/[\s\-—_~·•|:：,，。．!！?？()（）【】\[\]<>《》]+/g, "");
    return remaining.length <= 4;
  };
  const isProtectedLine = (line) => authorHeading.test(line) || preservedInteraction.test(line) || chapterHeading.test(line);
  const removalMarker = (line) => {
    if (line.trim().length > maxCandidateLength || isProtectedLine(line)) return -1;
    const directive = firstDirectiveMatch(line);
    if (directive) return directive.index;
    const address = webAddress.exec(line);
    if (!address) return -1;
    const label = siteLabel.exec(line);
    const addressLabel = bracketedAddressDirective.exec(line);
    const pairedLabel = label && label.index <= address.index && address.index - label.index <= 96;
    const signals = signalCount(line);
    if ((pairedLabel && signals >= 1) || signals >= 3 || addressDirective.test(line) || isStandaloneAddress(line, address)) {
      const indexes = [label?.index, addressLabel?.index, address.index].filter((index) => Number.isFinite(index));
      return Math.min(...indexes);
    }
    return -1;
  };
  const linkedPromotionAhead = (source, afterLine) => {
    // Stay in the same paragraph and stop at a chapter heading. This prevents
    // a site label from swallowing unrelated content farther down the file.
    const sameParagraph = source.slice(afterLine, afterLine + 460).split(/\n[ \t　]*\n/, 1)[0] || "";
    const candidates = sameParagraph.split("\n").filter((line) => line.trim()).slice(0, 2);
    return candidates.some((line) => !chapterHeading.test(line) && removalMarker(line) >= 0);
  };
  const removePromotionTail = (line, markerIndex) => {
    const tail = line.slice(markerIndex);
    const sentenceEnd = tail.search(/[。！？]/);
    const removeEnd = sentenceEnd >= 0 ? markerIndex + sentenceEnd + 1 : line.length;
    const prefix = line.slice(0, markerIndex).replace(/[ \t　]+$/, "");
    const suffix = line.slice(removeEnd).replace(/^[ \t　]+/, "");
    return { text: `${prefix}${suffix}`, removed: removeEnd - markerIndex };
  };

  const cleaned = sourceText.replace(/[^\n]+/g, (line, offset, source) => {
    const separator = source.slice(previousLineEnd, offset);
    previousLineEnd = offset + line.length;
    if (/\n[ \t　]*\n/.test(separator)) { authorParagraph = false; continuationLines = 0; }
    if (chapterHeading.test(line)) { authorParagraph = false; continuationLines = 0; return line; }
    if (authorHeading.test(line)) { authorParagraph = true; continuationLines = 0; return line; }
    if (authorParagraph || preservedInteraction.test(line)) { continuationLines = 0; return line; }

    const label = siteLabel.exec(line);
    let markerIndex = removalMarker(line);
    if (markerIndex < 0 && label && linkedPromotionAhead(source, offset + line.length)) markerIndex = label.index;
    if (markerIndex >= 0) {
      // An injected label or directive can follow real prose. Preserve the
      // prefix, then remove only the third-party promotion tail.
      const result = removePromotionTail(line, markerIndex);
      if (result.removed > 0) { blocks += 1; characters += result.removed; }
      continuationLines = 2;
      return result.text;
    }

    if (continuationLines > 0 && continuationPromotion.test(line) && line.trim().length <= maxCandidateLength) {
      blocks += 1;
      characters += line.length;
      continuationLines -= 1;
      return "";
    }
    if (line.trim()) continuationLines = 0;
    return line;
  });

  return { text: cleaned.replace(/\n{3,}/g, "\n\n"), blocks, characters };
}

function parseChapters(text) {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const heading = /^[ \t　]*((?:(?:第[ \t　]*[〇零一二三四五六七八九十百千万两0-9]+[ \t　]*(?:章|节|卷|回|部|篇|集|话))(?:[ \t　]*[：:、.\-—][ \t　]*.*|[ \t　]+.*)?|(?:楔子|序章|序言|引子|前言|后记|尾声|番外)(?:[ \t　]*[：:、.\-—][ \t　]*.*|[ \t　]+.*)?))[ \t　]*$/gm;
  const matches = [...normalized.matchAll(heading)].filter((match) => match[1].trim().length <= 90);
  if (!matches.length) return [{ title: "正文", text: normalized }];
  const chapters = [];
  if (matches[0].index > 0 && normalized.slice(0, matches[0].index).trim()) chapters.push({ title: "前言", text: normalized.slice(0, matches[0].index).trim() });
  matches.forEach((match, index) => {
    const end = index + 1 < matches.length ? matches[index + 1].index : normalized.length;
    chapters.push({ title: match[1].trim(), text: normalized.slice(match.index + match[0].length, end).trim() || "暂无正文。" });
  });
  return chapters;
}

function detectTextEncoding(sample, requestedEncoding) {
  if (requestedEncoding !== "auto") return requestedEncoding;
  if (sample[0] === 0xff && sample[1] === 0xfe) return "utf-16le";
  if (sample[0] === 0xfe && sample[1] === 0xff) return "utf-16be";
  try {
    // Streaming avoids treating a valid multi-byte Chinese character cut at
    // the sample boundary as malformed UTF-8.
    new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: true });
    return "utf-8";
  } catch {
    try { new TextDecoder("gb18030"); return "gb18030"; }
    catch { throw createImportError("encoding"); }
  }
}

function looksLikeBinary(text) {
  const sample = text.slice(0, 12000);
  if (!sample) return false;
  const controls = (sample.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
  return controls > Math.max(12, sample.length * 0.01);
}

async function readTextFile(file, requestedEncoding, onProgress) {
  let sample;
  try {
    sample = new Uint8Array(await file.slice(0, Math.min(file.size, IMPORT_SAMPLE_BYTES)).arrayBuffer());
  } catch {
    throw createImportError("unreadable");
  }
  const encoding = detectTextEncoding(sample, requestedEncoding);
  let decoder;
  try {
    decoder = new TextDecoder(encoding);
  } catch {
    throw createImportError("encoding");
  }
  const chunks = [];
  let offset = 0;
  try {
    while (offset < file.size) {
      const end = Math.min(file.size, offset + IMPORT_CHUNK_BYTES);
      const bytes = await file.slice(offset, end).arrayBuffer();
      chunks.push(decoder.decode(bytes, { stream: end < file.size }));
      offset = end;
      onProgress(12 + Math.round((offset / file.size) * 60), `正在读取正文 · ${encodingName(encoding)}`);
      if (file.size > IMPORT_CHUNK_BYTES) await yieldToBrowser();
    }
  } catch (error) {
    if (error?.code) throw error;
    throw createImportError("unreadable");
  }
  const text = chunks.join("").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const replacementCount = (text.match(/\uFFFD/g) || []).length;
  if (looksLikeBinary(text)) throw createImportError("binary");
  if (replacementCount > Math.max(12, text.length * 0.008)) throw createImportError("encoding");
  return { text, encoding };
}

async function textFingerprint(text, onProgress) {
  let primary = 2166136261;
  let secondary = 0x9e3779b9;
  const blockSize = 360000;
  for (let start = 0; start < text.length; start += blockSize) {
    const end = Math.min(text.length, start + blockSize);
    for (let index = start; index < end; index += 1) {
      const code = text.charCodeAt(index);
      primary = Math.imul(primary ^ code, 16777619);
      secondary = Math.imul(secondary ^ code, 0x5bd1e995);
    }
    onProgress(76 + Math.round((end / text.length) * 13));
    if (end < text.length) await yieldToBrowser();
  }
  return `${text.length}-${(primary >>> 0).toString(36)}-${(secondary >>> 0).toString(36)}`;
}

function yieldToBrowser() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

function makeTextPreview(text) {
  const clean = text.replace(/\n{3,}/g, "\n\n").trim();
  return clean.length > 180 ? `${clean.slice(0, 180).trim()}……` : clean;
}

function importedTitle(baseTitle) {
  if (!library.some((book) => book.title === baseTitle)) return baseTitle;
  let number = 2;
  while (library.some((book) => book.title === `${baseTitle}（导入 ${number}）`)) number += 1;
  return `${baseTitle}（导入 ${number}）`;
}

function cleanBookMetadataValue(value, fallback = "") {
  const cleaned = String(value || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/^[\s《》【】\[\]()（）_-]+|[\s《》【】\[\]()（）_-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned && cleaned.length <= 100 ? cleaned : fallback;
}

function inferBookMetadata(fileName, text) {
  const rawFileTitle = String(fileName || "").replace(/\.txt$/i, "").trim() || "未命名小说";
  let title = rawFileTitle;
  let author = "";
  const filenamePatterns = [
    /^《([^》]{1,80})》\s*(?:作者|作\s*者)\s*[：:]\s*([^【\[(（]{1,60})/i,
    /^(.{1,80}?)\s*[（(]\s*(?:作者|作\s*者)\s*[：:]\s*([^）)]{1,60})[）)]/i,
    /^(.{1,80}?)[\s._-]+(?:作者|作\s*者)\s*[：:_-]*\s*([^【\[(（]{1,60})/i
  ];
  for (const pattern of filenamePatterns) {
    const match = rawFileTitle.match(pattern);
    if (!match) continue;
    title = match[1];
    author = match[2];
    break;
  }
  const sample = String(text || "").slice(0, 5000);
  const contentTitle = sample.match(/^(?:书名|作品名)\s*[：:]\s*([^\n]{1,100})\s*$/im)?.[1];
  const contentAuthor = sample.match(/^(?:作者|作\s*者)\s*[：:]\s*([^\n]{1,80})\s*$/im)?.[1];
  if (contentTitle) title = contentTitle;
  if (contentAuthor) author = contentAuthor;
  title = cleanBookMetadataValue(title, "未命名小说")
    .replace(/[\s_-]*(?:完本|全本|全集|精校版?|校对版|未删减版|TXT版)\s*$/i, "")
    .trim() || "未命名小说";
  author = cleanBookMetadataValue(author, "未知作者")
    .replace(/\s*(?:著|作品)\s*$/i, "")
    .trim() || "未知作者";
  return { title: title.slice(0, 80), author: author.slice(0, 60) };
}

picker.addEventListener("change", () => {
  const file = picker.files?.[0];
  if (file) void startImport(file);
});

backupPicker?.addEventListener("change", () => {
  const file = backupPicker.files?.[0];
  if (file) void prepareBackupRestore(file);
});

function showToast(message) {
  let toast = document.querySelector(".toast");
  if (!toast) { toast = document.createElement("div"); toast.className = "toast"; document.body.append(toast); }
  toast.textContent = message; requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") updateProgress(true);
});
window.addEventListener("pagehide", () => updateProgress(true));
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
initializeBatteryStatus();
render();
libraryReadyPromise = hydrateLibrary();
QrxSources.ready.then(() => {
  if (view === 'search' || view === 'settings') render();
});
window.addEventListener('qrx-connection-change', () => {
  resetSearch();
  cancelRemoteChapterRead();
  sourceConnection.message = '';
  if (view === 'search' || view === 'settings') render();
});
