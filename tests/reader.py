"""Mobile interactions on a local static checkout. CHROMIUM_PATH overrides system Chromium."""
import os
import shutil
import threading
from pathlib import Path
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(browser, url, width, height):
    c = browser.new_context(is_mobile=True, has_touch=True, viewport=dict(width=width, height=height),
                            service_workers="block", locale="zh-CN")
    errors = []
    c.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    p = c.new_page()
    p.set_default_timeout(3500)
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.goto(url)
    p.wait_for_function("libraryReady")
    p.evaluate("""async () => {
      library = [{id:'test1',title:'烟雨渡口',author:'佚名',chapters:[
        {title:'第一章 旧桥',text:'林风说：“江边的灯亮了。”\\n苏晚答道：“林风，我们去桥上吧。”\\n林风把旧船票交给苏晚。'},
        {title:'第二章 来信',text:'林风告诉苏晚，船上有一封信。\\n苏晚笑道：“林风，你终于回来了。”'},
        {title:'第三章 归航',text:'绝不提前出现。'+'远处传来轻轻的歌声。'.repeat(100)},
        {title:'第四章 未读',text:'绝不提前出现的尾声。'}],
        bookmarks:[], progress:0, readingPosition:{chapter:2,charOffset:0,page:0}}];
      await persist(); await openBook('test1');
    }""")
    def snap(name):
        if os.getenv("SCREEN_DIR"):
            p.screenshot(path=str(Path(os.environ['SCREEN_DIR']) / f"{name}-{width}.png"))
    def fits(sel):
        assert p.eval_on_selector(sel, "e => e.scrollWidth <= e.clientWidth + 1"), sel
    def menu():
        if not p.evaluate('reader.menuOpen'):
            p.touchscreen.tap(width // 2, height // 2)
        p.wait_for_selector('.reader-top-menu.open')
        fits('.reader-top-menu')
    menu()
    p.click('[data-reader-action=toggle-bookmark]')
    p.wait_for_function('currentBook().bookmarks.length === 1')
    p.wait_for_selector('.reader-bookmark-action.active')
    snap('menu')
    p.click('[data-reader-action=recall]')
    p.wait_for_selector('.r-passage')
    fits('.r-scroll')
    assert '绝不提前' not in p.inner_text('.r-panel')
    snap('recap')
    p.click('[data-panel=people]')
    p.fill('.r-find input','林风')
    p.click('.r-find button')
    assert '范围内初见' in p.inner_text('.r-panel')
    fits('.r-scroll')
    p.wait_for_selector('.r-network')
    snap('people')
    p.locator('.r-network [data-name]').first.click()
    assert p.input_value('.r-find input') == '苏晚'
    p.click('[data-panel=ask]')
    p.fill('.qa-field','林风和苏晚是什么关系？')
    p.click('.qa-send')
    p.wait_for_selector('.qa-hit')
    assert '绝不提前' not in p.inner_text('.qa')
    snap('ask')
    p.locator('.qa-hit').first.click()
    p.wait_for_selector('[data-return]')
    assert p.evaluate('reader.chapter < 2 && Qrx38.previewing()')
    p.evaluate("async () => {updateProgress(true); await libraryWriteQueue}")
    assert p.evaluate('async () => (await readLibraryFromDatabase()).books[0].readingPosition.chapter === 2')
    p.click('[data-return]')
    p.wait_for_function('reader.chapter === 2 && !Qrx38.previewing()')
    menu()
    p.click('[data-reader-action=narrate]')
    p.wait_for_selector('.qrx-narration')
    fits('.qrx-narration')
    snap('audio')
    p.click('.qrx-narration [data-close]')
    p.evaluate('nextPage()')
    p.click('[data-reader-action=back]')
    p.click('[data-nav=settings]')
    snap('settings')
    p.click('[data-journal=stats]')
    fits('.qrx-journal')
    snap('calendar')
    for period in ('year','month','week'):
        p.click('[data-period='+period+']')
        fits('.qrx-journal')
    p.click('[data-tab=quotes]')
    snap('quotes')
    p.locator('[data-card]').first.click()
    p.wait_for_function("document.querySelector('.jr-preview img').naturalWidth === 1080")
    p.click('[data-style=warm]')
    snap('card')
    p.click('[data-done]')
    p.locator('[data-quote]').first.click()
    p.wait_for_selector('[data-return]')
    assert p.evaluate("reader.page === 0 && currentBook().readingPosition.page === 1")
    p.click('[data-stay]')
    assert p.evaluate('currentBook().readingPosition.page === 0')
    p.evaluate("readerAction('toggle-theme')")
    menu()
    p.click('[data-reader-action=recall]')
    p.wait_for_selector('.r-panel.theme-night')
    snap('night')
    p.click('[data-finish]')
    p.evaluate('goToChapter(0)')
    menu()
    p.click('[data-reader-action=recall]')
    p.wait_for_selector('.r-empty')
    p.click('[data-finish]')
    menu()
    p.click('[data-reader-action=pick-quote]')
    p.click('[data-part="0"]')
    p.click('[data-part="1"]')
    snap('pick')
    p.click('[data-save]')
    p.wait_for_selector('.r-picker',state='detached')
    assert p.evaluate("""() => {
        const b = currentBook();
        const m = b.bookmarks.at(-1);
        const restored = sanitizeBackupBook(b).bookmarks.at(-1);
        return m.kind === 'quote' && restored.kind === 'quote' &&
          restored.excerpt === b.chapters[0].text.split('\\n').slice(0,2).join('\\n');
    }""")
    p.click('[data-reader-action=pick-quote]')
    p.click('[data-part="0"]')
    p.click('[data-part="1"]')
    p.click('[data-save]')
    assert '已收藏' in p.inner_text('.r-picker')
    p.click('[data-dismiss]')
    p.evaluate('''async () => {
      readerAction('back');
      const book = library[0];
      book.lastReadAt = Date.now() - 8 * 86400000;
      book.readingPosition = {chapter: 2, charOffset: 0};
      await openBook(book.id);
    }''')
    p.click('.r-resume')
    p.wait_for_selector('.r-passage')
    p.click('[data-finish]')
    assert p.inner_text('.reader-chapter-label') == '第三章 归航'
    assert not errors, errors
    c.close()
    print(f"OK {width}×{height}", flush=True)


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                b = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH') or shutil.which('chromium'))
                for w,h in [(390,844),(320,568),(375,667),(430,932),(560,760),(844,390)]:
                    check(b, f'http://127.0.0.1:{server.server_port}/', w,h)
                b.close()
        finally:
            server.shutdown()
