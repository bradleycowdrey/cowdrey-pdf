// Opens a PDF in desktop/dist, the copy the Mac, iPhone and Android apps ship, with the network cut off.
// Catches library paths that only break once they are vendored.
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http';
import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'desktop/dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = http.createServer((q, r) => {
  const rel = decodeURIComponent(q.url.split('?')[0]); const p = path.join(dist, rel === '/' ? 'index.html' : rel);
  if (!p.startsWith(dist) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); r.end(fs.readFileSync(p));
}).listen(0);
const browser = await pw.chromium.launch(); const page = await browser.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && !/^https:\/\/raw\.githubusercontent\.com\/bradleycowdrey\/cowdrey-md\//.test(m.location().url || '') && errors.push(m.text())); // (the newest terms can't be looked up offline)
await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
let ok = false;
try {
  if (process.env.DARK) await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`http://127.0.0.1:${srv.address().port}/`);
  // First open, offline: the terms are asked about, and agreeing works with the fingerprint built into the app.
  await page.waitForSelector('#dialog[open]', { timeout: 15000 });
  if (!/Terms of Use and Privacy/.test(await page.textContent('#dlgTitle'))) throw new Error('The first open did not ask to agree to the terms');
  await page.click('#dialog .dlg-foot .btn.primary');
  const built = /TERMS_BUILT = \{ hash: '([0-9a-f]{8})'/.exec(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'))[1];
  await page.waitForFunction((h) => localStorage.getItem('cowdrey.pdf:terms') === JSON.stringify(h) && !document.querySelector('#dialog[open]'), built, { timeout: 10000 });
  if (fs.readdirSync(path.join(dist, 'vendor'), { recursive: true }).some((f) => f.endsWith('.mjs'))) throw new Error('a vendored file still ends in .mjs');
  await page.setInputFiles('#fileInput', { name: 'sample.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')) });
  await page.waitForFunction(() => document.querySelectorAll('.page canvas').length === 3, null, { timeout: 15000 });
  const head = await page.evaluate(async () => String.fromCharCode(...(await window.__cowdreyPdf.buildPdf()).slice(0, 5)));
  if (head !== '%PDF-') throw new Error('Save did not produce a PDF');
  // certificate signing: the signing libraries load from ./vendor; sign the open PDF and check the signature
  if (!(await page.evaluate(() => window.__cowdreyPdf.sgLoadLibs()))) throw new Error('The signing libraries did not load');
  const p12 = Array.from(fs.readFileSync(path.join(root, 'tests/fixtures/sign-ec.p12')));
  const signed = await page.evaluate(async (b) => {
    const h = window.__cowdreyPdf, id = await h.sgImportId(new Uint8Array(b), 'test');
    window.__lastSignedShown = 0; await h.sgSignNow({ id: id.id, password: 'test', page: 0, rect: [320, 640, 540, 700] });
    return h.sgVerify(window.__lastSigned);
  }, p12);
  if (signed.length !== 1 || signed[0].status !== 'valid') throw new Error('Signing did not work offline: ' + JSON.stringify(signed));
  if (errors.length) throw new Error(errors.join('\n'));
  await page.screenshot({ path: process.env.SHOT || '/dev/null' }).catch(() => {});
  ok = true; console.log('✓ the app bundle opens a PDF, saves it and signs it, offline');
} catch (e) { console.log('✗ the app bundle failed offline:', e.message, errors); }
await browser.close(); srv.close(); process.exit(ok ? 0 : 1);
