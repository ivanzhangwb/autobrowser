// Playwright serializes this function. Everything here runs in the top document.
export function installOverlay({ origin, css }) {
  if (window !== top || location.origin !== origin || window.__autobrowser) return;
  if (!['/', '/index.html', '/result.html'].includes(location.pathname)) return;

  const id = crypto.randomUUID();
  const host = document.createElement('div');
  host.id = 'autobrowser';
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css;
  root.innerHTML = `
    <div class="visual" aria-hidden="true">
      <div class="edge"></div>
      <div class="outline" hidden><span class="hint"></span></div>
      <div class="cursor">
        <i></i>
        <svg width="31" height="35" viewBox="0 0 31 35">
          <path d="M2 2L28 18L16 20L10 32Z" stroke-linejoin="round" stroke-width="2.3" stroke="white" fill="#1765ff"/>
        </svg>
      </div>
    </div>
    <section role="group" aria-label="自动化控制">
      <div class="progress" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="info" role="status" aria-live="polite" aria-atomic="true">
        <strong></strong><small></small>
      </div>
      <button type="button" class="toggle"><i></i><span>接管</span></button>
      <button type="button" class="stop"><i></i>终止任务</button>
    </section>`;
  root.prepend(style);
  const find = selector => root.querySelector(selector);
  const panel = find('section');
  const toggle = find('.toggle');
  const cursor = find('.cursor');
  const outline = find('.outline');
  const hint = find('.hint');
  let revision = -1;
  let status, pending, target;
  let moving = false;

  function resetPreview({ keepPosition = false } = {}) {
    target = null;
    moving = false;
    cursor.style.transitionDuration = '0ms';
    cursor.style.opacity = '0';
    if (!keepPosition) cursor.style.transform = '';
    outline.hidden = true;
    delete outline.dataset.target;
  }

  function render(state) {
    if (!state || state.revision <= revision || status === 'STOPPED') return;
    revision = state.revision;
    status = state.status;
    if (status === 'STOPPED') {
      resetPreview();
      listeners.abort();
      host.remove();
      return;
    }
    if (!host.isConnected) document.documentElement.append(host);
    const paused = status === 'PAUSED';
    host.dataset.status = status;
    find('strong').textContent = paused ? '手动接管中' : '自动操作中';
    const step = state.step ? state.step + '/' + state.total + ' · ' : '';
    find('small').textContent = state.reason === 'check-target' ? '请核对目标后继续' : step + state.label;
    find('.toggle span').textContent = paused ? '继续' : '接管';
    if (paused) resetPreview();
    if (!paused && hint.textContent !== state.label) {
      hint.textContent = state.label;
      outline.hidden = true;
    }
  }

  async function request(command) {
    if (status === 'STOPPED' || (pending && command !== 'stop')) return;
    pending = command;
    if (command === 'pause' || command === 'stop') resetPreview();
    try {
      const state = await window.__autobrowserRequest({ command, id });
      render(state);
    } finally {
      if (pending === command) pending = null;
    }
  }
  toggle.onclick = () => request(status === 'RUNNING' ? 'pause' : 'resume');
  find('.stop').onclick = () => request('stop');

  function position() {
    if (!target?.isConnected) return;
    const rect = target.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    if (rect.right + 12 > bounds.left && rect.bottom + 12 > bounds.top &&
        rect.top - 12 < bounds.bottom && rect.left - 12 < bounds.right) {
      panel.classList.toggle('top', rect.top + rect.height / 2 >= innerHeight / 2);
    }
    Object.assign(outline.style, {
      left: rect.left - 5 + 'px', top: rect.top - 5 + 'px',
      width: rect.width + 10 + 'px', height: rect.height + 10 + 'px'
    });
    hint.classList.toggle('below', rect.top < 48);
    hint.style.left = Math.max(0, Math.min(rect.width - hint.offsetWidth, innerWidth - rect.left - hint.offsetWidth - 6)) + 'px';
    cursor.style.transform = 'translate(' + (rect.left + rect.width / 2 - 2) + 'px,' +
      (rect.top + rect.height / 2 - 2) + 'px)';
  }

  function showCursor(duration) {
    outline.hidden = false;
    if (!moving) {
      cursor.style.transform ||= 'translate(32vw, 66vh)';
      cursor.style.opacity = '1';
      cursor.getBoundingClientRect(); // Establish the start point before transitioning.
    }
    moving = true;
    cursor.style.transitionDuration = duration + 'ms';
  }

  function preview(element, duration, label) {
    target = element;
    outline.dataset.target = target.id;
    hint.textContent = label;
    showCursor(duration);
    position();
  }

  function previewScroll(delta, duration) {
    target = null;
    const y = delta > 0 ? '60vh' : '40vh';
    outline.dataset.target = 'scroll';
    outline.style.cssText = 'left:50vw;top:' + y;
    hint.style.left = '0';
    hint.classList.remove('below');
    hint.textContent = delta > 0 ? '↓ 向下滚动' : '↑ 向上滚动';
    showCursor(duration);
    cursor.style.transform = 'translate(50vw,' + y + ')';
  }

  const listeners = new AbortController();
  for (const type of ['scroll', 'resize']) {
    window.addEventListener(type, position, { passive: true, signal: listeners.signal });
  }
  window.__autobrowser = {
    id,
    get ready() { return host.isConnected; },
    get active() { return status === 'RUNNING' && !pending; },
    get target() { return target; },
    render,
    preview,
    previewScroll,
    resetPreview,
    pulse() {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      find('.cursor i').animate(
        [{ transform: 'scale(.25)', opacity: 1 }, { transform: 'scale(1.3)', opacity: 0 }],
        { duration: 440, easing: 'ease-out' }
      );
    }
  };
  document.addEventListener('DOMContentLoaded', () => request('ready'), { once: true });
}
