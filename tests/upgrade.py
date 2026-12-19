"""v37 -> v38 PWA migration. Run: python3 tests/upgrade.py /path/to/v37
Requires Python Playwright and system Chromium. No repository credentials needed.
The v37 path can be a checkout of backup/v37.0-20261220.
"""
import argparse
import json
import os
import secrets
import shutil
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
KEY = "qingruxu-private-source-token-v1"
FAKE = "fixture-" + secrets.token_hex(22)
PATH = "/QingRuXu/"


class Handler(SimpleHTTPRequestHandler):
    """One stable origin and path throughout both deployments."""

    def do_GET(self):
        if self.server.disconnected:
            # Even if a worker ignores DevTools offline emulation, the server
            # cannot fulfil its navigation or asset requests.
            self.close_connection = True
            return
        if not self.path.startswith(PATH):
            self.send_error(404)
            return
        self.path = "/" + self.path[len(PATH):]
        self.directory = str(self.server.release)
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


def ready(page, version):
    page.wait_for_function("""v => typeof libraryReady !== 'undefined' && libraryReady &&
        !QrxSources.configuration().restoring &&
        [...document.scripts].some(s => s.src.endsWith('/app.js?v=' + v))
    """, arg=version)


def sw_ready(page, version):
    page.wait_for_function("""async v => navigator.serviceWorker.controller &&
        await caches.has('qingruxu-v' + v) &&
        !!await caches.match('./app.js?v=' + v) &&
        (v === '37.0' || !(await caches.has('qingruxu-v37.0')))
    """, arg=version)


def add_book(page):
    text = "第一章 灯火\n" + "".join(
        f"第{i}盏灯亮了，林舟和苏晚拿着地图，沿着河岸寻找渡口。\n" for i in range(100)
    ) + "\n第二章 渡口\n日上三竿，渡船终于来了。\n"
    page.set_input_files("#file-picker", {
        "name": "河岸.txt", "mimeType": "text/plain", "buffer": text.encode(),
    })
    page.fill("#import-book-title", "河岸")
    page.click('[data-import-action="confirm"]')
    page.click('[data-import-action="read-imported"]')
    page.wait_for_selector(".reader-text")
    page.evaluate("""async () => {
        applyReaderLayout({theme:'paper', fontSize:23, fontFamily:'song', pageTurn:'fade'});
        await nextPage();
        await toggleBookmark();
        await nextPage();
        readerAction('back');
        await libraryWriteQueue;
    }""")
    assert page.evaluate("""library.length === 1 && library[0].chapters.length === 2 &&
        library[0].bookmarks.length === 1 && library[0].readingPosition.page === 2 &&
        library[0].readingPosition.charOffset > library[0].bookmarks[0].charOffset &&
        settings.theme === 'paper' && settings.fontSize === 23""")


def snapshot(page):
    # Compare independently persisted state, not just an in-memory book.
    return page.evaluate("""async () => {
        await libraryWriteQueue;
        const state = await readLibraryFromDatabase();
        const item = state.books[0];
        return {
            version: QrxLibrary.version,
            size: state.books.length,
            id: item.id, title: item.title, author: item.author,
            chapters: item.chapters.map(c => [c.title, c.text]),
            position: item.readingPosition, progress: item.progress,
            marks: item.bookmarks.map(b => [b.id, b.chapter, b.charOffset, b.excerpt]),
            settings
        };
    }""")


def export(page):
    page.evaluate("() => { view = 'settings'; render(); }")
    with page.expect_download() as event:
        page.click('[data-backup-action="export"]')
    content = event.value.path().read_bytes()
    assert FAKE.encode() not in content and KEY.encode() not in content
    data = json.loads(content)
    assert data["books"][0]["bookmarks"] and len(data["books"]) == 1
    return content


def restore(page, content):
    page.set_input_files("#backup-picker", {
        "name": "fixture.qrxbackup.json", "mimeType": "application/json", "buffer": content,
    })
    page.click('[data-backup-action="restore"]')
    page.wait_for_function("!backupSession.visible && view === 'shelf' && library.length === 1")
    page.evaluate("async () => { await libraryWriteQueue; }")


def assert_key(page):
    assert page.evaluate("""([k, token]) => QrxSources.available &&
        localStorage.getItem(k) === token && !document.body.textContent.includes(token)""", [KEY, FAKE])


def run(browser, server):
    origin = f"http://127.0.0.1:{server.server_port}"
    url = origin + PATH
    blocked, errors = [], []

    def check(route):
        address = urlsplit(route.request.url)
        if address.scheme in ("blob", "data") or (address.scheme == "http" and address.netloc == server.server_address[0] + ":" + str(server.server_port)):
            route.continue_()
        else:
            blocked.append(address.hostname)
            route.abort()

    def fresh():
        context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
        context.route("**/*", check)
        page = context.new_page()
        page.set_default_timeout(12000)
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(url)
        return page

    page = fresh()
    ready(page, "37.0")
    sw_ready(page, "37.0")
    page.evaluate("([k,v]) => localStorage.setItem(k, v)", [KEY, FAKE])
    page.reload()
    ready(page, "37.0")
    assert_key(page)
    add_book(page)
    saved = snapshot(page)
    assert saved["version"] == 3
    backup = export(page)
    # Require recovery from v37's secondary IndexedDB store during the upgrade.
    page.evaluate("(k) => localStorage.removeItem(k)", KEY)
    print("OK v37: TXT import, nonzero progress, bookmark, reading settings, key-free export", flush=True)

    server.release = ROOT
    page.reload()
    ready(page, "38.0")
    page.evaluate("async () => { await (await navigator.serviceWorker.ready).update(); }")
    sw_ready(page, "38.0")
    assert_key(page)
    assert snapshot(page) == saved
    assert page.evaluate("library[0].title === '河岸' && document.body.textContent.includes('河岸')")
    export(page)
    print("OK v38: same origin and IndexedDB, settings, book, restored key and secret-free export", flush=True)

    server.disconnected = True
    page.context.set_offline(True)
    # Chromium can block worker responses when Playwright interception and
    # DevTools offline mode are both active. Keep the browser disconnected.
    page.context.unroute("**/*")
    try:
        response = page.reload()
        assert response.from_service_worker
        ready(page, "38.0")
        assert_key(page)
        assert snapshot(page) == saved
        assert page.evaluate("typeof QrxRecall?.analyze === 'function' && typeof QrxAsk?.mount === 'function'")
        page.evaluate("async () => { await openBook(library[0].id); }")
        page.wait_for_selector(".reader-text")
        assert page.evaluate("reader.page === 2 && reader.anchorOffset === library[0].readingPosition.charOffset")
        page.evaluate("async () => { await goToBookmark(library[0].bookmarks[0].id); }")
        assert page.evaluate("reader.page === 1 && document.querySelector('.reader-text').textContent.includes('林舟')")
        page.evaluate("""async () => {
            await nextPage(); await nextPage(); await toggleBookmark();
            readerAction('back'); await libraryWriteQueue;
        }""")
    finally:
        server.disconnected = False
        page.context.route("**/*", check)
        page.context.set_offline(False)
    print("OK offline PWA: shell, tools, resume, bookmark jump, reading and writing", flush=True)

    newer = snapshot(page)
    assert len(newer["marks"]) == 2 and newer["position"]["page"] == 3
    current = export(page)
    journal = json.loads(current)["journal"]
    assert journal["version"] == 1 and journal["rows"]
    restore(page, backup)
    assert snapshot(page) == newer, "Merging an old backup must preserve newer progress and bookmarks"
    assert_key(page)
    page.context.close()

    clean = fresh()
    ready(clean, "38.0")
    assert clean.evaluate("!QrxSources.available && library.length === 0")
    restore(clean, backup)
    clean.reload()
    ready(clean, "38.0")
    assert not clean.evaluate("QrxSources.available")
    assert snapshot(clean) == saved, "A clean v38 installation must read a v37 backup"
    restore(clean, current)
    assert snapshot(clean) == newer
    assert clean.evaluate('QrxJournal.exportData()') == journal
    restore(clean, current)
    assert clean.evaluate('QrxJournal.exportData()') == journal
    assert not clean.evaluate('QrxSources.available')
    print("OK v38 journal: restored twice without duplicating stats or transferring the key")
    clean.context.close()
    assert not errors, errors
    assert not blocked, blocked
    print("OK v37 backup: no progress rollback on merge, complete clean restore, no key transfer")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", nargs="?", type=Path, default=ROOT.parent / "qrx37")
    parser.add_argument("--chromium", default=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
    args = parser.parse_args()
    if not (args.previous / "index.html").is_file():
        parser.error("Pass a v37 checkout directory as the first argument")
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.release = args.previous.resolve()
        server.disconnected = False
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=args.chromium, args=[
                    "--disable-background-networking", "--no-proxy-server",
                    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                ])
                try:
                    run(browser, server)
                finally:
                    browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
