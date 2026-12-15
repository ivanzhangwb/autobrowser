import { setTimeout as sleep } from 'node:timers/promises';

const defaults = { move: 1250, dwell: 800, character: 350, scroll: 50 };
const errors = {
  STOPPED: '任务已停止',
  STALE_REF: '目标已失效，请重新获取快照',
  INVALID_ARGUMENT: '请检查输入文字或滚动距离',
  INVALID_TARGET: '目标不支持此操作',
  TARGET_BLOCKED: '目标不可操作，请核对页面'
};

function failure(code) {
  return Object.assign(new Error(errors[code]), { code });
}

// No field values travel back to Node. The first selection replaces the old
// value atomically with the first character. Later selections append to it.
function inspect({ element, initial, phase, previous, state, duration, prefix, text }) {
  if (!element?.isConnected || element.ownerDocument !== document) return 'STALE_REF';
  const ui = window.__autobrowser;
  if (!ui?.ready) return 'wait';
  ui.render(state);
  if (!ui.active) return 'wait';
  if (phase !== 'preview' && element !== ui.target) return 'retry';
  if (element.matches(':disabled, [aria-disabled="true"]')) return 'INVALID_TARGET';
  if (text !== undefined) {
    const supported = element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement && ['text', 'search', 'tel', 'url'].includes(element.type));
    if (!supported || element.readOnly || (element.maxLength >= 0 && text.length > element.maxLength)) {
      return 'INVALID_TARGET';
    }
    if (phase === 'verify') return element.value === prefix ? 'accepted' : 'TARGET_BLOCKED';
    if (prefix == null) initial.value ??= element.value;
    if (element.value !== (prefix ?? initial.value) || element.value === text) return 'done';
    if (phase === 'type') {
      if (element.getRootNode().activeElement !== element) return 'retry';
      element.setSelectionRange(prefix?.length ?? 0, element.value.length);
      return 'focused';
    }
  }

  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height || getComputedStyle(element).visibility !== 'visible') return 'wait';
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (phase === 'preview') {
    if (rect.top < 55 || rect.bottom > innerHeight - 90) {
      const max = document.scrollingElement.scrollHeight - innerHeight - scrollY;
      const delta = Math.round(Math.max(-scrollY, Math.min(max, y - innerHeight / 2)));
      if (delta) return { delta };
    }
    ui.preview(element, duration, state.label);
    return { x, y };
  }
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (Math.hypot(previous.x - x, previous.y - y) > 1 || !element.contains(hit)) return 'retry';
  ui.pulse();
  return { x, y };
}

// Both explicit scroll() and off-screen targets use bounded, synchronous
// increments. Native smooth scrolling could keep moving after a takeover.
function scrollPage({ state, delta, duration, id }) {
  const ui = window.__autobrowser;
  if (id && ui?.id !== id) return 'STALE_REF';
  if (!ui?.ready) return 'wait';
  ui.render(state);
  if (!ui.active) return 'wait';
  if (duration !== undefined) {
    ui.previewScroll(delta, duration);
    return { id: ui.id };
  }
  const before = scrollY;
  window.scrollBy({ top: delta, behavior: 'instant' });
  return before === scrollY ? 'edge' : 'moved';
}

export function createExecutor(page, controller, timing = {}) {
  const speed = { ...defaults, ...timing };

  async function scroll(signal, work) {
    const state = controller.state;
    const preview = await page.evaluate(scrollPage, {
      state, delta: work.remaining, duration: speed.move, id: work.id
    });
    if (typeof preview === 'string') return preview;
    work.id = preview.id;
    await sleep(speed.move + speed.dwell, undefined, { signal });
    while (work.remaining) {
      const delta = Math.sign(work.remaining) * Math.min(48, Math.abs(work.remaining));
      signal.throwIfAborted();
      const result = await page.evaluate(scrollPage, { state, delta, id: work.id });
      if (result === 'edge') return 'done';
      if (result !== 'moved') return result;
      work.remaining -= delta;
      signal.throwIfAborted();
      if (work.remaining) await sleep(speed.scroll, undefined, { signal });
    }
    return 'done';
  }

  async function interact(signal, element, text, initial, work) {
    const check = (phase, previous) => page.evaluate(inspect, {
      element, phase, previous, initial, text, prefix: work.prefix,
      state: controller.state, duration: speed.move
    });

    const preview = await check('preview');
    signal.throwIfAborted();
    if (typeof preview === 'string') return preview;
    if (preview.delta) {
      const result = await scroll(signal, { remaining: preview.delta });
      return result === 'done' ? 'retry' : result;
    }
    await sleep(speed.move + speed.dwell, undefined, { signal });
    const point = await check('confirm', preview);
    if (typeof point === 'string') return point;
    signal.throwIfAborted();
    if (text === undefined) work.sent = true;
    await page.mouse.click(point.x, point.y);
    signal.throwIfAborted();
    if (text === undefined) return 'done';

    const remaining = text.slice(work.prefix?.length ?? 0);
    for (const character of remaining || ['']) {
      await sleep(speed.character, undefined, { signal });
      const focus = await check('type');
      if (focus !== 'focused') return focus;
      signal.throwIfAborted();
      if (character) await page.keyboard.insertText(character);
      else await page.keyboard.press('Backspace');
      work.prefix = (work.prefix ?? '') + character;
      signal.throwIfAborted();
      const result = await check('verify');
      signal.throwIfAborted();
      if (result !== 'accepted') return result;
    }
    return 'done';
  }

  async function run({ element, text, label, work = {} }) {
    let initial;
    let retries = 0;
    let waits = 0;
    try {
      while (true) {
        const signal = await controller.whenRunning();
        if (!signal) throw failure('STOPPED');
        try {
          signal.throwIfAborted();
          if (work.sent || work.remaining === 0) return;
          const { step, total } = controller.state;
          controller.progress(step, total, label);
          if (text !== undefined && !initial && work.prefix == null) {
            initial = await page.evaluateHandle(() => ({}));
          }
          signal.throwIfAborted();
          const result = work.remaining !== undefined ? await scroll(signal, work)
            : await interact(signal, element, text, initial, work);
          signal.throwIfAborted();
          if (result === 'done') return;
          if (result === 'wait') waits++;
          else if (result === 'retry') retries++;
          else throw failure(result);
          if (waits >= 60 || retries >= 5) throw failure('TARGET_BLOCKED');
          await sleep(60, undefined, { signal });
        } catch (error) {
          if (signal.aborted) continue;
          if (page.isClosed()) throw failure('STOPPED');
          if (/Execution context|Cannot find context|navigation|JSHandle|disposed|Unable to adopt/i.test(error.message)) {
            throw failure('STALE_REF');
          }
          throw error;
        }
      }
    } finally {
      await initial?.dispose().catch(() => {});
    }
  }

  return {
    async click(element, { label = '点击目标', work } = {}) {
      if (!element) throw failure('INVALID_TARGET');
      await run({ element, label, work });
    },
    async fill(element, text, { label = '填写文本', work } = {}) {
      if (!element) throw failure('INVALID_TARGET');
      if (typeof text !== 'string') throw failure('INVALID_ARGUMENT');
      await run({ element, text, label, work });
    },
    async scroll(deltaY, { label = deltaY > 0 ? '向下滚动' : '向上滚动' } = {}) {
      if (!Number.isSafeInteger(deltaY) || !deltaY) throw failure('INVALID_ARGUMENT');
      await run({ label, work: { remaining: deltaY } });
    }
  };
}
