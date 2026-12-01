// The release APK on the emulator, as a user gets it (web view debugging off, so no test driver inside it): opened
// from Android with a PDF, a form field tapped and typed into, Save PDF, Android's save dialog, then the saved file
// pulled off the device and checked here with pdf-lib. Everything is done with real taps through adb and uiautomator,
// which reads the web view's accessibility tree. Runs before tests/android/run.mjs (the test build has the same
// package, so the release APK is uninstalled at the end).
// Usage: node tests/android/release.mjs <release apk> <output dir> [test apk]   (writes release-result.txt in the output dir;
// the test apk, a debug build, is the control for the web view debugging check: it must name the call)
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import * as A from './lib.mjs';
import { startPki } from './pki.mjs';
const { adb, sh, log, shot, sleep, PKG, root } = A;
const require = createRequire(import.meta.url);
const L = require(path.join(root, 'desktop/node_modules/pdf-lib'));
const fflate = require(path.join(root, 'desktop/node_modules/fflate'));
const [APK, OUTDIR, TEST_APK] = process.argv.slice(2);
A.setOut(OUTDIR || '/tmp/android-e2e');
const VERSION = JSON.parse(fs.readFileSync(path.join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8')).version;
const NAME = 'Release test', TYPED = 'Release Tester';
const results = [];
const ok = (v, m) => { if (!v) throw new Error(m || 'not ok'); };
const eq2 = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const write = (done) => {
  const passed = results.filter((r) => r[0]).length;
  const head = !done ? 'RELEASE NOT FINISHED' : passed === results.length ? 'RELEASE PASSED' : 'RELEASE FAILED';
  fs.writeFileSync(path.join(A.OUT, 'release-result.txt'), `${head}: ${passed}/${results.length}\n${results.map(([p, n, e]) => `${p ? 'PASS' : 'FAIL'}  ${n}${e ? '\n      ' + e : ''}`).join('\n')}\n`);
};
// Each step needs the one before it: after a failure the rest are not run (and the run fails).
async function step(name, fn) {
  if (results.some((r) => !r[0])) return;
  log(`\n== release: ${name}`);
  try { await fn(); results.push([true, name]); log(`PASS release: ${name}`); }
  catch (e) {
    results.push([false, name, (e && e.message || String(e)).split('\n')[0]]); log(`FAIL release: ${name}: ${e && e.stack || e}`);
    log('  on screen:', A.uiNodes().map((x) => `${x.class && x.class.split('.').pop()}:${x.text || x['content-desc'] || ''}`).filter((s) => !/:$/.test(s)).join(' | ').slice(0, 1500));
    shot('release-fail');
  }
  write(false);
}
// The app's own nodes on screen. A system "isn't responding" window over the app is closed first (A.focused(), as the
// device test does): uiautomator reads only the window in front, so the app's title and fields would never be found
// under one (run 50: "Pixel Launcher isn't responding" covered the opened PDF on a freshly booted emulator).
const appNodes = () => { A.focused(); return A.uiNodes().filter((n) => n.package === PKG); };
async function waitApp(test, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const n = appNodes().find(test); if (n) return n; await sleep(1000); }
  return null;
}

let comp = '';
adb('logcat', '-c');
await step('installs; a release build (not debuggable, no web view debugging compiled in)', async () => {
  adb('uninstall', PKG);
  // A whole install, as from Google Play or the downloaded APK. apksigner writes a .idsig next to the APK, and with it
  // adb would install incrementally, streaming the APK in on demand while the app and the launcher first read it.
  log(adb('install', '-r', '--no-incremental', APK).trim());
  const info = sh(`dumpsys package ${PKG}`);
  log('  ', (info.match(/versionName=\S+/) || [''])[0], (info.match(/pkgFlags=\[[^\]]*\]/) || [''])[0]);
  ok(new RegExp(`versionName=${VERSION.replace(/\./g, '\\.')}\\b`).test(info), 'version ' + VERSION);
  ok(!/DEBUGGABLE/.test((info.match(/pkgFlags=\[[^\]]*\]/) || [''])[0]), 'not debuggable');
  // Web view debugging: the app's native library only names setWebContentsDebuggingEnabled when built with debug
  // assertions or the devtools feature. (The web view's own debugging socket can't tell: on a debuggable system image,
  // as the emulator's is, Android opens one for every app's web view.)
  const libs = fflate.unzipSync(new Uint8Array(fs.readFileSync(APK)), { filter: (f) => /^lib\/[^/]+\/libcowdrey_pdf_lib\.so$/.test(f.name) });
  log('  native libraries:', Object.keys(libs).join(', '), '· system image debuggable:', sh('getprop ro.debuggable').trim());
  ok(Object.keys(libs).length >= 3, 'the native library for each ABI');
  for (const [n, b] of Object.entries(libs)) ok(!Buffer.from(b).includes('setWebContentsDebuggingEnabled'), 'no web view debugging in ' + n);
  if (TEST_APK) {
    const dbg = fflate.unzipSync(new Uint8Array(fs.readFileSync(TEST_APK)), { filter: (f) => /^lib\/[^/]+\/libcowdrey_pdf_lib\.so$/.test(f.name) });
    ok(Object.values(dbg).some((b) => Buffer.from(b).includes('setWebContentsDebuggingEnabled')), 'the check finds web view debugging in the test build');
    log('  control: the test build (debug) has web view debugging; the release build has none');
  }
  comp = A.component(); log('  launcher activity:', comp);
  ok(/cowdreypdf\//.test(comp), 'a launcher activity');
});

await step('opens a PDF handed over by Android (VIEW, content:// from Downloads, cold start); agrees to the terms', async () => {
  sh(`rm -f '${A.DL}/${NAME}.pdf' '${A.DL}/${NAME} (1).pdf'`);
  adb('push', path.join(root, 'tests/fixtures/sample.pdf'), `${A.DL}/${NAME}.pdf`);
  sh(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${A.DL}/${encodeURIComponent(NAME)}.pdf' > /dev/null`);
  let id = '';
  for (let i = 0; i < 10 && !id; i++) {
    await sleep(1500);
    id = (sh(`content query --uri content://media/external/downloads --projection _id --where "_display_name='${NAME}.pdf'"`).match(/_id=(\d+)/) || [])[1] || '';
  }
  ok(id, 'the PDF is in the media store');
  const r = sh(`am start -W -a android.intent.action.VIEW -t application/pdf -d content://media/external/downloads/${id} --grant-read-uri-permission -n ${comp}`).trim().replace(/\s+/g, ' ');
  log('  am start:', r.slice(0, 240));
  ok(!/Error|Exception/.test(r), r);
  // A fresh install asks to agree to the Terms of Use and Privacy on first open (a modal dialog: until it is answered
  // the page behind it is inert and out of the accessibility tree). There is no test driver in a release build, so
  // its I agree button is tapped, as a person would, and the dialog must then be gone.
  // The document's name is the title once the PDF is open
  // (the title can be split over two pieces of text, for a middle ellipsis on a narrow screen)
  const isAgree = (n) => /^I agree$/.test((n.text || n['content-desc'] || '').trim()) && n.w > 0;
  // The dialog animates in, so the button is tapped only once it has stayed in the same place for two reads in a
  // row, and tapped again (at most three times) if the dialog is still there afterwards: a tap that lands mid-animation
  // misses. Three taps on a settled button that leave the dialog up is a real failure.
  let shown = false, asked = false, taps = 0, gone = false, last = '';
  for (const end = Date.now() + 90000; Date.now() < end && !(shown && gone); await sleep(1000)) {
    const nodes = appNodes();
    const agree = nodes.find(isAgree);
    if (agree) {
      asked = true; gone = false;
      const at = `${agree.x},${agree.y}`;
      if (at === last && taps < 3) {
        taps++; log(`  the Terms of Use and Privacy dialog: tapping I agree at ${at} (tap ${taps})`);
        for (const n of nodes) if (n.text || n['content-desc'] || /WebView/.test(n.class || '')) log(`  DIAG ax: ${(n.class || '').split('.').pop()} "${(n.text || n['content-desc'] || '').slice(0, 30)}" ${n.bounds}`); // DIAG (temporary)
        shot(`diag-before-tap-${taps}`); // DIAG (temporary)
        sh(`input tap ${agree.x} ${agree.y}`); last = ''; await sleep(2000);
      } else last = at;
      continue;
    }
    if (asked) gone = true;
    shown = nodes.some((n) => /WebView/.test(n.class || '')) && (nodes.some((n) => (n.text || n['content-desc'] || '').includes(NAME)) || nodes.map((n) => n.text || '').join('').includes(NAME));
  }
  ok(asked, 'the Terms of Use and Privacy dialog asks on first open, with an I agree button');
  ok(gone, `the terms dialog is gone after I agree (${taps} tap${taps === 1 ? '' : 's'})`);
  ok(shown, `the title "${NAME}" shows`);
  await sleep(3000);
  ok(A.pid(), 'the app is running');
  shot('release-open-dark');
});

await step('a form field: tapped, typed into with the keyboard', async () => {
  // the sample's Name field is the only text box on the page (an EditText in the web view's accessibility tree). The
  // page number box at the bottom is an EditText too, holding the page number: it is not the field (run 3f2b77c typed
  // into it when it was listed before the page's form fields had come up)
  const field = await waitApp((n) => /EditText/.test(n.class || '') && n.w > 20 && n.h > 10 && n.y > 300 && !/^\d+$/.test((n.text || '').trim()), 20000);
  ok(field, 'the Name field is on screen');
  sh(`input tap ${field.x} ${field.y}`); await sleep(1500);
  sh(`input text '${TYPED.replace(/ /g, '%s')}'`); await sleep(1500);
  const typed = await waitApp((n) => /EditText/.test(n.class || '') && (n.text || '') === TYPED, 10000);
  ok(typed, `the field reads "${TYPED}"`);
  shot('release-typed');
  if (/mInputShown=true/.test(sh('dumpsys input_method | grep -m1 mInputShown'))) { A.back(); await sleep(1000); }
});

let saved = null;
await step('Save PDF: Android\'s save dialog; the file in Downloads has the typed value', async () => {
  saved = await A.saveThroughDialog(async () => {
    // tapped once the screen has settled (the page zooms back when the keyboard goes down)
    let b = null, last = '';
    for (const end = Date.now() + 20000; Date.now() < end; await sleep(1500)) {
      const nodes = appNodes(), n = nodes.find((x) => /^Save PDF$/.test(x.text || '') || /^Save PDF$/.test(x['content-desc'] || ''));
      const now = nodes.map((x) => `${x.text || ''}${x.bounds}`).join('|');
      if (n && now === last) { b = n; break; }
      last = now;
    }
    ok(b, 'a Save PDF button, on a settled screen');
    sh(`input tap ${b.x} ${b.y}`);
    // what the app says if no save dialog comes (a toast lasts a few seconds)
    const seen = new Set();
    for (const end = Date.now() + 20000; Date.now() < end && !A.isDocs(); await sleep(1000)) {
      for (const n of appNodes()) { const t = n.text || n['content-desc'] || ''; if (/sav|could not|error|fail/i.test(t) && t !== 'Save PDF') seen.add(t.slice(0, 200)); }
    }
    if (!A.isDocs()) {
      shot('release-after-save');
      fs.writeFileSync(path.join(A.OUT, 'release-logcat.txt'), adb('logcat', '-d').split('\n').filter((l) => /chromium|Console|Tauri|cowdrey|AndroidRuntime|FATAL|RustStdoutStderr|sharekit|SharePlugin|AndroidPdf/i.test(l)).slice(-400).join('\n'));
      throw new Error(`no save dialog after tapping Save PDF; the app showed: ${[...seen].join(' / ') || 'nothing'}`);
    }
  }, 'release-save');
  const d = await L.PDFDocument.load(saved.bytes, { updateMetadata: false });
  log('  pages', d.getPageCount(), '· producer', d.getProducer(), '· name', d.getForm().getTextField('name').getText());
  ok(d.getPageCount() === 3, '3 pages');
  ok(new RegExp(`^Cowdrey\\.PDF ${VERSION.replace(/\./g, '\\.')}`).test(d.getProducer() || ''), 'producer ' + d.getProducer());
  ok(d.getForm().getTextField('name').getText() === TYPED, 'the typed value is saved');
  // the tap on Save PDF ended the typing: back in the app, the keyboard is down
  let kb = '';
  for (const end = Date.now() + 10000; Date.now() < end; await sleep(500)) { kb = sh('dumpsys input_method | grep -m1 mInputShown').trim(); if (/cowdreypdf/.test(A.focused()) && /mInputShown=false/.test(kb)) break; }
  log('  keyboard after saving:', kb);
  shot('release-saved-dark');
  ok(/mInputShown=false/.test(kb), 'the keyboard is down after saving');
});

await step('still running after all of that', async () => {
  await sleep(3000);
  ok(A.pid(), 'the app is running');
  ok(/cowdreypdf/.test(A.focused()), 'the app is in front: ' + A.focused());
});

// The emulator's network is up and reaches this machine (10.0.2.2, where the test's OCSP and CRL servers listen), as
// the device test makes sure before its network scenarios (ensureNetwork in run.mjs), with the emulator's radio
// started again if it stays down. The release app's web view can't be driven, so Android's shell asks: a ping to
// 10.0.2.2. (Run 51: the emulator had no network yet, "Active default network: none", and the app rightly said
// "Not checked … could not be reached (… ENETUNREACH (Network is unreachable))".)
const defaultNetwork = () => (sh('dumpsys connectivity | grep -m1 "Active default network"') || '').trim();
async function hostReachable() {
  const answers = (p) => /1 received|1 packets received/.test(p);
  sh('svc wifi enable'); sh('svc data enable');
  let p = sh('ping -c 1 -W 2 10.0.2.2');
  for (let i = 1; i < 24 && !answers(p); i++) {
    if (i === 1) log('  network: not yet (10.0.2.2 does not answer;', defaultNetwork() + ')');
    await sleep(5000);
    if (i === 8 || i === 16) {
      log('  network:', defaultNetwork(), '- airplane mode on and off');
      adb('emu', 'gsm', 'voice', 'home'); adb('emu', 'gsm', 'data', 'home');
      sh('cmd connectivity airplane-mode enable'); await sleep(3000); sh('cmd connectivity airplane-mode disable'); sh('svc wifi enable'); sh('svc data enable'); await sleep(2000);
      sh('cmd wifi connect-network AndroidWifi open'); await sleep(5000);
    }
    p = sh('ping -c 1 -W 2 10.0.2.2');
  }
  log('  10.0.2.2 from the emulator:', answers(p) ? (p.split('\n').find((l) => /bytes from/.test(l)) || '').trim() : (p.trim().split('\n').pop() || '(no answer to ping)'), '·', defaultNetwork());
  ok(answers(p), 'no network on the emulator: this machine (10.0.2.2) does not answer');
}

// Revocation in the release build, where cleartext traffic is off (usesCleartextTraffic false): a PDF signed here with
// a certificate whose OCSP responder and revocation list are plain http on this machine (tests/android/pki.mjs, reached
// from the emulator at 10.0.2.2), opened from Android, and checked from the Signatures panel with taps. The app's
// pkiFetch speaks http on a socket of its own, so the release app reaches them all the same (docs/android.md).
await step('revocation over plain http in the release build: not revoked (OCSP), revoked (OCSP), revoked (CRL)', async () => {
  const pki = await startPki(path.join(A.OUT, '.pki-release-' + Date.now()), '10.0.2.2');
  try {
    const RNAME = 'Release revocation';
    log('  the release app\'s flags:', (sh(`dumpsys package ${PKG}`).match(/^\s*flags=\[[^\]]*\]/m) || [''])[0].trim(), '(the workflow\'s build log shows usesCleartextTraffic false for it)');
    log('  OCSP responder', pki.ocsp, '· revocation list', pki.crl);
    // (the servers are listening once startPki returns; the emulator's network next)
    await hostReachable();
    const f = path.join(A.OUT, '.push-release-revocation.pdf');
    fs.writeFileSync(f, await pki.signPdf(fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf'))));
    sh(`rm -f '${A.DL}/${RNAME}.pdf'`); adb('push', f, `${A.DL}/${RNAME}.pdf`); fs.unlinkSync(f);
    sh(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${A.DL}/${encodeURIComponent(RNAME)}.pdf' > /dev/null`);
    let id = '';
    for (let i = 0; i < 10 && !id; i++) { await sleep(1500); id = (sh(`content query --uri content://media/external/downloads --projection _id --where "_display_name='${RNAME}.pdf'"`).match(/_id=(\d+)/) || [])[1] || ''; }
    ok(id, 'the signed PDF is in the media store');
    log('  am start:', sh(`am start -W -a android.intent.action.VIEW -t application/pdf -d content://media/external/downloads/${id} --grant-read-uri-permission -n ${comp}`).trim().replace(/\s+/g, ' ').slice(0, 200));
    const label = (n) => (n.text || n['content-desc'] || '').trim();
    const tapLabel = async (re, what, timeout = 60000) => { const n = await waitApp((x) => re.test(label(x)) && x.w > 0, timeout); ok(n, what); sh(`input tap ${n.x} ${n.y}`); await sleep(1500); };
    await tapLabel(/^View signatures$/, 'the signature bar\'s View signatures', 90000);
    eq2([pki.ocspHits(), pki.crlHits()], [0, 0], 'nothing asked before the person asks');
    const panel = () => appNodes().map(label).filter(Boolean).join(' ').replace(/\s+/g, ' ');
    // The panel's revocation line once the app has asked ("Revocation: … As of <time>."; before that it says "Not
    // checked"). A new answer is one that differs from the line before the tap.
    const answer = (all) => (all.match(/Revocation: (.*?As of [^.]+\.)/) || [])[1] || '';
    const check = async (re, shotName) => {
      for (let attempt = 1; ; attempt++) {
        const before = answer(panel()), hits = [pki.ocspHits(), pki.crlHits()];
        await tapLabel(/^Check revocation (online|again)$/, 'a Check revocation button in the Signatures panel');
        // until the app has answered: the expected answer, or any new one. The app gives each server 60 s (OCSP,
        // then the revocation list), so 150 s is past both and the panel then shows the app's own answer.
        let all = '', now = '';
        for (const end = Date.now() + 150000; Date.now() < end; await sleep(1000)) {
          all = panel(); now = answer(all);
          if (/Checking…/.test(all)) continue;
          if (re.test(all) || (now && now !== before)) break;
        }
        log(`  ${shotName}${attempt > 1 ? ` (asked ${attempt} times)` : ''}:`, now || all.slice(0, 600));
        // Asked while the emulator's network was down: the app says it could not reach the servers, and neither
        // server here had a request. The network is waited for and the check asked again (at most 3 times in all).
        // The request counts checked after each check stay exact: a request that never left the emulator counts
        // nowhere, and any other answer is not asked again.
        if (!re.test(all) && attempt < 3 && /could not be reached/.test(now) && pki.ocspHits() === hits[0] && pki.crlHits() === hits[1]) {
          log('  no request reached this machine: the network first, then the check again');
          await hostReachable();
          continue;
        }
        ok(re.test(all), `the panel says ${re}, not: ${/Checking…/.test(all) ? 'still checking after 150 s' : now !== before ? now : 'no new answer'}`);
        shot('release-' + shotName);
        return;
      }
    };
    await check(/Not revoked: “Device Test Signer” \(OCSP from 10\.0\.2\.2:\d+\)/, 'not-revoked');
    eq2(pki.ocspHits(), 1, 'one OCSP request');
    await pki.revoke();
    await check(/Revoked: “Device Test Signer” was revoked .*key compromise.*\(OCSP from 10\.0\.2\.2:\d+\)/, 'revoked-ocsp');
    eq2(pki.ocspHits(), 2, 'asked again');
    await pki.stopOcsp();
    await check(/Revoked: “Device Test Signer” was revoked .*\(CRL from 10\.0\.2\.2:\d+\)/, 'revoked-crl');
    eq2(pki.crlHits(), 1, 'the revocation list was fetched');
    log('  the release app made these plain http requests itself, with cleartext traffic off');
  } finally { await pki.close(); }
});

if (!fs.existsSync(path.join(A.OUT, 'release-logcat.txt'))) fs.writeFileSync(path.join(A.OUT, 'release-logcat.txt'), adb('logcat', '-d').split('\n').filter((l) => /chromium|Console|Tauri|cowdrey|AndroidRuntime|FATAL|RustStdoutStderr/i.test(l)).slice(-400).join('\n'));
adb('uninstall', PKG); log('release APK uninstalled (the test build uses the same package)');
write(true);
log(fs.readFileSync(path.join(A.OUT, 'release-result.txt'), 'utf8'));
process.exit(0);
