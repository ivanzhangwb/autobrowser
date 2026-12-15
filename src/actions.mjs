import { setTimeout as sleep } from 'node:timers/promises';

const steps = [
  { id: 'recipient', label: '填写收件人', text: '远方的旅人' },
  { id: 'message', label: '写下寄语', text: '把海风装进信封，等下次见面时拆开。' },
  { id: 'coast', label: '选择海岸风景' },
  { id: 'next', label: '预览明信片' },
  { id: 'save', label: '收藏明信片' }
];

const defaults = { lead: 1200, move: 1250, dwell: 800, character: 350, gap: 950 };
// A failed preview is slower than a quick check for a loading document.
const limits = { retry: 5, wait: 60 };

// Runs synchronously in the current document. Never return user-entered text.
function inspect({ step, phase, state, prefix, previous, duration, sent }) {
  const ui = window.__autobrowser;
  if (!ui?.ready) return 'wait';
  ui.render(state);
  if (!ui.active) return 'wait';
  const { id, text } = step;
  if (id !== 'save' && location.pathname === '/result.html') return 'done';
  const element = document.getElementById(id);
  if (!element) return 'wait';
  if (id === 'coast' && element.getAttribute('aria-pressed') === 'true') return 'done';
  if (id === 'save' && document.getElementById('count').textContent === '1') return 'done';
  if (sent) return 'wait'; // Verify the actual effect before advancing. Never replay a click.
  if (element.matches(':disabled, [readonly]')) return 'wait';
  if (phase !== 'preview' && ui.target !== element) return 'retry';

  // A changed field belongs to the person who edited it, even if it is now empty.
  if (text && (element.value !== prefix || prefix === text)) return 'done';
  if (phase === 'type') {
    if (document.activeElement !== element) return 'retry';
    element.setSelectionRange(prefix.length, prefix.length);
    return 'focused';
  }
  if (phase === 'preview') {
    const rect = element.getBoundingClientRect();
    if (rect.top < 55 || rect.bottom > innerHeight - 90) {
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  const box = element.getBoundingClientRect();
  if (!box.width || !box.height || getComputedStyle(element).visibility !== 'visible') return 'wait';
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (phase === 'preview') {
    ui.preview(element, duration);
    return { x, y, documentId: ui.id };
  }
  if (previous.documentId !== ui.id || Math.hypot(previous.x - x, previous.y - y) > 1 ||
      !element.contains(document.elementFromPoint(x, y))) return 'retry';
  ui.pulse();
  return { x, y };
}

// No queued locator clicks. Every action goes through one final synchronous signal
// check immediately before handing a single click or character to Chromium.
async function attempt(page, controller, signal, step, work, timing) {
  const wait = ms => sleep(ms, undefined, { signal });
  async function check(phase, previous) {
    signal.throwIfAborted();
    const result = await page.evaluate(inspect, {
      step, phase, previous, ...work, state: controller.state, duration: timing.move
    });
    signal.throwIfAborted();
    return result;
  }

  const preview = await check('preview');
  if (typeof preview === 'string') return preview;
  await wait(timing.move + timing.dwell);
  const point = await check('confirm', preview);
  if (typeof point === 'string') return point;

  signal.throwIfAborted();
  if (!step.text) work.sent = true;
  await page.mouse.click(point.x, point.y);
  signal.throwIfAborted();
  if (!step.text) return 'verify';

  for (const character of step.text.slice(work.prefix.length)) {
    await wait(timing.character);
    const focus = await check('type');
    if (focus !== 'focused') return focus;
    signal.throwIfAborted();
    await page.keyboard.insertText(character);
    work.prefix += character;
    signal.throwIfAborted();
  }
  return 'done';
}

export async function runSteps(page, controller, options) {
  const timing = { ...defaults, ...options };
  let index = 0;
  let work = { prefix: '', sent: false };
  let lead = true;
  let misses = { retry: 0, wait: 0 };
  while (true) {
    const signal = await controller.whenRunning();
    if (!signal) return;
    try {
      signal.throwIfAborted();
      if (index === steps.length) {
        controller.stop('completed');
        return;
      }
      const step = steps[index];
      controller.progress(index + 1, steps.length, step.label);
      if (lead) {
        lead = false;
        await sleep(timing.lead, undefined, { signal });
      }

      const result = await attempt(page, controller, signal, step, work, timing);
      signal.throwIfAborted();
      if (result === 'done' || result === 'verify') {
        misses = { retry: 0, wait: 0 };
        if (result === 'verify') continue;
        index++;
        work = { prefix: '', sent: false };
        await sleep(timing.gap, undefined, { signal });
      } else if (++misses[result] >= limits[result]) {
        misses = { retry: 0, wait: 0 };
        controller.pause('check-target');
      } else {
        await sleep(60, undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted) continue;
      if (page.isClosed()) {
        controller.stop('closed');
      } else if (/Execution context was destroyed|Cannot find context|because of a navigation/.test(error.message)) {
        // A reload can interrupt inspection. Resolve again against the new document.
        await sleep(60, undefined, { signal }).catch(() => {});
      } else {
        controller.stop('error');
        throw error;
      }
    }
  }
}
