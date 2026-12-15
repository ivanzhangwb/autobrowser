// Each continuous run owns a signal. A quick pause/resume still invalidates old work.
export class Controller extends EventTarget {
  #state = Object.freeze({
    status: 'RUNNING', revision: 0, step: 0, total: 0, label: '准备开始', reason: ''
  });
  #run = new AbortController();
  #paused;

  get state() { return this.#state; }

  #update(changes) {
    this.#state = Object.freeze({ ...this.#state, ...changes, revision: this.#state.revision + 1 });
    this.dispatchEvent(new Event('change'));
  }

  progress(step, total, label) {
    const state = this.#state;
    if (state.status !== 'RUNNING') return;
    if (step !== state.step || total !== state.total || label !== state.label) {
      this.#update({ step, total, label });
    }
  }

  pause(reason = 'manual') {
    if (this.#state.status !== 'RUNNING') return;
    this.#paused = Promise.withResolvers();
    this.#update({ status: 'PAUSED', reason });
    this.#run.abort();
  }

  resume() {
    if (this.#state.status !== 'PAUSED') return;
    this.#run = new AbortController();
    this.#update({ status: 'RUNNING', reason: '' });
    this.#paused.resolve();
  }

  stop(reason = 'stopped') {
    if (this.#state.status === 'STOPPED') return;
    this.#update({ status: 'STOPPED', reason });
    this.#run.abort();
    this.#paused?.resolve();
  }

  async whenRunning() {
    while (this.#state.status === 'PAUSED') await this.#paused.promise;
    return this.#state.status === 'RUNNING' ? this.#run.signal : null;
  }
}
