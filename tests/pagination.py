"""Compare the old and new layout functions in the same browser and font environment."""
from reader import ROOT, Quiet, partial, sync_playwright, ThreadingHTTPServer, threading, os, shutil
import sys
from pathlib import Path

previous = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "qrx37"
old = (previous / 'app.js').read_text(encoding='utf-8')
old = old[old.index('function paginateByVisibleHeight'):old.index('function paginateByEstimate')]
old = old.replace('paginateByVisibleHeight', 'before').replace('naturalPageBreak', 'oldBreak')

with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
        p = b.new_page(viewport={'width':390,'height':844}, service_workers='block')
        p.goto(f'http://127.0.0.1:{server.server_port}/')
        p.wait_for_function("libraryReady")
        p.add_script_tag(content=old)
        for size,repeat in [(19,20),(16,400),(23,160),(19,900)]:
            result = p.evaluate("""([size,n])=>{
                const text = '傍晚的河面上起了一层雾，小船靠近码头。\\n竹影落在水面，微风拂过。\\n'.repeat(n);
                const a=performance.now();
                const old=before(text,size,'归舟');
                const mid=performance.now();
                const current=paginateByVisibleHeight(text,size,'归舟');
                const end=performance.now();
                if(JSON.stringify(old)!==JSON.stringify(current)) throw Error("page mismatch");
                return {chars:text.length,size,pages:current.length,oldMs:Math.round(mid-a),newMs:Math.round(end-mid)};
            }""", [size,repeat])
            print(result,flush=True)
        assert p.evaluate("""() => {
          const text = '🫧𠮷'.repeat(280);
          const pages = paginateByVisibleHeight(text, 20, '补充字符');
          return pages.join('') === text && pages.every(s => !/[\\uD800-\\uDBFF]$/.test(s));
        }""")
        b.close()
    server.shutdown()
