// One deterministic, local SDK scenario for the issue report. Use synthetic data only.
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startAgent } from 'autobrowser';

const dir = 'test-results/issue-3';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch();
let agent;
try {
  agent = await startAgent({
    browser, viewport: { width: 1280, height: 840 },
    timing: { move: 430, dwell: 540, character: 160, scroll: 55 }
  });
  const { page } = agent;
  page.setDefaultTimeout(5000);
  const shot = name => page.screenshot({ path: dir + '/' + name + '.jpg', quality: 90 });
  const panel = name => page.getByRole('button', { name, exact: true });
  const editor = await agent.snapshot();
  const ref = name => editor.elements.find(el => el.name === name).ref;
  console.log('Chromium', browser.version(), '· 编辑页控件数', editor.elements.length);

  await agent.fill(ref('收件人'), '远方的旅人');
  const writing = agent.fill(ref('寄语'), '把海风装进信封，等下次见面时拆开。');
  await page.waitForFunction(() => document.querySelector('#message').value.length >= 5);
  await shot('writing');
  await panel('接管').click();
  await panel('继续').waitFor();
  const edit = '愿下一次见面，也有这样的海风。';
  await page.locator('#message').fill(edit);
  await sleep(550);
  assert.equal(await page.locator('#message').inputValue(), edit);
  await shot('takeover');
  await panel('继续').click();
  await writing;
  assert.ok(!JSON.stringify(await agent.snapshot()).includes(edit));

  await agent.click(ref('海岸落日'));
  await agent.click(ref('预览明信片'));
  await page.waitForURL('**/result.html');
  await assert.rejects(agent.click(ref('预览明信片')), { code: 'STALE_REF' });
  const result = await agent.snapshot();
  const save = result.elements.find(el => el.name === '收藏明信片').ref;
  await agent.click(save);
  assert.equal(await page.locator('#count').textContent(), '1');
  assert.equal(await page.locator('#note').textContent(), edit);
  console.log('旧编号 STALE_REF · 预览页收藏按钮', save, '· 保留人工寄语 · 收藏 1 次');
  await agent.stop();
  await assert.rejects(agent.click(save), { code: 'STOPPED' });
  await page.locator('#autobrowser').waitFor({ state: 'detached' });
  await shot('result');
  console.log('终止后再次点击返回 STOPPED · 浮层已清理');
} finally {
  await agent?.close();
  await browser.close();
}
