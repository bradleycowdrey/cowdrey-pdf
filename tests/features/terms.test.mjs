// Terms of Use and Privacy: asked on first open (offline too), stored as the fingerprint of the terms agreed to,
// asked again when the terms change (the app's own copy or the newer one on GitHub), at most once every 30 days.
export default async (h) => {
  const { test, eq, ok, open, fs, path, root } = h;
  const BUILT = /TERMS_BUILT = \{ hash: '([0-9a-f]{8})'/.exec(fs.readFileSync(path.join(root, 'index.html'), 'utf8'))[1];
  // The same fingerprint as build.py and Cowdrey.MD (FNV-1a over the UTF-8 bytes, line endings normalized).
  const fnv = (text) => { let x = 0x811c9dc5; for (const b of Buffer.from(text.replace(/\r\n/g, '\n').trim(), 'utf8')) x = Math.imul(x ^ b, 0x01000193) >>> 0; return x.toString(16).padStart(8, '0'); };
  const stored = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('cowdrey.pdf:terms')));
  const title = async (p) => (await p.$('#dialog[open]')) ? p.textContent('#dlgTitle') : null;
  const settle = (p, ms = 600) => p.waitForTimeout(ms);
  // Agreed to `hash`, last asked `days` ago (null: never); only on the first load, so a reload shows what was stored.
  const seeded = (hash, days) => [(a) => { if (sessionStorage.getItem('seeded')) return; sessionStorage.setItem('seeded', '1'); localStorage.setItem('cowdrey.pdf:terms', JSON.stringify(a[0])); localStorage.setItem('cowdrey.pdf:termsAskedAt', JSON.stringify(a[1] == null ? 0 : Date.now() - a[1] * 864e5)); }, [hash, days]];
  const NEWER = '# Terms of Use and Privacy\n\nLast updated: December 1, 2099 · Applies to: everything\n\nChanged.';
  const github = [/raw\.githubusercontent\.com\/bradleycowdrey\/cowdrey-md\/main\/TERMS\.md/, (r) => r.fulfill({ body: NEWER, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' } })];

  await test('terms: the fingerprint built into the app is TERMS.md\'s, hashed as Cowdrey.MD hashes it', async () => {
    eq(BUILT, fnv(fs.readFileSync(path.join(root, 'TERMS.md'), 'utf8')));
    const date = /Last updated:\s*([^·\n]+?)\s*(?:·|$)/m.exec(fs.readFileSync(path.join(root, 'TERMS.md'), 'utf8'))[1];
    ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes(`TERMS_BUILT = { hash: '${BUILT}', date: '${date}' }`), 'date built in');
  });

  await test('terms: first open asks; Read the terms keeps the dialog; I agree stores the fingerprint and it does not come back', async () => {
    const p = await open({ agreed: false, init: () => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; } });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    eq(await title(p), 'Terms of Use and Privacy');
    const text = await p.textContent('#dialog .dlg-body');
    ok(text.includes('Cowdrey.PDF is free and provided as is') && text.includes('Your PDFs stay on your device.'), text);
    eq(await p.$eval('#dialog .dlg-body a', (a) => a.href), 'https://bradcowdrey.com/legal');
    eq(await p.evaluate(() => document.activeElement.textContent), 'I agree', 'the keyboard starts on I agree');
    await p.click('#dialog .dlg-foot [data-a="0"]'); await settle(p, 200);
    eq(await p.evaluate(() => window.__opened), ['https://bradcowdrey.com/legal'], 'Read the terms opens them');
    ok(await p.$('#dialog[open]'), 'and leaves the dialog open');
    eq(await stored(p), null, 'nothing stored before agreeing');
    await p.focus('#dialog .btn.primary'); await p.keyboard.press('Enter'); await settle(p, 300);
    ok(!(await p.$('#dialog[open]')), 'closed');
    eq(await stored(p), BUILT, 'the fingerprint of these terms');
    await p.reload(); await p.waitForFunction(() => window.__cowdreyPdf); await settle(p, 800);
    eq(await title(p), null, 'not asked again after agreeing');
    // the app goes on as usual: the next dialog opens
    await p.evaluate(() => window.__cowdreyPdf.run('about')); await settle(p, 300);
    eq(await title(p), 'About Cowdrey.PDF');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('terms: closing the first-open dialog without agreeing asks again next time', async () => {
    const p = await open({ agreed: false });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    await p.keyboard.press('Escape'); await settle(p, 200);
    eq(await stored(p), null);
    await p.reload(); await p.waitForFunction(() => window.__cowdreyPdf); await settle(p, 500);
    eq(await title(p), 'Terms of Use and Privacy');
    await p.ctx.close();
  });

  await test('terms: first open on a phone, in light and dark, fits the screen', async () => {
    for (const scheme of ['light', 'dark']) {
      const p = await open({ agreed: false, width: 390, height: 844, touch: true, scheme, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
      await p.waitForSelector('#dialog[open]', { timeout: 5000 });
      const r = await p.$eval('#dialog', (d) => { const b = d.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, bt: b.bottom, w: innerWidth, h: innerHeight, bg: getComputedStyle(d).backgroundColor, ink: getComputedStyle(d).color }; });
      ok(r.l >= 0 && r.r <= r.w && r.t >= 0 && r.bt <= r.h, JSON.stringify(r));
      ok(r.bg !== r.ink, 'readable');
      const fg = await p.$eval('#dialog', (d) => { const [cr, cg, cb] = getComputedStyle(d).backgroundColor.match(/\d+/g).map(Number); return cr + cg + cb; });
      ok(scheme === 'dark' ? fg < 300 : fg > 450, `${scheme} theme: ${r.bg}`);
      await p.click('#dialog .btn.primary'); await settle(p, 200);
      eq(await stored(p), BUILT); await p.ctx.close();
    }
  });

  await test('terms: on an Android phone the dialog sits between the system bars, with no empty band under its buttons', async () => {
    const p = await open({ agreed: false, width: 412, height: 915, scale: 2.625, touch: true, ua: 'Mozilla/5.0 (Linux; Android 16; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36' });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    // the navigation bar's height, as the Android app tells the page (AndroidPdf.kt)
    await p.evaluate(() => document.documentElement.style.setProperty('--sab', 'max(env(safe-area-inset-bottom, 0px), 48px)'));
    const r = await p.$eval('#dialog', (d) => { const b = d.getBoundingClientRect(), k = d.querySelector('.dlg-foot .btn.primary').getBoundingClientRect(); return { t: b.top, bt: b.bottom, gap: b.bottom - k.bottom, h: innerHeight }; });
    ok(r.bt <= r.h - 48 && r.t >= 0, 'clear of the navigation bar: ' + JSON.stringify(r));
    ok(r.gap <= 18, 'no empty band under the buttons: ' + JSON.stringify(r));
    await p.click('#dialog .btn.primary'); await settle(p, 200);
    eq(await stored(p), BUILT); await p.ctx.close();
  });
  await test('terms: offline, the first open still asks and agreeing works with the built-in fingerprint', async () => {
    // the harness answers nothing outside the app: the check on GitHub fails, as with no connection
    const p = await open({ agreed: false, routes: [[/raw\.githubusercontent\.com/, (r) => r.abort('internetdisconnected')]] });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    eq(await title(p), 'Terms of Use and Privacy');
    await p.click('#dialog .btn.primary');
    eq(await stored(p), BUILT, 'stored at once');
    await settle(p, 300); eq(await stored(p), BUILT, 'and kept');
    ok(!(await p.$('#dialog[open]')), 'closed'); await p.ctx.close();
  });

  await test('terms: changed terms are asked about again; agreeing stores the new fingerprint', async () => {
    const p = await open({ agreed: false, init: seeded('0badc0de', null) });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    eq(await title(p), 'Updated Terms of Use and Privacy');
    const text = await p.textContent('#dialog .dlg-body');
    ok(text.includes('changed on December 1, 2026') && text.includes('your PDFs still stay on your device'), text);
    await p.click('#dialog .btn.primary'); await settle(p, 200);
    eq(await stored(p), BUILT);
    await p.reload(); await p.waitForFunction(() => window.__cowdreyPdf); await settle(p, 800);
    eq(await title(p), null, 'not asked again'); await p.ctx.close();
  });

  await test('terms: a change is asked about at most once every 30 days', async () => {
    let p = await open({ agreed: false, init: seeded('0badc0de', 10) }); await settle(p, 800);
    eq(await title(p), null, 'asked 10 days ago: not yet');
    // coming back to the app (it stays open for days) checks again, still within the month
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(p, 300);
    eq(await title(p), null, 'still not');
    eq(await stored(p), '0badc0de', 'the old agreement stays'); await p.ctx.close();
    p = await open({ agreed: false, init: seeded('0badc0de', 29) }); await settle(p, 800);
    eq(await title(p), null, 'asked 29 days ago: not yet'); await p.ctx.close();
    p = await open({ agreed: false, init: seeded('0badc0de', 31) });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    eq(await title(p), 'Updated Terms of Use and Privacy', 'asked again after a month');
    eq(await p.evaluate(() => Date.now() - JSON.parse(localStorage.getItem('cowdrey.pdf:termsAskedAt')) < 60000), true, 'the time it asked is kept');
    await p.keyboard.press('Escape'); await settle(p, 200);
    // dismissed: not asked again for another month
    await p.reload(); await p.waitForFunction(() => window.__cowdreyPdf); await settle(p, 800);
    eq(await title(p), null, 'dismissed: waits another month'); await p.ctx.close();
  });

  await test('terms: newer terms on GitHub (Cowdrey.MD\'s TERMS.md) are asked about, with their date; checked at most daily', async () => {
    let calls = 0;
    const counted = [github[0], (r) => { calls++; return github[1](r); }];
    let p = await open({ agreed: false, init: seeded(BUILT, 40), routes: [counted] });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    eq(await title(p), 'Updated Terms of Use and Privacy');
    ok((await p.textContent('#dialog .dlg-body')).includes('changed on December 1, 2099'), 'shows when they changed');
    await p.click('#dialog .btn.primary'); await settle(p, 200);
    eq(await stored(p), fnv(NEWER), 'stores the newer fingerprint');
    await p.reload(); await p.waitForFunction(() => window.__cowdreyPdf); await settle(p, 800);
    eq(await title(p), null, 'not asked again');
    eq(calls, 1, 'GitHub asked once a day, not on every open');
    await p.ctx.close();
    // the same newer terms, but asked 5 days ago: waits for the month
    p = await open({ agreed: false, init: seeded(BUILT, 5), routes: [github] }); await settle(p, 800);
    eq(await title(p), null, 'waits'); await p.ctx.close();
  });

  await test('terms: an automated check (__cowdreyQA) also skips a terms dialog still waiting behind another one', async () => {
    const p = await open({ agreed: false });
    await p.waitForSelector('#dialog[open]', { timeout: 5000 });
    await p.keyboard.press('Escape'); await settle(p, 200); // not agreed: asked again on the next look
    await p.evaluate(() => window.__cowdreyPdf.run('about')); await settle(p, 300);
    eq(await title(p), 'About Cowdrey.PDF');
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(p, 200); // queued behind About
    await p.evaluate(() => window.__cowdreyQA('panel'));
    eq(await stored(p), BUILT, 'counts as agreed');
    await p.click('#dialog .btn.primary'); await settle(p, 400);
    eq(await title(p), null, 'the queued terms dialog does not show');
    eq(p.errors, []); await p.ctx.close();
  });
};
