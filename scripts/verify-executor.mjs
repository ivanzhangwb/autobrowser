// Reproduce a real scroll, a takeover during motion and a stop while paused.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startDemo } from '../src/session.mjs';
import { createExecutor } from '../src/executor.mjs';

const dir = 'test-results/issue-2';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch();
try {
  // Hold the five-step script at its initial wait to exercise one isolated action.
  const demo = await startDemo({ browser, viewport: { width: 1100, height: 480 }, timing: { lead: 60_000 } });
  const { page, controller } = demo;
  try {
    const offset = () => page.evaluate(() => scrollY);
    const button = name => page.getByRole('button', { name, exact: true });
    const shot = name => page.screenshot({ path: dir + '/' + name + '.jpg', quality: 90 });
    page.setDefaultTimeout(5000);
    await button('接管').waitFor();
    const executor = createExecutor(page, controller, { move: 400, dwell: 1000, scroll: 450 });
    const action = assert.rejects(executor.scroll(260), { code: 'STOPPED' });
    await page.locator('[data-target="scroll"]').waitFor();
    await sleep(550);
    await shot('scroll');
    assert.equal(await offset(), 0);
    await page.waitForFunction(() => scrollY >= 48);
    await button('接管').click();
    await button('继续').waitFor();
    const paused = await offset();
    assert.ok(paused > 0 && paused < 260);
    assert.equal(controller.state.status, 'PAUSED');
    await sleep(1000);
    assert.equal(await offset(), paused);
    await shot('paused');
    await button('终止任务').click();
    await action;
    await demo.done;
    await page.locator('#autobrowser').waitFor({ state: 'detached' });
    await sleep(1000);
    assert.equal(await offset(), paused);
    console.log('Chromium', browser.version(), '· 目标 260 px · 预览 0 px · 接管', paused, 'px');
    console.log('暂停 1 秒和终止 1 秒后均为', paused, 'px · STOPPED · 浮层已移除');
  } finally {
    await demo.close();
  }
} finally {
  await browser.close();
}
