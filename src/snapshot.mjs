import { randomUUID } from 'node:crypto';

const roles = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'radio', 'searchbox', 'slider', 'spinbutton', 'switch',
  'tab', 'textbox', 'treeitem'
]);
const states = new Set(['disabled', 'readonly', 'required', 'checked', 'pressed', 'selected', 'expanded']);

function error(code) {
  return Object.assign(new Error(code), { code });
}

// CDP does not guarantee that its flat array is in reading order.
function candidates(nodes) {
  const index = new Map(nodes.map(node => [node.nodeId, node]));
  const stack = nodes.filter(node => !node.parentId).reverse();
  const ordered = new Map();
  while (stack.length) {
    const node = stack.pop();
    for (const id of (node.childIds ?? []).toReversed()) {
      if (index.has(id)) stack.push(index.get(id));
    }
    if (!node.ignored && node.backendDOMNodeId && roles.has(node.role?.value)) {
      ordered.set(node.backendDOMNodeId, node);
    }
  }
  return ordered;
}

// Executed in the main document. Keep off-screen controls available for scrolling.
function inspect(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected || element.ownerDocument !== document) return false;
  if (element.matches('input[type="password"], input[type="file"], input[type="hidden"]') ||
      /(?:password|one-time-code|cc-)/i.test(element.autocomplete ?? '')) return false;
  for (let root = element; root; root = root.getRootNode().host) {
    if (root.closest('#autobrowser, [inert], [aria-hidden="true"]')) return false;
  }
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
    return false;
  }
  // Chromium can derive another control's accessible name from an editable field.
  const fields = 'input, textarea, select, [contenteditable], [role="textbox"]';
  const labels = element.ariaLabelledByElements ?? [];
  const mask = element.querySelector(fields) || labels.some(label => label.matches(fields) || label.querySelector(fields));
  return { maskName: Boolean(mask) };
}

function describe(node, ref, { maskName }) {
  const entry = { ref, role: node.role.value, name: maskName ? '' : node.name?.value ?? '' };
  for (const { name, value } of node.properties ?? []) {
    if (!states.has(name)) continue;
    if (value.value === 'mixed') entry[name] = 'mixed';
    else if (['true', 'false', true, false].includes(value.value)) {
      entry[name] = value.value === true || value.value === 'true';
    }
  }
  return entry;
}

function line({ ref, role, name, ...flags }) {
  return [ref, role, JSON.stringify(name),
    ...Object.entries(flags).map(([key, value]) => key + '=' + value)].join(' ');
}

export async function createSnapshotter(page) {
  const cdp = await page.context().newCDPSession(page);
  let closed = false;
  let epoch = 0;
  let counter = 0;
  let byNode = new Map();
  const byRef = new Map();

  function invalidate() {
    epoch++;
    byNode.clear();
    byRef.clear();
  }

  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (!frame.parentId) invalidate();
  });
  await cdp.send('Page.enable');

  function check(expected) {
    if (closed || page.isClosed()) throw error('SNAPSHOT_CLOSED');
    if (epoch !== expected) throw error('STALE_REF');
  }

  async function inDocument(action) {
    const expected = epoch;
    check(expected);
    try {
      return await action(expected);
    } catch (cause) {
      check(expected);
      if (/execution context|cannot find context|because of a navigation|could not find object|target navigated/i.test(cause.message)) {
        throw error('STALE_REF');
      }
      throw cause;
    }
  }

  // Release CDP handles as soon as the operation ends, including when a document changes.
  async function withNodes(ids, action) {
    const objectGroup = randomUUID();
    try {
      const objects = await Promise.all(ids.map(async backendNodeId => {
        try {
          const { object } = await cdp.send('DOM.resolveNode', { backendNodeId, objectGroup });
          return object.objectId;
        } catch (cause) {
          if (/No node|Could not find node|detached/i.test(cause.message)) return null;
          throw cause;
        }
      }));
      return await action(objects);
    } finally {
      await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
    }
  }

  async function snapshot(expected) {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const ordered = candidates(nodes);
    const ids = [...ordered.keys()];
    const visible = await withNodes(ids, async objects => {
      const objectId = objects.find(Boolean);
      if (!objectId) return [];
      const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
        objectId, functionDeclaration: `function(...elements) { return elements.map(${inspect}); }`,
        arguments: objects.map(id => id ? { objectId: id } : { value: null }), returnByValue: true
      });
      if (exceptionDetails) throw error('SNAPSHOT_FAILED');
      return result.value;
    });
    check(expected);
    const next = new Map();
    const elements = [];
    byRef.clear();
    ids.forEach((id, i) => {
      if (!visible[i]) return;
      const ref = byNode.get(id) ?? '@' + ++counter;
      next.set(id, ref);
      byRef.set(ref, id);
      elements.push(describe(ordered.get(id), ref, visible[i]));
    });
    byNode = next;
    return { elements, text: elements.map(line).join('\n') };
  }

  async function resolve(ref, expected) {
    if (typeof ref !== 'string' || !/^@[1-9]\d*$/.test(ref) || Number(ref.slice(1)) > counter) {
      throw error('INVALID_REF');
    }
    const id = byRef.get(ref);
    if (!id) throw error('STALE_REF');

    // A temporary non-enumerable property transfers the exact CDP node to Playwright.
    // Avoid selectors, page markup changes and private Playwright APIs.
    const slot = randomUUID();
    const handle = await withNodes([id], async ([objectId]) => {
      if (!objectId) throw error('STALE_REF');
      const { result } = await cdp.send('Runtime.callFunctionOn', {
        objectId, arguments: [{ value: slot }], returnByValue: true,
        functionDeclaration: `function(key) {
          if (!(${inspect})(this)) return false;
          Object.defineProperty(document, key, { value: this, configurable: true });
          return true;
        }`
      });
      if (!result.value) throw error('STALE_REF');
      try {
        return await page.evaluateHandle(key => {
          const element = document[key];
          delete document[key];
          return element?.isConnected ? element : null;
        }, slot);
      } catch (cause) {
        await page.evaluate(key => { delete document[key]; }, slot).catch(() => {});
        throw cause;
      }
    });
    if (!handle.asElement() || byRef.get(ref) !== id || expected !== epoch) {
      await handle.dispose();
      throw error('STALE_REF');
    }
    return handle.asElement();
  }

  async function close() {
    if (closed) return;
    closed = true;
    invalidate();
    if (page.isClosed()) return;
    try {
      await cdp.detach();
    } catch (cause) {
      if (!page.isClosed() && !/closed|detached|no session/i.test(cause.message)) throw cause;
    }
  }

  return {
    snapshot: () => inDocument(snapshot),
    resolve: ref => inDocument(epoch => resolve(ref, epoch)),
    close
  };
}
