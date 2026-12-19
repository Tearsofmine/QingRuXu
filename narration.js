// On-device only. Never fall back to the browser's unqualified default voice.
(() => {
  "use strict";
  const rates = [0.75, 1, 1.25, 1.5, 1.75, 2];
  const prefKey = "qingruxu-narration-v1";

  function localVoices(synth) {
    try {
      const score = (v) => /^zh[-_]?(CN|Hans)/i.test(v.lang) ? 0 :
        /^(zh|yue|cmn)/i.test(v.lang) ? 1 : 2;
      return synth.getVoices().filter(v => v.localService === true)
        .sort((a,b) => score(a) - score(b));
    } catch { return []; }
  }

  // Short utterances avoid the long text limit of some mobile speech engines.
  // Keep UTF-16 offsets to highlight the original passage without inserting HTML.
  function segments(text, prefix = "") {
    let dialogue = false;
    for (const c of prefix) {
      if (/[“「『]/.test(c)) dialogue = true;
      else if (/[”」』]/.test(c)) dialogue = false;
      else if (c === '"') dialogue = !dialogue;
    }
    const items = [];
    let start = 0, i = 0;
    function flush() {
      const raw = text.slice(start, i);
      const line = raw.trim();
      if (line && /[\p{L}\p{N}]/u.test(line)) {
        items.push({ text: line, dialogue, start: start + raw.indexOf(line) });
      }
      start = i;
    }
    for (const c of text) {
      const opening = /[“「『]/.test(c) || (c === '"' && !dialogue);
      const closing = /[”」』]/.test(c) || (c === '"' && dialogue);
      if (opening) { flush(); dialogue = true; }
      i += c.length;
      if (closing) { flush(); dialogue = false; }
      else if (/[。！？；!?\n]/.test(c) && !/[”」』"]/.test(text[i] || "")) flush();
      else if (i - start >= 64 || (i - start >= 36 && /[、，,\s]/.test(c))) flush();
    }
    flush();
    return items;
  }

  // Pause by cancelling and replaying the current sentence. Native pause/resume
  // may leave iOS speech synthesis permanently silent after an interruption.
  function createPlayer({synth, utterance, voiceFor, readPage, advance, aligned, changed, finish}) {
    let parts = [], cursor = 0, current = null, playing = false, watchdog;
    function cancel() {
      const old = current;
      current = null;
      clearTimeout(watchdog);
      if (old) { try { synth.cancel(); } catch {} }
    }
    function stop(message) {
      playing = false;
      cancel();
      parts = [];
      cursor = 0;
      finish(message);
    }
    function pause() {
      if (!playing) return;
      playing = false;
      cancel();
      changed();
    }
    function speak() {
      if (!playing || !aligned()) return stop();
      const part = parts[cursor];
      if (!part) return stop("当前页没有可朗读的文字");
      const voice = voiceFor(part.dialogue);
      if (voice?.localService !== true) return stop("本机声音不可用，请重新选择");
      try {
        const req = utterance(part.text);
        req.voice = voice;
        req.lang = voice.lang;
        req.onend = () => {
          if (current !== req) return;
          current = null;
          clearTimeout(watchdog);
          if (!playing || !aligned()) return stop();
          if (++cursor === parts.length) {
            const message = advance();
            if (message) return stop(message);
            parts = readPage();
            cursor = 0;
          }
          speak();
        };
        req.onerror = () => {
          if (current === req) stop("朗读中断，请检查本机声音或切换声线");
        };
        current = req;
        changed();
        watchdog = setTimeout(() => {
          if (current === req) stop("本机语音未响应，请重新开始");
        }, 65000);
        synth.speak(req);
      } catch { stop("无法启动朗读，请检查设备语音设置"); }
    }
    function play() {
      if (playing) return;
      if (!parts.length) parts = readPage();
      playing = true;
      speak();
    }
    return { play, pause, stop, get part(){return parts[cursor];}, get playing(){return playing;} };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {localVoices, segments, createPlayer};
    return;
  }

  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(prefKey)) || {}; } catch {}
  let rate = rates.includes(prefs.rate) ? prefs.rate : 1;
  let narrator = String(prefs.narrator || ""), actor = String(prefs.actor || "");
  let synth;
  try { synth = window.speechSynthesis; } catch {}
  const supported = Boolean(synth?.speak && window.SpeechSynthesisUtterance);
  let panel, position, mini, highlight, sleepTimer, sleepUntil = 0, tick;

  function snapshot() {
    const book = currentBook();
    const chapter = book.chapters[reader.chapter];
    const pages = paginate(chapter.text, settings.fontSize, chapter.title);
    position = { book, chapter: reader.chapter, page: reader.page, pages };
  }
  function aligned() {
    return view === "reader" && position && currentBook() === position.book &&
      reader.chapter === position.chapter && reader.page === position.page &&
      document.querySelector("#reader-page .reader-text")?.textContent === position.pages[position.page];
  }
  function readPage() {
    const {book, chapter, page, pages} = position;
    const text = book.chapters[chapter].text;
    if (!text.trim()) return [];
    const offset = pageStartOffset(text, pages, page);
    return segments(pages[page], text.slice(Math.max(0,offset - 4096),offset));
  }
  function advance() {
    const {book, chapter, page, pages} = position;
    if (Qrx38.previewing()) return "回顾页已读完，听书已停止";
    if (remoteReadRequest.controller) return "正在切换章节，已停止听书";
    if (page < pages.length - 1) reader.page++;
    else {
      const next = book.chapters[chapter + 1];
      if (!next) return "本书已读完";
      if (!next.text?.trim()) return "下一章尚未缓存，已停止听书";
      reader.page = 0;
      reader.chapter++;
    }
    reader.transitionDirection = "next";
    setReaderAnchorFromPage(book);
    snapshot();
    updateProgress();
    QrxUpgrades.renderPage();
    return "";
  }
  function voiceKey(v) { return JSON.stringify([v.voiceURI, v.name, v.lang]); }
  const player = createPlayer({
    synth, readPage, advance, aligned, changed:refresh, finish,
    voiceFor: dialogue => localVoices(synth).find(v => voiceKey(v) === (dialogue && actor || narrator)),
    utterance(text) {
      const req = new SpeechSynthesisUtterance(text);
      req.rate = rate;
      return req;
    }
  });
  function mark() {
    if (highlight?.isConnected) {
      const box = highlight.parentNode;
      highlight.replaceWith(document.createTextNode(highlight.textContent));
      box.normalize();
    }
    highlight = null;
    if (!player.playing || !player.part) return;
    const box = document.querySelector("#reader-page .reader-text");
    if (!box || box.textContent !== position.pages[position.page]) return;
    const {text, start} = player.part;
    const page = box.textContent;
    highlight = document.createElement("mark");
    highlight.className = "narrating-text";
    highlight.textContent = text;
    box.replaceChildren(page.slice(0,start),highlight,page.slice(start+text.length));
  }
  function closePanel() {
    if (!panel) return;
    panel.close?.();
    panel.remove();
    panel = null;
    clearInterval(tick);
    refresh();
  }
  function finish(message) {
    clearTimeout(sleepTimer);
    sleepUntil = 0;
    position = null;
    mini?.remove();
    mini = null;
    document.body.classList.remove("qrx-listening");
    closePanel();
    mark();
    if (message) showToast(message);
  }
  function setSleep(minutes) {
    clearTimeout(sleepTimer);
    sleepUntil = 0;
    if (minutes) {
      sleepUntil = Date.now() + minutes * 60000;
      sleepTimer = setTimeout(() => player.stop("已到定时时间，听书结束"), minutes * 60000);
    }
  }
  function toggle() {
    if (!aligned()) return player.stop();
    if (player.playing) player.pause();
    else {
      const minutes = Number(panel?.querySelector("[name=timer]")?.value);
      if (minutes > 0 && !sleepUntil) setSleep(minutes);
      player.play();
      if (player.playing) closePanel();
    }
  }
  function updateStatus() {
    if (!panel) return;
    const label = player.playing ? "正在朗读" : player.part ? "已暂停 · 继续时从本句重读" : "从当前页开始";
    const rest = sleepUntil ? " · 剩余 " + Math.max(1,Math.ceil((sleepUntil-Date.now())/60000)) + " 分钟" : "";
    panel.querySelector("[data-status]").textContent = label + rest;
    panel.querySelector("[data-caption]").textContent = player.part?.text || position.book.chapters[position.chapter].title;
  }
  function refresh() {
    mark();
    const showMini = Boolean(player.part && !panel && !reader.menuOpen && !reader.sheetOpen && position);
    document.body.classList.toggle("qrx-listening",showMini);
    if (!showMini) { mini?.remove(); mini = null; }
    else {
      if (!mini) {
        mini = document.createElement("div");
        mini.className = "qrx-mini";
        mini.innerHTML = '<button data-toggle></button><button aria-label="打开听书控制" data-open>听书</button>';
        mini.querySelector("[data-toggle]").onclick = toggle;
        mini.querySelector("[data-open]").onclick = open;
        document.body.append(mini);
      }
      mini.classList.toggle("night", settings.theme === "night");
      const button = mini.querySelector("[data-toggle]");
      button.textContent = player.playing ? "Ⅱ" : "▶";
      button.setAttribute("aria-label",player.playing ? "暂停听书" : "继续听书");
    }
    if (!panel) return;
    updateStatus();
    panel.querySelector("[data-play]").textContent = player.playing ? "暂停" : player.part ? "继续听书" : "开始听书";
    panel.querySelector("[data-stop]").disabled = !player.part;
  }
  function voicesChanged() {
    if (!panel) return;
    const voices = supported ? localVoices(synth) : [];
    const first = panel.querySelector("[name=narrator]");
    const second = panel.querySelector("[name=actor]");
    first.replaceChildren();
    second.replaceChildren(new Option("同旁白", ""));
    for (const v of voices) {
      const label = v.name + " · " + v.lang;
      first.add(new Option(label,voiceKey(v)));
      second.add(new Option(label,voiceKey(v)));
    }
    if (voices.length) {
      if (!voices.some(v => voiceKey(v) === narrator)) narrator = voiceKey(voices[0]);
      if (!voices.some(v => voiceKey(v) === actor)) actor = "";
      first.value = narrator;
      second.value = actor;
    } else first.add(new Option("无本机声音",""));
    first.disabled = second.disabled = panel.querySelector("[data-play]").disabled = !voices.length;
    panel.querySelector("[data-note]").textContent = !supported ? "当前浏览器不支持朗读，请在 Safari 中打开。" :
      !voices.length ? "暂未检测到本机声音。请在系统辅助功能中下载中文声音后重试。" :
      Qrx38.previewing() ? "回顾时仅读当前页。仅用本机声音，切到后台会暂停。" :
      "仅用本机声音，读到未缓存章节时停止。切到后台会暂停。";
    panel.querySelector("[data-retry]").hidden = !supported || Boolean(voices.length);
  }
  function open() {
    if (view !== "reader" || !currentBook() || panel) return;
    if (reader.menuOpen) {
      reader.menuOpen = reader.settingsOpen = false;
      render();
    }
    snapshot();
    panel = document.createElement("dialog");
    panel.className = "qrx-narration" + (settings.theme === "night" ? " night" : "");
    panel.setAttribute("aria-labelledby","narration-title");
    panel.innerHTML = `
      <div class="narration-head"><h2 id="narration-title">听书</h2><button data-close aria-label="收起听书面板">×</button></div>
      <div class="narration-preview"><div data-status></div><div data-caption></div></div>
      <label>旁白<select name="narrator"></select></label>
      <label>对话<select name="actor"></select></label>
      <label>语速<select name="rate">${rates.map(n => '<option value="'+n+'">'+n+' 倍</option>').join("")}</select></label>
      <label>定时关闭<select name="timer"><option value="0">不开启</option>
        <option value="10">10 分钟</option><option value="20">20 分钟</option>
        <option value="30">30 分钟</option><option value="60">60 分钟</option></select></label>
      <p data-note role="status"></p><button data-retry>重新检测</button>
      <div class="narration-buttons"><button data-stop>停止</button><button data-play></button></div>`;
    document.body.append(panel);
    panel.querySelector("[name=rate]").value = rate;
    if (sleepUntil) {
      const timer = panel.querySelector("[name=timer]");
      timer.add(new Option("计时中","-1"));
      timer.value = "-1";
    }
    panel.onchange = e => {
      const el = e.target;
      if (el.name === "timer") {
        if (el.value === "-1") return;
        el.querySelector('option[value="-1"]')?.remove();
        if (player.part) setSleep(Number(el.value));
        updateStatus();
        return;
      }
      if (el.name === "rate") rate = Number(el.value);
      if (el.name === "narrator") narrator = el.value;
      if (el.name === "actor") actor = el.value;
      try { localStorage.setItem(prefKey,JSON.stringify({rate,narrator,actor})); } catch {}
      if (player.playing) { player.pause(); player.play(); }
    };
    panel.querySelector("[data-retry]").onclick = voicesChanged;
    panel.querySelector("[data-play]").onclick = toggle;
    panel.querySelector("[data-stop]").onclick = () => player.stop();
    function dismiss() { if (player.part) closePanel(); else player.stop(); }
    panel.querySelector("[data-close]").onclick = dismiss;
    panel.oncancel = e => { e.preventDefault(); dismiss(); };
    panel.onclick = e => { if (e.target === panel && e.clientY < panel.getBoundingClientRect().top) dismiss(); };
    voicesChanged();
    refresh();
    tick = setInterval(updateStatus,10000);
    if (panel.showModal) panel.showModal(); else panel.setAttribute("open","");
  }
  function sync() {
    if (!position) return;
    if (!aligned()) return player.stop();
    if (reader.menuOpen || reader.sheetOpen) player.pause();
    refresh();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) player.pause();
    else if (sleepUntil && Date.now() >= sleepUntil) player.stop("已到定时时间，听书结束");
  });
  window.addEventListener("pagehide", () => player.stop());
  synth?.addEventListener?.("voiceschanged",voicesChanged);
  window.QrxNarration = {open, sync, stop: () => player.stop()};
})();
