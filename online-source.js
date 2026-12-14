/* Private HTTPS client. The key is never bundled, rendered, or exported. */
globalThis.QrxSources = (() => {
  const API = 'https://qingruxu.onrender.com';
  const KEY = 'qingruxu-private-source-token-v1';
  let connecting = null, generation = 0;
  const valid = value => /^[A-Za-z0-9+/_=-]{32,256}$/.test(value || '') && new Set(value).size >= 8;
  const searchCache = new Map();
  let sourceList, pendingList, session = '', restoring = true;
  function localKey() {
    try { return localStorage.getItem(KEY); } catch { return null; }
  }
  // Kept apart from the library so a book backup never contains a credential.
  function deviceKey(value) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('qingruxu-connection', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('settings');
      request.onerror = request.onblocked = () => reject(new Error('无法访问连接设置'));
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction('settings', value === undefined ? 'readonly' : 'readwrite');
          const store = tx.objectStore('settings');
          const op = value === undefined ? store.get(KEY) : value ? store.put(value, KEY) : store.delete(KEY);
          tx.oncomplete = () => resolve(op.result);
          tx.onabort = () => reject(tx.error);
        } catch (err) { reject(err); }
        finally { db.close(); }
      };
    });
  }
  function writeLocal(value) {
    try {
      if (value) localStorage.setItem(KEY, value);
      else localStorage.removeItem(KEY);
      return true;
    } catch { return false; }
  }
  function resetSession(value) {
    session = value;
    pendingList = sourceList = null;
    searchCache.clear();
  }
  async function restore() {
    const task = generation;
    const local = localKey();
    const stored = await deviceKey().catch(() => null);
    if (task !== generation) return;
    const value = valid(local) ? local : valid(stored) ? stored : '';
    if (!value) return;
    resetSession(value);
    if (local !== value) writeLocal(value);
    if (stored !== value) await deviceKey(value).catch(() => {});
  }
  const ready = restore().finally(() => { restoring = false; });
  window.addEventListener('storage', event => {
    if (event.key !== KEY && event.key !== null) return;
    generation++;
    connecting?.abort();
    resetSession(valid(event.newValue) ? event.newValue : '');
    window.dispatchEvent(new Event('qrx-connection-change'));
  });
  function savedToken() { return session || (restoring && valid(localKey()) ? localKey() : ''); }
  async function response(route, signal, token) {
    await ready;
    token ??= savedToken();
    if (!valid(token)) throw new Error('请先到“我的 → 私人书源”填写访问密钥；本地小说仍可阅读');
    const timeout = AbortSignal.timeout(150000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let r;
    const retry = route === 'sources' || route.startsWith('search?');
    for (let attempt = 0; ; attempt++) {
      try {
        r = await fetch(`${API}/qrx-api/${route}`, { signal:combined, credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer', headers:{'X-Qrx-Client':'1', Authorization:`Bearer ${token}`} });
        if (!retry || attempt || ![502,503,504].includes(r.status)) break;
        await r.body?.cancel();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (timeout.aborted) throw new Error('后台响应超时，请稍后重试。本地小说仍可阅读。');
        if (!retry || attempt || !navigator.onLine) throw new Error('暂时连不上书源，请检查网络后重试。无需重填密钥。');
      }
      await new Promise(resolve => setTimeout(resolve, 600));
      combined.throwIfAborted();
    }
    if (r.status === 401) throw Object.assign(new Error('访问密钥不正确或已更换，请在“我的 → 私人书源”更新。'), {auth:true});
    if (r.status === 403) throw new Error('后台拒绝了当前网页来源，请检查 QRX_ALLOWED_ORIGIN 配置');
    if (r.status === 429) throw new Error('请求较多，请稍后再试');
    if (!r.headers.get('content-type')?.includes('application/')) throw new Error('后台可能正在唤醒或暂不可用，请稍后重试');
    if (!r.ok) {
      if (r.status >= 500) throw new Error('书源暂时无法读取，请稍后重试或换一个渠道');
      throw new Error(r.status === 410 ? '预览已过期或后台已重启，请重新预览' : '书源请求无效，请重新搜索或预览');
    }
    return r;
  }
  async function json(route, signal, token) { const r = await response(route,signal,token); try { return await r.json(); } catch { throw new Error('后台响应格式异常，请稍后重试'); } }
  function validateSources(data) { if (!Array.isArray(data?.sources) || !data.sources.length || data.sources.some(s => !s.id || s.freeOnly !== true)) throw new Error('后台没有返回有效的免费书源列表'); return data; }
  async function connect(value) {
    await ready;
    const token = String(value || '').trim() || savedToken();
    if (!valid(token)) throw new Error('请粘贴 Render 中生成的 QRX_API_TOKEN，至少 32 位；不要把密钥发到聊天或公开仓库');
    connecting?.abort(); const controller = new AbortController(); connecting = controller; const task = ++generation;
    pendingList = null;
    try {
      const data = validateSources(await json('sources',controller.signal,token));
      controller.signal.throwIfAborted(); if (task !== generation) throw new Error('连接已取消');
      const mirrored = await deviceKey(token).then(() => true, () => false);
      if (task !== generation) throw new Error('连接已取消');
      const local = writeLocal(token);
      if (!local && !mirrored) throw new Error('无法在本机保存密钥，请检查网站存储权限。');
      if (!local) writeLocal('');
      resetSession(token);
      sourceList = data.sources;
      return { count:data.sources.length };
    } finally { if (connecting === controller) connecting = null; }
  }
  async function forget() {
    generation++;
    connecting?.abort();
    resetSession('');
    const cleared = writeLocal('');
    await deviceKey(null);
    if (!cleared) throw new Error('清除失败');
  }
  const configuration = () => ({ url:API, configured:Boolean(savedToken()), restoring });
  async function list() {
    await ready;
    if (sourceList) return {sources:sourceList};
    if (!pendingList) {
      const task = generation;
      pendingList = json('sources').then(validateSources).then(data => {
        if (task !== generation) throw new Error('连接已变更，请重新搜索');
        sourceList = data.sources;
        return data;
      }).finally(() => { if (task === generation) pendingList = null; });
    }
    return pendingList;
  }
  async function search(q, signal, onUpdate = () => {}) {
    const task = generation;
    const {sources} = await list();
    signal.throwIfAborted();
    if (task !== generation) throw new Error('连接已变更，请重新搜索');
    const outcomes = [];
    const snapshot = () => ({outcomes:[...outcomes],results:outcomes.flatMap(o => o.results),total:sources.length});
    await Promise.all(sources.map(async source => {
      const key = JSON.stringify([source.id,q]);
      const cached = searchCache.get(key);
      let row;
      if (cached?.until > Date.now()) row = cached.row;
      else {
        try {
          const data = await json(`search?${new URLSearchParams({q,sources:source.id})}`,signal);
          row = data.outcomes?.find(o => o.id === source.id);
          if (!row || !Array.isArray(row.results)) throw new Error('书源返回的结果不完整，请重试。');
          if (row.status === 'ok' && row.results.length && !signal.aborted && task === generation) {
            if (searchCache.size >= 24) searchCache.delete(searchCache.keys().next().value);
            searchCache.set(key,{row,until:Date.now()+180000});
          }
        } catch (error) {
          if (error.auth || signal.aborted) throw error;
          row = {id:source.id,name:source.name || source.id,status:'error',error:error.message,results:[]};
        }
      }
      signal.throwIfAborted();
      if (task !== generation) throw new Error('连接已变更，请重新搜索');
      outcomes.push(row);
      if (outcomes.length < sources.length) onUpdate(snapshot());
    }));
    return snapshot();
  }
  const prepare = (item,signal) => json(`preview?${new URLSearchParams({source:item.sourceId,id:item.id})}`,signal);
  const catalog = (book,signal) => json(`catalog?${new URLSearchParams({source:book.remoteSource,book:book.remoteBookId})}`,signal);
  async function chapter(book,entry,signal) {
    const result = await json(`chapter?${new URLSearchParams({source:book.remoteSource,book:book.remoteBookId,chapter:entry.sourceChapterId})}`,signal);
    if(result.sourceChapterId !== entry.sourceChapterId || typeof result.text !== 'string' || !result.text.trim()) throw new Error('没有收到正确的章节正文，阅读位置已保留');
    return result;
  }
  async function download(preview,signal,onProgress=()=>{}) {
    const r=await response(`download?${new URLSearchParams({id:preview.previewId})}`,signal);
    if(!r.headers.get('content-type')?.includes('application/x-ndjson'))throw new Error('服务返回的不是正文数据');
    const reader=r.body.getReader(), decoder=new TextDecoder();let buffer='',book=null,size=0;
    function consume(line){if(!line.trim())return;const item=JSON.parse(line);if(item.type==='error')throw new Error('书源没有返回完整正文，请重新预览后再试');if(item.type==='progress')onProgress(item.progress);if(item.type==='book')book=item.book;}
    try {
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>64*1024*1024)throw new Error('下载内容超出本版容量');buffer+=decoder.decode(value,{stream:true});let end;while((end=buffer.indexOf('\n'))!==-1){consume(buffer.slice(0,end));buffer=buffer.slice(end+1);}}
      buffer+=decoder.decode();consume(buffer);signal?.throwIfAborted();
      const online=['tadu','zongheng','sudugu','bqquge'].includes(book?.remoteSource)&&/^\d{1,10}$/.test(book.remoteBookId||'');
      if(!book||!Array.isArray(book.chapters)||!book.chapters.length||book.chapters.some(c=>typeof c.text!=='string'||(!online&&!c.text.trim())||(online&&!/^\d{1,20}$/.test(c.sourceChapterId||'')))||!book.chapters[0].text.trim())throw new Error('没有收到有效的目录与首章，未加入书架');
      return book;
    } finally { await reader.cancel().catch(()=>{}); }
  }
  return { ready,get available(){return Boolean(savedToken());},configuration,connect,forget,list,search,prepare,download,chapter,catalog };
})();
