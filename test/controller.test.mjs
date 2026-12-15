import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller } from '../src/controller.mjs';

test('接管会取消旧等待，继续时发放新的运行信号', async () => {
  const task = new Controller();
  const first = await task.whenRunning();
  assert.equal(task.state.status, 'RUNNING');
  const waiting = sleep(30_000, null, { signal: first });
  task.pause();
  assert.equal(task.state.status, 'PAUSED');
  assert.ok(first.aborted);
  await assert.rejects(waiting, { name: 'AbortError' });

  let resumed = false;
  const next = task.whenRunning().then(signal => { resumed = true; return signal; });
  await sleep(10);
  assert.equal(resumed, false);
  task.resume();
  assert.equal((await next).aborted, false);
  assert.equal(first.aborted, true);
  assert.equal(task.state.status, 'RUNNING');
});

test('暂停中停止会唤醒循环，旧消息无法复活任务', async () => {
  const task = new Controller();
  task.progress(2, 5, '填写留言');
  task.pause();
  const waiting = task.whenRunning();
  task.stop();
  const terminal = task.state;
  assert.equal(await waiting, null);
  task.resume();
  task.progress(3, 5, '切换风景');
  task.pause();
  task.stop();
  assert.equal(task.state, terminal);
  assert.equal(task.state.status, 'STOPPED');
  assert.equal(task.state.step, 2);
  assert.equal(await task.whenRunning(), null);
});

test('只有真实的状态和进度变化增加版本，运行中可直接停止', async () => {
  const task = new Controller();
  const signal = await task.whenRunning();
  const initial = task.state.revision;
  task.resume();
  task.progress(1, 5, '填写称呼');
  task.progress(1, 5, '填写称呼');
  assert.equal(task.state.revision, initial + 1);
  task.stop('completed');
  assert.equal(task.state.reason, 'completed');
  assert.ok(signal.aborted);
  assert.equal(task.state.revision, initial + 2);
});
