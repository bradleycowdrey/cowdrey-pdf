// Helpers for the device test (tests/android/run.mjs): adb, the screen (uiautomator), and the app's web view through
// the Chrome DevTools protocol (the test build is debuggable, so its web view has a devtools socket).
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PKG = 'com.bradcowdrey.cowdreypdf';
export const pw = require(process.env.PW_CORE || 'playwright-core');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export let OUT = '/tmp/android-e2e';
export function setOut(dir) { OUT = dir; fs.mkdirSync(OUT, { recursive: true }); }

export function log(...m) { const s = m.join(' '); console.log(s); try { fs.appendFileSync(path.join(OUT, 'e2e-log.txt'), s + '\n'); } catch {} }
export function adb(...args) {
  const r = spawnSync('adb', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 64 << 20 });
  return (r.stdout || '') + (r.status ? (r.stderr || '') : '');
}
export const sh = (cmd) => adb('shell', cmd);
export function adbBytes(...args) { return spawnSync('adb', args, { timeout: 120000, maxBuffer: 512 << 20 }).stdout; }

let shotN = 0;
export function shot(name) {
  const f = `${String(++shotN).padStart(2, '0')}-${name}.png`;
  try { fs.writeFileSync(path.join(OUT, f), adbBytes('exec-out', 'screencap', '-p')); log('  screenshot', f); } catch (e) { log('  screenshot failed', e.message); }
  return f;
}
// What has the focus on screen. A system "isn't responding" window (the emulator's own setup apps can stop responding
// while it is busy) is closed first, so it never sits over the app or Android's windows during a scenario.
export function focused() {
  let f = (sh('dumpsys window | grep -E "mCurrentFocus|mFocusedApp"') || '').trim();
  for (let i = 0; i < 3 && /Application Not Responding|Application Error|isn't responding/i.test(f); i++) { closeSystemDialog(f); f = (sh('dumpsys window | grep -E "mCurrentFocus|mFocusedApp"') || '').trim(); }
  return f;
}
export function closeSystemDialog(why = '') {
  const n = uiNodes().find((x) => /aerr_close|aerr_wait/.test(x['resource-id'] || '') || /^(Close app|Wait|OK)$/i.test(x.text || ''));
  log('  [system dialog closed]', why.split('\n')[0].replace(/\s+/g, ' ').slice(0, 160));
  if (n) sh(`input tap ${n.x} ${n.y}`); else sh('input keyevent KEYCODE_BACK');
  spawnSync('sleep', ['1']);
}

/* ---- the screen, through uiautomator (for Android's own windows: the save dialog, file picker, print, share) ---- */
export function uiNodes() {
  sh('uiautomator dump /sdcard/ui.xml > /dev/null 2>&1');
  const xml = sh('cat /sdcard/ui.xml');
  const out = [];
  for (const m of xml.matchAll(/<node ([^>]*?)\/?>/g)) {
    const a = {}; for (const kv of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) a[kv[1]] = kv[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
    const b = (a.bounds || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (b) { a.x = (+b[1] + +b[3]) >> 1; a.y = (+b[2] + +b[4]) >> 1; a.w = b[3] - b[1]; a.h = b[4] - b[2]; }
    out.push(a);
  }
  return out;
}
export function findUi(re, nodes = uiNodes()) { return nodes.find((n) => (re.test(n.text || '') || re.test(n['content-desc'] || '') || re.test(n['resource-id'] || '')) && n.w > 0); }
export async function waitUi(re, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const n = findUi(re); if (n) return n; await sleep(700); }
  return null;
}
export async function tapUi(re, timeout = 20000) {
  const n = await waitUi(re, timeout);
  if (!n) throw new Error(`nothing on screen matches ${re}`);
  sh(`input tap ${n.x} ${n.y}`); await sleep(1200);
  return n;
}
export const back = () => sh('input keyevent KEYCODE_BACK');

/* ---- the app ---- */
export const pid = () => sh(`pidof ${PKG}`).trim();
export function component() { return (sh(`cmd package resolve-activity --brief ${PKG}`).trim().split('\n').pop() || '').trim(); }

// Playwright's Android support finds the app's web view by its devtools socket (webview_devtools_remote_<pid>) and
// connects to it as Chrome on Android; no driver app is installed (only the web view is driven this way).
// Playwright watches the device's web views by running `cat /proc/net/unix` over adb every 500 ms, and one of those adb
// calls failing (it can, on a busy emulator: run 38, as the OCR scenario started on the 2 GB phone) closes its whole
// device object, and with it the page, although the app and its web view are still running. A closed device then
// keeps handing back the closed page, so it is dropped here and a new one made on the next connect.
let device = null;
export let connectionLost = 0;
async function getDevice() {
  if (device) return device;
  const [d] = await pw._android.devices({ omitDriverInstall: true });
  if (!d) throw new Error('no device');
  d.on('close', () => { if (device === d) { device = null; connectionLost++; log('  [playwright lost its adb connection to the device; the next scenario connects again]'); } });
  return (device = d);
}
export async function connect(timeout = 60000) {
  const end = Date.now() + timeout; let p = '';
  while (Date.now() < end && !(p = pid())) await sleep(1000);
  if (!p) throw new Error('the app is not running');
  let page;
  for (let attempt = 0; ; attempt++) {
    const d = await getDevice();
    const wv = await d.webView({ pkg: PKG, socketName: `webview_devtools_remote_${p}` }, { timeout: Math.max(5000, end - Date.now()) });
    page = await wv.page();
    if (!page.isClosed() || attempt) break;
    // a page from a device object that has since closed: a fresh device object
    if (device === d) device = null;
    await d.close().catch(() => {});
  }
  page.errors = [];
  page.on('pageerror', (e) => { page.errors.push(e.message); log('  [page error]', e.message); });
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || m.type() === 'warning' || /fake worker|OCR:/i.test(t)) log(`  [console.${m.type()}]`, t.slice(0, 400)); if (m.type() === 'error') page.errors.push(t); });
  await page.waitForFunction(() => window.__cowdreyPdf, null, { timeout: 30000 });
  // The terms count as agreed (the app's hook for automated checks), so the first-open dialog never covers a scenario.
  await page.evaluate(() => window.__cowdreyQA && window.__cowdreyQA()).catch(() => {});
  page.setDefaultTimeout(30000);
  log('  connected to the web view of', PKG, 'pid', p, page.url());
  return page;
}

// Converts page (CSS) coordinates to screen pixels, for real taps and swipes with adb.
export async function screenOf(page) {
  const wv = uiNodes().find((n) => n.class === 'android.webkit.WebView') || { bounds: '[0,0][0,0]' };
  const b = wv.bounds.match(/\[(\d+),(\d+)\]/);
  const dpr = await page.evaluate(() => devicePixelRatio);
  return { dpr, ox: +b[1], oy: +b[2], at: (x, y) => [Math.round(+b[1] + x * dpr), Math.round(+b[2] + y * dpr)] };
}
export async function tapCss(page, x, y) { const s = await screenOf(page); const [a, b] = s.at(x, y); sh(`input tap ${a} ${b}`); await sleep(500); }
export async function swipeCss(page, x1, y1, x2, y2, ms = 600) { const s = await screenOf(page); const [a, b] = s.at(x1, y1), [c, d] = s.at(x2, y2); sh(`input swipe ${a} ${b} ${c} ${d} ${ms}`); await sleep(600); }
// Taps an element where it is now: the screen is measured first (that takes a moment), then the element, so a page
// that was still settling after scrolling can't move it from under the finger.
export async function tapEl(page, selector) {
  const el = page.locator(selector).first(); await el.scrollIntoViewIfNeeded(); await sleep(400);
  const s = await screenOf(page);
  const r = await el.boundingBox(); if (!r) throw new Error('not on screen: ' + selector);
  const [a, b] = s.at(r.x + r.width / 2, r.y + r.height / 2); sh(`input tap ${a} ${b}`); await sleep(500);
}
// A finger drag that ends exactly where it should: down, moves, a last move onto the end point, a pause, up.
export async function dragCss(page, x1, y1, x2, y2, steps = 12) {
  const s = await screenOf(page); const [a, b] = s.at(x1, y1), [c, d] = s.at(x2, y2);
  sh(`input motionevent DOWN ${a} ${b}`); await sleep(120);
  for (let k = 1; k <= steps; k++) { sh(`input motionevent MOVE ${Math.round(a + (c - a) * k / steps)} ${Math.round(b + (d - b) * k / steps)}`); await sleep(40); }
  sh(`input motionevent MOVE ${c} ${d}`); await sleep(250);
  sh(`input motionevent UP ${c} ${d}`); await sleep(600);
}

/* ---- files on the device ---- */
export const DL = '/sdcard/Download';
export function listDownloads() { return sh(`ls -1 ${DL}`).split('\n').map((s) => s.trim()).filter((s) => s && !/No such file/.test(s)); }
export function pullDownload(name) { return adbBytes('exec-out', 'cat', `${DL}/${name}`); }
export async function waitNewDownload(before, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const now = listDownloads().filter((n) => !before.includes(n));
    if (now.length) { await sleep(1500); return now; }
    await sleep(700);
  }
  return [];
}

/* ---- Android's save dialog (DocumentsUI) ---- */
const must = (v, m) => { if (!v) throw new Error(m || 'not ok'); };
// The system file window
export const isDocs = () => /documentsui|DocumentsUI|com\.google\.android\.documentsui/.test(focused());
// Into Downloads in the system file window, when it opened somewhere else (Recent can't take a new file).
export async function toDownloads() {
  const roots = await waitUi(/Show roots|Navigate up|Open navigation/i, 3000);
  if (roots) { sh(`input tap ${roots.x} ${roots.y}`); await sleep(1200); }
  const d = await waitUi(/^Downloads?$/, 5000);
  if (d) { sh(`input tap ${d.x} ${d.y}`); await sleep(1500); }
}
// The save dialog opens in the folder used last (Split's folder, say): the test saves in Downloads itself.
export async function inDownloads() {
  const nodes = uiNodes();
  if (findUi(/^Files in Downloads$/, nodes)) return;
  const crumb = nodes.find((n) => /^Download$/.test(n.text || '') && n.w > 0);
  if (crumb) { sh(`input tap ${crumb.x} ${crumb.y}`); await sleep(1500); if (findUi(/^Files in Download/)) return; }
  await toDownloads();
}
// Starts something that opens Android's save dialog, saves into Downloads, and returns the file there.
export async function saveThroughDialog(trigger, label) {
  const before = listDownloads();
  await trigger();
  const end = Date.now() + 60000;
  while (Date.now() < end && !isDocs()) await sleep(700);
  must(isDocs(), 'the save dialog is open: ' + focused());
  await sleep(1500);
  await inDownloads();
  shot((label || 'save') + '-dialog');
  let save = await waitUi(/^save$/i, 10000);
  if (!save || save.enabled === 'false') { await toDownloads(); save = await waitUi(/^save$/i, 10000); }
  must(save, 'a Save button');
  sh(`input tap ${save.x} ${save.y}`);
  const got = await waitNewDownload(before, 30000);
  must(got.length, 'a new file in Downloads');
  const name = got[got.length - 1];
  await sleep(1500);
  const bytes = pullDownload(name);
  fs.writeFileSync(path.join(OUT, 'saved-' + name.replace(/[^\w.() -]+/g, '_')), bytes);
  log(`  saved ${name} (${bytes.length} bytes)`);
  return { name, bytes };
}
