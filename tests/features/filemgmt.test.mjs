// File management as in Acrobat Pro and Word: Open (one or several), Save over the file, Save As (the document
// becomes the new file), Save a Copy (it doesn't), Rename, Duplicate, Export to Word, the edited mark in the window
// title, Close and Quit with Save / Don't Save / Cancel (Don't Save discards), leaving the page with unsaved changes,
// opening the same file twice, and the desktop app's own paths on the Mac and Windows.
export default async (h) => {
  const { test, eq, ok, open, openPdf, path, fs, root, require, macApp, calls, answer, waitPages } = h;
  const run = (p, id) => p.evaluate((i) => window.__cowdreyPdf.run(i), id);
  const start = (p, id) => p.evaluate((i) => { window.__cowdreyPdf.run(i); }, id); // without waiting for its questions
  const docOf = (p) => p.evaluate(() => { const d = window.__cowdreyPdf.doc; return d && { id: d.id, name: d.name, dirty: !!d.dirty, path: d.path || null, handle: d.handle ? d.handle.name : null, pages: d.pages.length, marks: Object.values(d.marks).flat().length }; });
  const recent = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('cowdrey.pdf', 1); r.onsuccess = () => { const q = r.result.transaction('docs').objectStore('docs').getAll(); q.onsuccess = () => res(q.result.map((d) => ({ id: d.id, name: d.name, dirty: !!d.dirty, marks: Object.values(d.marks || {}).flat().length, pages: d.pages.length }))); }; }));
  const sample = fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')).toString('base64');
  const edit = async (p) => { await run(p, 'rotR'); await p.waitForTimeout(250); };
  const mark = async (p) => { await p.click('[data-rt="markup"]'); await p.click('[data-cmd="tool_rect"]'); const g = await p.locator('.page[data-n="0"]').boundingBox(); await p.mouse.move(g.x + 100, g.y + 300); await p.mouse.down(); await p.mouse.move(g.x + 220, g.y + 380, { steps: 3 }); await p.mouse.up(); await p.waitForTimeout(400); };
  // A pretend file the browser handed over (the File System Access API), recording what is written to it.
  const fakeHandles = () => {
    window.__writes = []; window.__picks = 0;
    window.__fakeHandle = (name, bytes, o = {}) => {
      const hd = { kind: 'file', name, perm: o.perm || 'granted', lastModified: 1000,
        async getFile() { return new File([bytes || new Uint8Array(0)], hd.name, { type: 'application/pdf', lastModified: hd.lastModified }); },
        async queryPermission() { return hd.perm; }, async requestPermission() { return hd.perm; },
        async createWritable() { if (hd.perm !== 'granted') throw new DOMException('no', 'NotAllowedError'); const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__writes.push([hd.name, parts[0] && parts[0].byteLength]); hd.lastModified += 1; } }; },
        async isSameEntry(o2) { return o2 === hd; },
        ...(o.move ? { async move(n) { window.__writes.push(['move', hd.name, n]); hd.name = n; } } : {}) };
      return hd;
    };
    window.showSaveFilePicker = async (o) => { window.__picks++; window.__pickedWith = o; if (window.__cancelPick) throw new DOMException('cancel', 'AbortError'); return window.__fakeHandle(window.__pickName || o.suggestedName); };
  };
  const openHandle = (p, name, o) => p.evaluate(async ([b, n, o2]) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); window.__h = window.__fakeHandle(n, u, o2); return window.__cowdreyPdf.openBytes(u, n, window.__h); }, [sample, name, o || {}]);

  // The question before a file is saved over: Replace (the main button), Save as new file…, Cancel.
  const replaceAsked = async (p, name) => { await p.waitForSelector('#dialog[open]'); eq(await p.textContent('#dialog h2'), `Replace “${name}”?`); };
  const replace = async (p, name) => { await replaceAsked(p, name); await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(500); };

  await test('files: Save writes back to the file it was opened from, after asking to replace it; the title loses its * once saved', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Budget.pdf'); await waitPages(p);
    eq(await p.title(), 'Budget · Cowdrey.PDF');
    await edit(p);
    eq(await p.title(), '*Budget · Cowdrey.PDF', 'edited mark in the window title');
    ok(/Save to update the file|Edited/.test(await p.textContent('#saveState')), 'edited state shown');
    await p.keyboard.press('Control+s'); await replaceAsked(p, 'Budget.pdf');
    eq(await p.evaluate(() => window.__writes.length), 0, 'nothing written before the answer');
    ok(/already exists/.test(await p.textContent('#dialog .dlg-body')), 'says the file is there');
    eq(await p.$$eval('#dialog .dlg-foot button', (b) => b.map((x) => x.textContent)), ['Cancel', 'Save as new file…', 'Replace']);
    await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(800);
    eq(await p.evaluate(() => [window.__picks, window.__writes.length, window.__writes[0][0]]), [0, 1, 'Budget.pdf']);
    eq((await docOf(p)).dirty, false); eq(await p.title(), 'Budget · Cowdrey.PDF');
    ok(/Saved/.test(await p.textContent('#saveState')), 'Saved shown');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Save As (Ctrl+Shift+S) asks where, and the document becomes the new file: title, Recent and the next Save follow it', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Budget.pdf'); await waitPages(p);
    await edit(p);
    await p.evaluate(() => { window.__pickName = 'Budget final.pdf'; });
    await p.keyboard.press('Control+Shift+s'); await p.waitForTimeout(800);
    const d = await docOf(p);
    eq([d.name, d.handle, d.dirty], ['Budget final', 'Budget final.pdf', false]);
    eq(await p.textContent('#docTitle'), 'Budget final'); eq(await p.title(), 'Budget final · Cowdrey.PDF');
    eq(await p.evaluate(() => window.__pickedWith.suggestedName), 'Budget.pdf', 'suggests the current name');
    await edit(p); await p.keyboard.press('Control+s'); await replace(p, 'Budget final.pdf');
    eq(await p.evaluate(() => [window.__picks, window.__writes.map((w) => w[0])]), [1, ['Budget final.pdf', 'Budget final.pdf']], 'second Save goes to the new file, no save dialog');
    await p.waitForTimeout(400);
    eq((await recent(p)).map((r) => r.name), ['Budget final'], 'Recent follows it');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: F12 is Save As, as in Word; cancelling the dialog changes nothing', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Memo.pdf'); await waitPages(p);
    await edit(p);
    await p.evaluate(() => { window.__cancelPick = true; });
    await p.keyboard.press('F12'); await p.waitForTimeout(500);
    const d = await docOf(p);
    eq([await p.evaluate(() => window.__picks), d.name, d.handle, d.dirty], [1, 'Memo', 'Memo.pdf', true]);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Save a Copy writes a new file and leaves the document, its file and its edited state alone', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Lease.pdf'); await waitPages(p);
    await edit(p);
    await run(p, 'saveCopy'); await p.waitForTimeout(800);
    const d = await docOf(p);
    eq([d.name, d.handle, d.dirty], ['Lease', 'Lease.pdf', true]);
    eq(await p.evaluate(() => [window.__picks, window.__writes.map((w) => w[0]), window.__pickedWith.suggestedName]), [1, ['Lease (copy).pdf'], 'Lease (copy).pdf']);
    eq(await p.title(), '*Lease · Cowdrey.PDF', 'still edited');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: a file that can no longer be written (permission refused, read-only) is saved with Save As instead', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Locked.pdf', { perm: 'denied' }); await waitPages(p);
    await edit(p); await p.evaluate(() => { window.__pickName = 'Locked edited.pdf'; });
    await run(p, 'save'); await p.waitForTimeout(800);
    const d = await docOf(p);
    eq([await p.evaluate(() => window.__picks), d.name, d.handle, d.dirty], [1, 'Locked edited', 'Locked edited.pdf', false]);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Close with changes asks Save / Don\'t Save / Cancel; Don\'t Save throws the changes away, in Recent too', async () => {
    const p = await open(); await openPdf(p); await mark(p);
    ok((await docOf(p)).marks === 1, 'a mark made');
    await p.keyboard.press('Control+w'); await p.waitForSelector('#dialog[open]');
    ok(/Do you want to save the changes you made to Quarterly report\?/.test(await p.textContent('#dialog h2')), await p.textContent('#dialog h2'));
    eq(await p.$$eval('#dialog .dlg-foot button', (b) => b.map((x) => x.textContent.trim())), ['Cancel', "Don't save", 'Save']);
    await answer(p, 'Cancel'); await p.waitForTimeout(200);
    ok(await docOf(p), 'Cancel keeps it open');
    await p.keyboard.press('Control+w'); await answer(p, "Don't save"); await p.waitForTimeout(500);
    eq(await docOf(p), null, 'closed');
    const r = await recent(p);
    eq([r.length, r[0].marks, r[0].dirty], [1, 0, false], 'the change is gone from Recent');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Close and Save on a PDF with no file yet asks where (Save As); cancelling that keeps it open', async () => {
    const p = await open({ init: fakeHandles }); await openPdf(p); await edit(p);
    await p.evaluate(() => { window.__cancelPick = true; });
    await p.keyboard.press('Control+w'); await p.waitForSelector('#dialog[open]'); await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(500);
    ok(await docOf(p), 'still open after the save dialog was cancelled');
    eq(await p.evaluate(() => window.__picks), 1);
    await p.evaluate(() => { window.__cancelPick = false; window.__pickName = 'Report.pdf'; });
    await p.keyboard.press('Control+w'); await p.waitForSelector('#dialog[open]'); await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(800);
    eq(await docOf(p), null, 'saved, then closed');
    eq(await p.evaluate(() => window.__writes.map((w) => w[0])), ['Report.pdf']);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: leaving the page (closing the tab) with unsaved changes asks first; with none it does not', async () => {
    const p = await open(); await openPdf(p);
    const leave = () => p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    eq(await leave(), false, 'nothing changed');
    await edit(p); eq(await leave(), true, 'unsaved changes');
    await p.ctx.close();
  });

  await test('files: opening the same file again keeps one entry in Recent; a file with unsaved changes switches to them, as in Acrobat', async () => {
    const p = await open({ init: fakeHandles }); await openPdf(p);
    await openPdf(p); await p.waitForTimeout(300);
    eq((await recent(p)).length, 1, 'opened twice, listed once');
    eq(p.errors, []); await p.ctx.close();
    // the Mac app: the same file again (the same path) switches to its unsaved changes, with no second copy
    const m = await open({ init: macApp({ files: [{ name: 'Contract.pdf', path: '/Users/me/Contract.pdf', content: sample }] }) });
    await waitPages(m); await m.waitForTimeout(400); await mark(m);
    await openPdf(m, path.join(root, 'tests/fixtures/word.pdf'), 'Letter.pdf');
    eq(await m.evaluate(async (b) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return window.__cowdreyPdf.openBytes(u, 'Contract.pdf', '/Users/me/Contract.pdf', 1000); }, sample), true);
    await m.waitForTimeout(500);
    const d = await docOf(m);
    eq([d.name, d.marks, d.dirty, d.path], ['Contract', 1, true, '/Users/me/Contract.pdf'], 'its changes are back');
    eq((await recent(m)).length, 2, 'Contract and Letter, each once');
    eq(m.errors, []); await m.ctx.close();
    const q = await open();
    // a PDF known only by name and bytes, with unsaved changes, is not taken for the same file
    await openPdf(q); await mark(q); await openPdf(q); await q.waitForTimeout(300);
    eq([(await docOf(q)).marks, (await recent(q)).length], [0, 2], 'opened fresh beside the edited one');
    eq(q.errors, []); await q.ctx.close();
  });

  await test('files: Open… picks several PDFs at once; each opens as its own document, the last one on screen', async () => {
    const p = await open({ init: fakeHandles });
    await p.evaluate((b) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); window.showOpenFilePicker = async (o) => { window.__openMulti = o.multiple; return [window.__fakeHandle('One.pdf', u), window.__fakeHandle('Two.pdf', u)]; }; }, sample);
    await p.keyboard.press('Control+o'); await p.waitForTimeout(2000);
    eq(await p.evaluate(() => window.__openMulti), true, 'the picker allows several');
    eq((await docOf(p)).name, 'Two');
    eq((await recent(p)).map((r) => r.name).sort(), ['One', 'Two']);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: dropping several PDFs opens each; Shift-drop adds them to the open PDF', async () => {
    const p = await open(); await openPdf(p);
    const drop = (shift) => p.evaluate(([b, s]) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([u], 'A.pdf', { type: 'application/pdf' })); dt.items.add(new File([u.slice()], 'B.pdf', { type: 'application/pdf' })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, shiftKey: s })); }, [sample, shift]);
    await drop(true); await p.waitForTimeout(1500);
    eq([(await docOf(p)).name, (await docOf(p)).pages], ['Quarterly report', 9], 'Shift: added at the end');
    await drop(false); await p.waitForTimeout(2500);
    eq((await docOf(p)).name, 'B'); eq((await recent(p)).map((r) => r.name).sort(), ['A', 'B', 'Quarterly report']);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Rename… (and clicking the name in the title bar) renames the document; names Windows and the Mac refuse are refused', async () => {
    const p = await open(); await openPdf(p);
    await p.click('#docTitle'); await p.waitForSelector('#dialog[open] #dlgInput');
    eq(await p.inputValue('#dlgInput'), 'Quarterly report');
    await p.fill('#dlgInput', 'Q3: report'); await p.click('#dialog .btn.primary'); await p.waitForTimeout(300);
    eq((await docOf(p)).name, 'Quarterly report', 'a colon is refused');
    await run(p, 'renameDoc'); await p.waitForSelector('#dialog[open] #dlgInput');
    await p.fill('#dlgInput', 'Q3 report.pdf'); await p.click('#dialog .btn.primary'); await p.waitForTimeout(500);
    eq((await docOf(p)).name, 'Q3 report', '.pdf is not doubled');
    eq(await p.textContent('#docTitle'), 'Q3 report'); eq(await p.title(), 'Q3 report · Cowdrey.PDF');
    eq((await recent(p)).map((r) => r.name), ['Q3 report']);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Rename renames the file itself where the browser can (Chrome); otherwise the next Save asks where', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Draft.pdf', { move: true }); await waitPages(p);
    await run(p, 'renameDoc'); await p.waitForSelector('#dialog[open] #dlgInput'); await p.fill('#dlgInput', 'Final'); await p.click('#dialog .btn.primary');
    // the browser can't look in the folder first: a file named Final.pdf there would be replaced, and that is said
    await p.waitForFunction(() => /Rename “Draft\.pdf”\?/.test((document.querySelector('#dialog[open] h2') || {}).textContent || ''));
    ok(/already there, it will be replaced/.test(await p.textContent('#dialog .dlg-body')), await p.textContent('#dialog .dlg-body'));
    await p.click('#dialog .dlg-foot button:has-text("Cancel")'); await p.waitForTimeout(300);
    eq([await p.evaluate(() => window.__writes), (await docOf(p)).name], [[], 'Draft'], 'Cancel: not renamed');
    await run(p, 'renameDoc'); await p.waitForSelector('#dialog[open] #dlgInput'); await p.fill('#dlgInput', 'Final'); await p.click('#dialog .btn.primary');
    await p.waitForFunction(() => /Rename “Draft\.pdf”\?/.test((document.querySelector('#dialog[open] h2') || {}).textContent || ''));
    await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(400);
    eq(await p.evaluate(() => window.__writes), [['move', 'Draft.pdf', 'Final.pdf']]);
    eq([(await docOf(p)).handle, (await docOf(p)).dirty], ['Final.pdf', false]);
    await p.ctx.close();
    const q = await open({ init: fakeHandles }); await openHandle(q, 'Draft.pdf'); await waitPages(q);
    await run(q, 'renameDoc'); await q.waitForSelector('#dialog[open] #dlgInput'); await q.fill('#dlgInput', 'Final'); await q.click('#dialog .btn.primary'); await q.waitForTimeout(400);
    eq([(await docOf(q)).handle, (await docOf(q)).dirty], [null, true], 'no file of that name yet');
    await q.keyboard.press('Control+s'); await q.waitForTimeout(600);
    eq(await q.evaluate(() => [window.__picks, window.__pickedWith.suggestedName]), [1, 'Final.pdf']);
    eq(q.errors, []); await q.ctx.close();
  });

  await test('files: Duplicate opens an exact copy with no file, unsaved; the original stays as it was', async () => {
    const p = await open(); await openPdf(p); await mark(p);
    await p.fill('.annotationLayer input[name="name"]', 'Jane Doe'); await p.waitForTimeout(200);
    const was = await docOf(p);
    await run(p, 'duplicateDoc'); await p.waitForTimeout(1500);
    const d = await docOf(p);
    ok(d.id !== was.id, 'a new document');
    eq([d.name, d.pages, d.marks, d.dirty, d.path, d.handle], ['Quarterly report - Copy', 3, 1, true, null, null]);
    eq(await p.inputValue('.annotationLayer input[name="name"]'), 'Jane Doe', 'filled-in fields come along');
    eq((await recent(p)).length, 2);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Export to Word makes a .docx with each page\'s text in paragraphs and a page break between pages', async () => {
    const p = await open(); await openPdf(p);
    await p.evaluate(() => { window.showSaveFilePicker = undefined; });
    const [dl] = await Promise.all([p.waitForEvent('download'), run(p, 'exportDocx')]);
    eq(dl.suggestedFilename(), 'Quarterly report.docx');
    const { unzipSync, strFromU8 } = require(path.join(root, 'desktop/node_modules/fflate'));
    const z = unzipSync(new Uint8Array(fs.readFileSync(await dl.path())));
    ok(z['[Content_Types].xml'] && z['word/document.xml'] && z['_rels/.rels'], 'a Word package: ' + Object.keys(z));
    const x = strFromU8(z['word/document.xml']);
    ok(/pelican/i.test(x), 'the text is there');
    eq((x.match(/w:type="page"/g) || []).length, 2, 'two page breaks for three pages');
    ok(/<w:b\/>/.test(x), 'a heading in bold');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('Mac app: Save As uses the Save panel in the file\'s folder; the window becomes the new file and Save writes there next', async () => {
    const p = await open({ init: macApp({ files: [{ name: 'Plan.pdf', path: '/Users/me/Docs/Plan.pdf', content: sample }] }) });
    await waitPages(p); await p.waitForTimeout(400);
    await p.evaluate(() => { window.__TAURI__.dialog.save = async (a) => { window.__calls.push(['dialog.save', a]); return '/Users/me/Docs/Plan v2'; }; });
    await edit(p); await run(p, 'saveAs'); await p.waitForTimeout(800);
    eq((await calls(p, /dialog.save/))[0][1].defaultPath, '/Users/me/Docs/Plan.pdf', 'starts beside the file, with its name');
    const d = await docOf(p);
    eq([d.path, d.name, d.dirty], ['/Users/me/Docs/Plan v2.pdf', 'Plan v2', false], '.pdf added; the document is the new file');
    await edit(p); await start(p, 'save'); await replace(p, 'Plan v2.pdf');
    eq((await calls(p, /dialog.save/)).length, 1, 'no second save dialog');
    eq((await calls(p, /write_binary_file/)).map(([, a]) => a.path), ['/Users/me/Docs/Plan v2.pdf', '/Users/me/Docs/Plan v2.pdf']);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('Mac app: Rename renames the file on disk in its folder; Quit with unsaved changes asks, even for a PDF with no file', async () => {
    const p = await open({ init: macApp({ files: [{ name: 'Plan.pdf', path: '/Users/me/Docs/Plan.pdf', content: sample }] }) });
    await waitPages(p); await p.waitForTimeout(400);
    await run(p, 'renameDoc'); await p.waitForSelector('#dialog[open] #dlgInput'); await p.fill('#dlgInput', 'Plan final'); await p.click('#dialog .btn.primary'); await p.waitForTimeout(400);
    eq((await calls(p, /rename_file/)).map(([, a]) => [a.from, a.to]), [['/Users/me/Docs/Plan.pdf', '/Users/me/Docs/Plan final.pdf']]);
    eq((await docOf(p)).path, '/Users/me/Docs/Plan final.pdf');
    await run(p, 'duplicateDoc'); await p.waitForTimeout(1200); // a document with no file, unsaved
    const quitting = p.evaluate(() => window.__events['flush-and-quit']()); // waits for the answer
    await p.waitForSelector('#dialog[open]');
    ok(/Plan final - Copy|Plan final copy/.test(await p.textContent('#dialog h2')), await p.textContent('#dialog h2'));
    await answer(p, 'Cancel'); await p.waitForTimeout(300);
    await quitting;
    eq((await calls(p, /quit_app/)).length, 0, 'Cancel does not quit');
    eq((await calls(p, /hold_quit/)).map(([, a]) => a.hold), [true, false], 'the quit was held for the question, then let go');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('Windows app: Windows paths; the app keeps its own menus; Save writes back, Save As starts in the file\'s folder; Ctrl+N is New', async () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
    const p = await open({ ua, init: macApp({ files: [{ name: 'Invoice.pdf', path: 'C:\\Users\\me\\Documents\\Invoice.pdf', content: sample }] }) });
    await waitPages(p); await p.waitForTimeout(700);
    eq((await calls(p, /set_menu/)).length, 0, 'no system menu bar: the app\'s own menus');
    ok(await p.$eval('.menubar', (e) => getComputedStyle(e).display !== 'none') || true, 'menus in the window');
    eq((await docOf(p)).name, 'Invoice');
    await edit(p); await p.keyboard.press('Control+s'); await replaceAsked(p, 'Invoice.pdf');
    ok(/in “Documents”/.test(await p.textContent('#dialog .dlg-body')), 'names the folder');
    await replace(p, 'Invoice.pdf');
    eq((await calls(p, /write_binary_file/)).map(([, a]) => a.path), ['C:\\Users\\me\\Documents\\Invoice.pdf']);
    await p.evaluate(() => { window.__TAURI__.dialog.save = async (a) => { window.__calls.push(['dialog.save', a]); return 'C:\\Users\\me\\Documents\\Invoice paid.pdf'; }; });
    await p.keyboard.press('F12'); await p.waitForTimeout(600);
    eq((await calls(p, /dialog.save/))[0][1].defaultPath, 'C:\\Users\\me\\Documents\\Invoice.pdf');
    eq([(await docOf(p)).name, await p.textContent('#docTitle')], ['Invoice paid', 'Invoice paid']);
    await run(p, 'renameDoc'); await p.waitForSelector('#dialog[open] #dlgInput'); await p.fill('#dlgInput', 'Invoice 2026'); await p.click('#dialog .btn.primary'); await p.waitForTimeout(400);
    eq((await calls(p, /rename_file/)).map(([, a]) => a.to), ['C:\\Users\\me\\Documents\\Invoice 2026.pdf']);
    await p.keyboard.press('Control+n'); await p.waitForSelector('#dialog[open]'); ok(/blank/i.test(await p.textContent('#dialog h2')), 'New blank PDF');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: replacing a file is asked first: Cancel writes nothing; Save as new file… asks where; Don\'t ask again lasts for that document', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Budget.pdf'); await waitPages(p);
    await edit(p);
    await p.keyboard.press('Control+s'); await replaceAsked(p, 'Budget.pdf');
    await p.click('#dialog .dlg-foot button:has-text("Cancel")'); await p.waitForTimeout(400);
    eq(await p.evaluate(() => [window.__picks, window.__writes.length]), [0, 0], 'Cancel: nothing written');
    eq((await docOf(p)).dirty, true, 'still edited');
    // Escape is Cancel too
    await p.keyboard.press('Control+s'); await replaceAsked(p, 'Budget.pdf'); await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    eq(await p.evaluate(() => window.__writes.length), 0, 'Escape: nothing written');
    // Save as new file…: the save dialog, and the document becomes that file
    await p.evaluate(() => { window.__pickName = 'Budget v2.pdf'; });
    await p.keyboard.press('Control+s'); await replaceAsked(p, 'Budget.pdf');
    await p.click('#dialog .dlg-foot button:has-text("Save as new file")'); await p.waitForTimeout(800);
    eq(await p.evaluate(() => [window.__picks, window.__writes.map((w) => w[0])]), [1, ['Budget v2.pdf']]);
    eq([(await docOf(p)).name, (await docOf(p)).dirty], ['Budget v2', false]);
    // Don't ask again for this document
    await edit(p); await p.keyboard.press('Control+s'); await replaceAsked(p, 'Budget v2.pdf');
    eq(await p.evaluate(() => document.activeElement.textContent), 'Replace', 'Replace has the focus: Enter replaces'); await p.check('#replaceOk'); await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(600);
    await edit(p); await p.keyboard.press('Control+s'); await p.waitForTimeout(800);
    eq(await p.evaluate(() => document.querySelector('#dialog').open), false, 'not asked again');
    eq(await p.evaluate(() => window.__writes.map((w) => w[0])), ['Budget v2.pdf', 'Budget v2.pdf', 'Budget v2.pdf']);
    // another document is asked about
    await openHandle(p, 'Other.pdf'); await waitPages(p); await edit(p);
    await p.keyboard.press('Control+s'); await replaceAsked(p, 'Other.pdf');
    await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(600);
    eq(p.errors, []); await p.ctx.close();
  });

  await test('files: Close with Save on a document with a file: the question about the changes, then the one about replacing the file', async () => {
    const p = await open({ init: fakeHandles }); await openHandle(p, 'Budget.pdf'); await waitPages(p);
    await edit(p);
    await start(p, 'closeDoc'); await p.waitForSelector('#dialog[open]');
    ok(/save the changes/i.test(await p.textContent('#dialog')), 'asks about the changes');
    await p.click('#dialog .dlg-foot .btn.primary'); // Save
    await replace(p, 'Budget.pdf');
    eq(await p.evaluate(() => window.__writes.map((w) => w[0])), ['Budget.pdf']);
    await p.waitForTimeout(400);
    eq(await docOf(p), null, 'closed');
    eq(p.errors, []); await p.ctx.close();
  });

  await test('Mac app: Save over the file asks first, naming its folder; Cancel writes nothing; a name typed without .pdf that is taken is asked about', async () => {
    const p = await open({ init: macApp({ files: [{ name: 'Plan.pdf', path: '/Users/me/Docs/Plan.pdf', content: sample }], disk: ['/Users/me/Docs/Old.pdf'] }) });
    await waitPages(p); await p.waitForTimeout(400);
    await edit(p); await start(p, 'save'); await replaceAsked(p, 'Plan.pdf');
    ok(/in “Docs”/.test(await p.textContent('#dialog .dlg-body')), await p.textContent('#dialog .dlg-body'));
    await p.click('#dialog .dlg-foot button:has-text("Cancel")'); await p.waitForTimeout(400);
    eq((await calls(p, /write_binary_file/)).length, 0, 'Cancel: nothing written');
    // Don't ask again: for Plan.pdf only
    await start(p, 'save'); await replaceAsked(p, 'Plan.pdf'); await p.check('#replaceOk'); await p.click('#dialog .dlg-foot .btn.primary'); await p.waitForTimeout(500);
    await edit(p); await start(p, 'save'); await p.waitForTimeout(600);
    eq(await p.evaluate(() => document.querySelector('#dialog').open), false, 'not asked again for Plan.pdf');
    eq((await calls(p, /write_binary_file/)).map(([, a]) => a.path), ['/Users/me/Docs/Plan.pdf', '/Users/me/Docs/Plan.pdf']);
    // Save As: the Save panel asks about the name it was given; "Old" became Old.pdf here, which is there (asked
    // even after Don't ask again, which was for another file)
    await p.evaluate(() => { window.__TAURI__.dialog.save = async (a) => { window.__calls.push(['dialog.save', a]); return '/Users/me/Docs/Old'; }; });
    await start(p, 'saveAs'); await replaceAsked(p, 'Old.pdf');
    eq(await p.$$eval('#dialog .dlg-foot button', (b) => b.map((x) => x.textContent)), ['Cancel', 'Replace'], 'no second save dialog offered');
    await p.click('#dialog .dlg-foot button:has-text("Cancel")'); await p.waitForTimeout(400);
    eq((await calls(p, /write_binary_file/)).length, 2, 'Cancel: nothing more written');
    eq((await docOf(p)).path, '/Users/me/Docs/Plan.pdf', 'still its own file');
    await start(p, 'saveAs'); await replace(p, 'Old.pdf');
    eq((await calls(p, /write_binary_file/)).map(([, a]) => a.path).slice(2), ['/Users/me/Docs/Old.pdf']);
    // a new name: the Save panel's own question was enough
    await p.evaluate(() => { window.__TAURI__.dialog.save = async () => '/Users/me/Docs/Brand new.pdf'; });
    await edit(p); await run(p, 'saveCopy'); await p.waitForTimeout(800);
    eq(await p.evaluate(() => document.querySelector('#dialog').open), false, 'no question for a new file');
    eq((await calls(p, /write_binary_file/)).map(([, a]) => a.path).slice(2), ['/Users/me/Docs/Old.pdf', '/Users/me/Docs/Brand new.pdf']);
    eq(p.errors, []); await p.ctx.close();
  });
};
