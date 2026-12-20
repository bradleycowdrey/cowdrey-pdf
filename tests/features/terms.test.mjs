// The terms (TERMS.md, Sections 2, 15 and 18): asked when the app first opens, with no network needed; asked again
// when the terms on GitHub change, at most once a month; Read the terms leaves the question open; Escape closes it
// without agreeing; agreeing remembers the terms' fingerprint, the same one build.py puts in the app.
export default async (h) => {
  const { test, eq, ok, open, fs, path, root, macApp, answer, waitPages } = h;
  const terms = fs.readFileSync(path.join(root, 'TERMS.md'), 'utf8');
  const shown = (p) => p.evaluate(() => { const d = document.querySelector('#dialog'); return d.open ? d.querySelector('#dlgTitle').textContent : null; });
  const stored = (p, k) => p.evaluate((key) => JSON.parse(localStorage.getItem('cowdrey.pdf:' + key)), k);

  await test('terms: the first visit asks, offline too; Read the terms keeps the question; I agree remembers the terms', async () => {
    const p = await open({ agreed: false, init: () => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; } });
    await p.waitForTimeout(400);
    eq(await shown(p), 'Terms of Use and Privacy', 'asked at once');
    const built = await p.evaluate(() => window.__cowdreyPdf.terms.built);
    eq(built.hash, await p.evaluate((t) => window.__cowdreyPdf.terms.hash(t), terms), 'build.py and the app fingerprint the terms the same way');
    eq(built.date, (/Last updated:\s*([^·\n]+?)\s*(?:·|$)/m.exec(terms) || [, ''])[1], 'the date built in');
    ok(/provided as is/.test(await p.locator('#dialog .dlg-body').textContent()), 'says what the terms mean');
    await p.click('#dialog .dlg-foot .btn:not(.primary)');
    eq(await p.evaluate(() => window.__opened), ['https://bradcowdrey.com/legal'], 'Read the terms opens them');
    eq(await shown(p), 'Terms of Use and Privacy', 'and the question stays');
    await p.click('#dialog .dlg-foot .btn.primary');
    eq(await shown(p), null, 'closed');
    await p.waitForFunction(() => localStorage.getItem('cowdrey.pdf:terms'), null, { timeout: 6000 });
    eq(await stored(p, 'terms'), built.hash, 'agreed to these terms');
    await p.evaluate(() => window.__cowdreyPdf.terms.ask()); await p.waitForTimeout(300);
    eq(await shown(p), null, 'not asked again');
    eq(p.errors, [], 'no errors');
    await p.ctx.close();
  });

  await test('terms: Escape closes the question without agreeing; the app asks again when it comes back to the front', async () => {
    const p = await open({ agreed: false });
    await p.waitForTimeout(400);
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    eq(await shown(p), null, 'closed');
    eq(await stored(p, 'terms'), null, 'not agreed');
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(400);
    eq(await shown(p), 'Terms of Use and Privacy', 'asked again');
    await p.ctx.close();
  });

  await test('terms: changed on GitHub: asked again, once, with the date; not again within a month', async () => {
    const changed = terms.replace(/Last updated:\s*[^·\n]+?(\s*(?:·|$))/m, 'Last updated: January 5, 2099$1') + '\nA new clause.\n';
    const p = await open({ terms: changed, init: () => { localStorage.setItem('cowdrey.pdf:termsLatest', JSON.stringify({ hash: 'old', date: '', at: 0 })); } });
    await p.waitForTimeout(800);
    eq(await shown(p), 'Updated Terms of Use and Privacy', 'asked');
    const body = await p.locator('#dialog .dlg-body').textContent();
    ok(/changed on January 5, 2099/.test(body) && /Continuing to use Cowdrey\.PDF means you accept/.test(body), body);
    const latest = await stored(p, 'termsLatest');
    eq(latest.date, 'January 5, 2099', 'read from GitHub');
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    await p.evaluate(() => window.__cowdreyPdf.terms.ask()); await p.waitForTimeout(300);
    eq(await shown(p), null, 'not asked again within a month');
    await p.evaluate(() => localStorage.setItem('cowdrey.pdf:termsAskedAt', String(Date.now() - 31 * 864e5)));
    await p.evaluate(() => window.__cowdreyPdf.terms.ask()); await p.waitForTimeout(300);
    eq(await shown(p), 'Updated Terms of Use and Privacy', 'asked again a month later');
    await p.click('#dialog .dlg-foot .btn.primary');
    eq(await stored(p, 'terms'), latest.hash, 'agreed to the new terms');
    eq(p.errors, [], 'no errors');
    await p.ctx.close();
  });

  await test('terms: older terms on GitHub than the app knows, or none (offline): the app\'s own count; nothing asked', async () => {
    const older = terms.replace(/Last updated:\s*[^·\n]+?(\s*(?:·|$))/m, 'Last updated: January 1, 2020$1') + '\nAn old clause.\n';
    const p = await open({ terms: older, init: () => { localStorage.setItem('cowdrey.pdf:termsLatest', JSON.stringify({ hash: 'old', date: '', at: 0 })); } });
    await p.waitForTimeout(800);
    eq(await shown(p), null, 'not asked');
    eq((await p.evaluate(() => window.__cowdreyPdf.terms.latest())).hash, await p.evaluate(() => window.__cowdreyPdf.terms.built.hash), 'the built-in terms are the newest');
    await p.ctx.close();
  });

  await test('terms: Quit with unsaved changes while the terms question is up: the question about the changes shows at once', async () => {
    const sample = fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')).toString('base64');
    const p = await open({ agreed: false, init: macApp({ files: [{ name: 'Plan.pdf', path: '/Users/me/Docs/Plan.pdf', content: sample }] }) });
    await waitPages(p); await p.waitForTimeout(600);
    eq(await shown(p), 'Terms of Use and Privacy', 'the terms asked');
    await p.evaluate(() => window.__cowdreyPdf.run('rotR')); await p.waitForTimeout(300);
    const quitting = p.evaluate(() => window.__events['flush-and-quit']());
    await p.waitForTimeout(800);
    ok(/save the changes/i.test(await p.textContent('#dialog .dlg-body') || '') || /Plan/.test(await shown(p) || ''), 'the save question: ' + await shown(p));
    await answer(p, 'Cancel'); await p.waitForTimeout(300);
    await quitting;
    eq(await stored(p, 'terms'), null, 'the terms not agreed by the way');
    await p.ctx.close();
  });

  await test('terms: the live demo in a frame on the product page does not ask', async () => {
    const p = await open({ agreed: false });
    const asked = await p.evaluate(async () => { const f = document.createElement('iframe'); f.src = location.href; document.body.append(f); await new Promise((r) => f.onload = r); await new Promise((r) => setTimeout(r, 1500)); const d = f.contentDocument.querySelector('#dialog'); return d && d.open; });
    eq(asked, false, 'not asked in the frame');
    await p.ctx.close();
  });

  await test('terms: automation agrees and closes the question (agreeTerms, for the device tests)', async () => {
    const p = await open({ agreed: false });
    await p.waitForTimeout(400);
    await p.evaluate(() => window.__cowdreyPdf.agreeTerms()); await p.waitForTimeout(200);
    eq(await shown(p), null, 'closed');
    ok(await stored(p, 'terms'), 'agreed');
    await p.ctx.close();
  });
};
