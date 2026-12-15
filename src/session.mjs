import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { Controller } from './controller.mjs';
import { runSteps } from './actions.mjs';
import { installOverlay } from './overlay.js';

async function serveFixture() {
  const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' };
  const files = new Map();
  for (const name of ['index.html', 'result.html', 'studio.css', 'studio.js', 'alpine.svg', 'coast.svg']) {
    files.set('/' + name, await readFile(new URL('../fixture/' + name, import.meta.url)));
  }
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url;
    if (req.method !== 'GET' || !files.has(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': types[path.split('.').at(-1)] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'"
    });
    res.end(files.get(path));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

async function connect(page, origin, controller) {
  const allowed = new Set([origin + '/', origin + '/index.html', origin + '/result.html']);
  let currentId;
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    currentId = undefined;
    if (!allowed.has(frame.url())) controller.stop('left-demo');
  });

  await page.exposeBinding('__autobrowserRequest', async (source, request) => {
    if (source.page !== page || source.frame !== page.mainFrame() ||
        !allowed.has(source.frame.url()) || typeof request?.id !== 'string') return null;
    const { command, id } = request;
    if (command === 'ready') {
      const live = await page.evaluate(() => window.__autobrowser?.id).catch(() => null);
      if (live !== id) return null;
      currentId = id;
    } else {
      if (id !== currentId) return null;
      if (command === 'pause') controller.pause();
      else if (command === 'resume') controller.resume();
      else if (command === 'stop') controller.stop();
      else return null;
    }
    return controller.state;
  });

  const css = await readFile(new URL('./overlay.css', import.meta.url), 'utf8');
  await page.addInitScript(installOverlay, { origin, css });
  async function publish() {
    if (!currentId || page.isClosed()) return;
    await page.evaluate(({ id, state }) => {
      const ui = window.__autobrowser;
      if (ui?.id === id) ui.render(state);
    }, { id: currentId, state: controller.state }).catch(() => {
      // A replacement document obtains the latest state in its own ready handshake.
    });
  }
  let update = Promise.resolve();
  controller.addEventListener('change', () => { update = publish(); });
  return () => update;
}

// Both the scripted demo and the Agent SDK own a fresh local page and control channel.
export async function openSession({ browser, viewport = null, onPageError } = {}) {
  const server = await serveFixture();
  const controller = new Controller();
  let context;
  async function close() {
    controller.stop('closed');
    try { await context?.close(); }
    finally { await server.close(); }
  }

  try {
    context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const local = new URL(route.request().url()).origin === server.origin;
      return local ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on('close', () => controller.stop('closed'));
    page.on('pageerror', () => onPageError?.());
    page.on('console', message => { if (message.type() === 'error') onPageError?.(); });
    const lastUpdate = await connect(page, server.origin, controller);
    await page.goto(server.origin + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__autobrowser?.ready, null, { timeout: 5000 });
    return { page, controller, lastUpdate, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function startDemo(options) {
  const session = await openSession(options);
  const { page, controller, lastUpdate } = session;
  const done = runSteps(page, controller, options.timing).then(async () => {
    await lastUpdate();
    return controller.state;
  });
  return { ...session, done };
}
