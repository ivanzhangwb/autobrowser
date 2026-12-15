import { setTimeout as sleep } from 'node:timers/promises';
import { createExecutor } from './executor.mjs';

const steps = [
  { id: 'recipient', label: '填写收件人', text: '远方的旅人' },
  { id: 'message', label: '写下寄语', text: '把海风装进信封，等下次见面时拆开。' },
  { id: 'coast', label: '选择海岸风景' },
  { id: 'next', label: '预览明信片' },
  { id: 'save', label: '收藏明信片' }
];

// Only the fixture knows which effects prove a click succeeded. Resolving again
// after reload is safe for its known IDs, never for a snapshot's stale handle.
async function completed(page, id) {
  return page.evaluate(id => {
    if (id !== 'save' && location.pathname === '/result.html') return true;
    if (id === 'coast') return document.getElementById(id)?.getAttribute('aria-pressed') === 'true';
    return id === 'save' && document.getElementById('count')?.textContent === '1';
  }, id);
}

export async function runSteps(page, controller, options = {}) {
  const executor = createExecutor(page, controller, options);
  let index = 0;
  let work = { prefix: '' };
  let lead = true;
  let misses = 0;
  while (true) {
    const signal = await controller.whenRunning();
    if (!signal) return;
    try {
      signal.throwIfAborted();
      if (index === steps.length) {
        controller.stop('completed');
        return;
      }
      const { id, text, label } = steps[index];
      controller.progress(index + 1, steps.length, label);
      if (lead) {
        lead = false;
        await sleep(options.lead ?? 1200, undefined, { signal });
      }
      let done = await completed(page, id);
      signal.throwIfAborted();
      if (!done && !work.sent) {
        const element = await page.$('#' + id);
        try {
          signal.throwIfAborted();
          if (element && text !== undefined) {
            await executor.fill(element, text, { label, work });
            done = true;
          } else if (element) {
            await executor.click(element, { label, work });
          }
        } finally {
          await element?.dispose();
        }
      }
      if (done) {
        misses = 0;
        index++;
        work = { prefix: '' };
        await sleep(options.gap ?? 950, undefined, { signal });
      } else if (++misses >= 60) {
        misses = 0;
        controller.pause('check-target');
      } else {
        await sleep(60, undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted && error.name === 'AbortError') continue;
      if (page.isClosed() || error.code === 'STOPPED') {
        controller.stop('closed');
      } else if (error.code === 'STALE_REF' || /Execution context|Cannot find context|navigation/i.test(error.message)) {
        await sleep(60, undefined, { signal }).catch(() => {});
      } else if (['TARGET_BLOCKED', 'INVALID_TARGET'].includes(error.code)) {
        controller.pause('check-target');
      } else {
        controller.stop('error');
        throw error;
      }
    }
  }
}
