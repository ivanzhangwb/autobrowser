// Produce review evidence from the disposable postcard fixture only.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { startDemo } from '../src/session.mjs';
import { createSnapshotter } from '../src/snapshot.mjs';

const dir = 'test-results/issue-1';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch();
try {
  const demo = await startDemo({ browser, viewport: { width: 1280, height: 840 }, timing: { lead: 60_000 } });
  const { page } = demo;
  const registry = await createSnapshotter(page);
  try {
    await page.getByRole('button', { name: '接管' }).click();
    await page.getByRole('button', { name: '继续' }).waitFor();
    const first = await registry.snapshot();
    assert.deepEqual(first.elements.map(el => el.name), ['收件人', '寄语', '山间晨雾', '海岸落日', '预览明信片']);
    assert.deepEqual(await registry.snapshot(), first);
    console.log('Chromium', browser.version(), '· 两次快照相同');
    console.log(first.text);

    // Review annotations come from the resolved elements, not a separate list of selectors.
    // They are added only after the assertions, then removed by the reload.
    for (const { ref } of first.elements) {
      const handle = await registry.resolve(ref);
      await handle.evaluate((element, number) => {
        const rect = element.getBoundingClientRect();
        const tag = document.createElement('span');
        tag.setAttribute('aria-hidden', 'true');
        tag.textContent = number;
        tag.style.cssText = 'position:fixed;pointer-events:none;z-index:10;background:#1451d0;color:white;' +
          'font:700 15px/26px monospace;box-shadow:0 0 0 2px white;border-radius:9px;padding:0 8px';
        tag.style.left = rect.right - 31 + 'px';
        tag.style.top = rect.top - 11 + 'px';
        document.body.append(tag);
      }, ref);
      await handle.dispose();
    }
    await page.screenshot({ path: dir + '/refs.jpg', quality: 90 });

    await page.reload();
    await page.getByRole('button', { name: '继续' }).waitFor();
    await assert.rejects(registry.resolve(first.elements[0].ref), { code: 'STALE_REF' });
    const after = await registry.snapshot();
    assert.equal(after.elements.length, 5);
    assert.ok(after.elements.every(item => !first.elements.some(prev => prev.ref === item.ref)));
    console.log('刷新后旧编号返回 STALE_REF，新编号', after.elements.map(item => item.ref).join(' '));
  } finally {
    await registry.close();
    await demo.close();
  }
} finally {
  await browser.close();
}
