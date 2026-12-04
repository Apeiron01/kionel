// SPDX-License-Identifier: AGPL-3.0-only
/**
 * node tools/pq-browser/run.mjs [chrome yolu]
 * check.ts'i paketler, 127.0.0.1'de sunar, başsız Chrome'u uzaktan hata
 * ayıklama ile açar (--dump-dom IndexedDB'yi çalıştırmıyor) ve sonucu basar.
 * Çıkış 0: tüm kontroller true.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const chrome = process.argv[2] ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const dir = mkdtempSync(join(tmpdir(), "kionel-pq-"));
await build({ entryPoints: [new URL("./check.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")], bundle: true, format: "esm", nodePaths: ["packages/issue/node_modules"], outfile: join(dir, "bundle.js"), logLevel: "warning" });
const html = '<!doctype html><body>RUNNING<script>addEventListener("error",e=>document.body.textContent+=" ERROR "+e.message)</script><script type="module" src="bundle.js"></script>';
const server = createServer((q, r) => q.url === "/bundle.js"
  ? r.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(dir, "bundle.js")))
  : r.writeHead(200, { "content-type": "text/html" }).end(html)).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${join(dir, "profile")}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const ws_url = await new Promise((ok, no) => {
  let buf = "";
  browser.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\S+)/); if (m) ok(m[1]); });
  setTimeout(() => no(new Error("Chrome başlamadı")), 15000);
});
const port = new URL(ws_url).port;
let value = "";
try {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}/`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); const done = pending.get(m.id); if (typeof done === "function") done(m.result); });
  const evaluate = (expression) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, returnByValue: true } })); });
  for (let i = 0; i < 60 && !/idb-key|ERROR/.test(value); i++) {
    await new Promise((r) => setTimeout(r, 500));
    value = (await evaluate("document.body.textContent")).result.value;
  }
  ws.close();
} finally {
  browser.kill();
  server.close();
  setTimeout(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }), 1000);
}
console.log(value);
const expected = ["native=true", "native->noble=true", "noble->native=true", "extractable=false", "sas-match=true", "oneway=a.txt", "kemType=CryptoKey"];
process.exitCode = expected.every((e) => value.includes(e)) && !value.includes("ERROR") ? 0 : 1;
