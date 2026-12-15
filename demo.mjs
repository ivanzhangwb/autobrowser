import { chromium } from 'playwright';
import { startDemo } from './src/session.mjs';
import { startAgent } from './src/agent.mjs';
import { runPostcardDemo } from './examples/postcard.mjs';

let browser, demo;
const exit = Promise.withResolvers();
function interrupt() {
  demo?.controller.stop('closed');
  exit.resolve();
}

process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

try {
  const useAgent = process.argv.includes('--agent');
  browser = await chromium.launch({
    headless: false, handleSIGINT: false, handleSIGTERM: false,
    args: [useAgent ? '--window-size=1200,740' : '--window-size=1340,940']
  });
  browser.on('disconnected', interrupt);
  const start = useAgent ? startAgent : startDemo;
  demo = await start({
    browser, onPageError: () => console.error('演示页有错误，请检查本地页面。')
  });
  demo.page.on('close', interrupt);
  if (demo.page.isClosed()) interrupt();
  console.log('演示已开始。右下角可接管、继续或终止。关闭演示窗口或按 Ctrl+C 退出。');
  const state = await Promise.race([useAgent ? runPostcardDemo(demo) : demo.done, exit.promise]);
  if (state && state.reason !== 'closed') {
    if (state.reason === 'target-changed') console.log('目标已变化或无法确认，已停止演示。请核对页面，重新运行可开始新任务。');
    console.log(state.reason === 'completed' ? '自动操作已完成。' : '自动操作已终止。');
    console.log('页面已保留，关闭演示窗口即可退出。');
    await exit.promise;
  }
} catch {
  // Avoid printing raw browser diagnostics, which can contain paths or input.
  console.error(browser ? '演示中断，请运行 npm test 检查本地环境。'
    : '无法启动有界面浏览器。请检查图形环境，并运行 npx playwright install chromium。');
  process.exitCode = 1;
} finally {
  await demo?.close();
  await browser?.close();
}
