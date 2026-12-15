import { openSession } from './session.mjs';
import { createSnapshotter } from './snapshot.mjs';
import { createExecutor } from './executor.mjs';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// One local browser context, one registry of refs and one in-flight command.
export async function startAgent(options) {
  const { page, controller, lastUpdate, close: closeSession } = await openSession(options);
  let refs;
  try {
    refs = await createSnapshotter(page);
  } catch (error) {
    await closeSession();
    throw error;
  }
  const executor = createExecutor(page, controller, options.timing);
  let busy = false;
  let closing;
  const stopped = () => controller.state.status === 'STOPPED';
  const idle = () => controller.progress(0, 0, '等待指令');
  idle();

  async function run(operation) {
    if (stopped()) fail('STOPPED');
    if (busy) fail('AGENT_BUSY');
    if (controller.state.status === 'PAUSED') fail('PAUSED');
    busy = true;
    try {
      const result = await operation();
      if (stopped()) fail('STOPPED');
      return result;
    } catch (error) {
      if (stopped()) fail('STOPPED');
      throw error;
    } finally {
      if (!stopped()) {
        idle();
        await page.evaluate(() => window.__autobrowser?.resetPreview({ keepPosition: true })).catch(() => {
          // A click can replace the document. Each new overlay starts without a target.
        });
      }
      busy = false;
    }
  }

  async function target(ref, verb, action) {
    const handle = await refs.resolve(ref);
    try {
      const label = verb + ' ' + ref;
      controller.progress(0, 0, label);
      return await action(handle, { label });
    } finally {
      await handle.dispose();
    }
  }

  async function close() {
    controller.stop('closed');
    closing ??= refs.close().finally(closeSession);
    await closing;
  }

  return {
    page, controller, close,
    snapshot: () => run(() => refs.snapshot()),
    click: ref => run(() => target(ref, '点击', executor.click)),
    fill: (ref, text) => run(() => {
      if (typeof text !== 'string') fail('INVALID_ARGUMENT');
      return target(ref, '填写', (handle, options) => executor.fill(handle, text, options));
    }),
    scroll: deltaY => run(() => {
      if (!Number.isSafeInteger(deltaY) || !deltaY) fail('INVALID_ARGUMENT');
      const label = deltaY > 0 ? '向下滚动' : '向上滚动';
      controller.progress(0, 0, label);
      return executor.scroll(deltaY, { label });
    }),
    async stop() {
      controller.stop();
      await lastUpdate();
    }
  };
}
