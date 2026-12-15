// The example chooses refs from each fresh snapshot. No hard-coded numbers or CSS selectors.
function find(snapshot, role, name) {
  const matches = snapshot.elements.filter(el => el.role === role && el.name === name);
  if (matches.length !== 1) throw Object.assign(new Error('演示控件缺失或不唯一'), { code: 'INVALID_TARGET' });
  return matches[0].ref;
}

export async function writePostcard(agent) {
  // The example may be paused between commands. In-flight actions resume inside the executor.
  async function step(command) {
    while (await agent.controller.whenRunning()) {
      try {
        return await command();
      } catch (error) {
        if (error.code !== 'PAUSED') throw error;
      }
    }
    throw Object.assign(new Error('STOPPED'), { code: 'STOPPED' });
  }

  const editor = await step(() => agent.snapshot());
  await step(() => agent.fill(find(editor, 'textbox', '收件人'), '远方的旅人'));
  await step(() => agent.fill(find(editor, 'textbox', '寄语'), '把海风装进信封，等下次见面时拆开。'));
  await step(() => agent.scroll(160));
  await step(() => agent.click(find(editor, 'button', '海岸落日')));
  await step(() => agent.click(find(editor, 'button', '预览明信片')));
  await agent.page.waitForURL('**/result.html', { timeout: 5000 });
  const result = await step(() => agent.snapshot());
  await step(() => agent.click(find(result, 'button', '收藏明信片')));
  const saved = await step(() => agent.snapshot());
  find(saved, 'button', '已收藏 ✓');
}

// Only this scripted example decides when to finish. SDK callers can inspect
// a changed document and choose a new target instead of ending the session.
export async function runPostcardDemo(agent) {
  try {
    await writePostcard(agent);
    agent.controller.stop('completed');
  } catch (error) {
    if (agent.controller.state.status === 'STOPPED') return agent.controller.state;
    if (!['STALE_REF', 'INVALID_TARGET', 'TARGET_BLOCKED'].includes(error.code) &&
        error.name !== 'TimeoutError') throw error;
    agent.controller.stop('target-changed');
  }
  return agent.controller.state;
}
