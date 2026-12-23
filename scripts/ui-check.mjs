/**
 * 通过 Chromium DevTools Protocol 对运行中的 QCL 做 UI 验证与截图。
 * 前置：
 *   node scripts/make-demo-data.mjs
 *   QCL_GAME_DIR=... QCL_DATA_DIR=... npm run desktop:devtools
 * 然后：
 *   npm run ui:check
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const port = Number(process.argv[2] ?? 9222);
const outDir = process.argv[3] ?? '.qcl-demo';

async function connect() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
  if (!page) throw new Error(`找不到页面目标: ${JSON.stringify(targets.map((t) => t.url))}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id;
      pending.set(requestId, { resolve, reject });
      ws.send(JSON.stringify({ id: requestId, method, params }));
    });
  const evaluate = async (expression, awaitPromise = true) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluate failed');
    }
    return result.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(client, expression, timeoutMs = 12_000) {
  const started = Date.now();
  for (;;) {
    if (await client.evaluate(expression)) return true;
    if (Date.now() - started > timeoutMs) return false;
    await wait(250);
  }
}

async function clickNav(client, label) {
  return client.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.nav-item')).find(b => b.textContent.includes(${JSON.stringify(label)}));
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
}

async function screenshot(client, name) {
  await client.evaluate('window.scrollTo(0, 0)');
  await wait(250);
  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(outDir, { recursive: true });
  const path = `${outDir}/${name}.png`;
  fs.writeFileSync(path, Buffer.from(shot.data, 'base64'));
  console.log('screenshot:', path);
  return path;
}

async function clickTheme(client, mode) {
  const label = { auto: '自动', light: '浅色', dark: '深色' }[mode];
  for (let i = 0; i < 3; i += 1) {
    const title = await client.evaluate(`document.querySelector('.topbar button[title^="主题"]')?.getAttribute('title') ?? ''`);
    if (title.includes(label)) return 'READY';
    await client.evaluate(`document.querySelector('.topbar button[title^="主题"]')?.click()`);
    await wait(180);
  }
  return 'FAILED';
}

const client = await connect();
try {
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  await client.evaluate(`localStorage.removeItem('qcl.appearance'); location.reload();`);
  await wait(1000);

  const title = await client.evaluate('document.title');
  console.log('title:', title);

  // 0) 自定义窗口边框与标题栏控制
  const chromeInfo = await client.evaluate(`(() => {
    const titlebar = document.querySelector('.window-titlebar');
    const buttons = Array.from(document.querySelectorAll('.window-control')).map(b => b.getAttribute('aria-label'));
    return {
      titlebar: !!titlebar,
      height: titlebar ? Math.round(titlebar.getBoundingClientRect().height) : 0,
      drag: titlebar ? getComputedStyle(titlebar).webkitAppRegion : '',
      buttons,
    };
  })()`);
  console.log('window chrome:', JSON.stringify(chromeInfo));
  if (!chromeInfo.titlebar || chromeInfo.height < 30 || chromeInfo.drag !== 'drag' || chromeInfo.buttons.length !== 3) {
    throw new Error(`窗口标题栏或控制按钮缺失: ${JSON.stringify(chromeInfo)}`);
  }
  const beforeMax = await client.evaluate('window.qcl.isWindowMaximized()');
  await client.evaluate(`window.qcl.windowAction('toggle-maximize')`);
  await wait(700);
  const afterMax = await client.evaluate('window.qcl.isWindowMaximized()');
  const restoreLabel = await client.evaluate(`document.querySelector('.window-control[aria-label="还原"]')?.getAttribute('aria-label') ?? ''`);
  console.log('window maximize:', JSON.stringify({ beforeMax, afterMax, restoreLabel }));
  if (afterMax === beforeMax || restoreLabel !== '还原') throw new Error('最大化/还原窗口控制未生效');
  await client.evaluate(`window.qcl.windowAction('toggle-maximize')`);
  await wait(700);
  if ((await client.evaluate('window.qcl.isWindowMaximized()')) !== beforeMax) throw new Error('窗口未还原');

  // 1) 实例页 + 启动计划预演
  console.log('nav instances:', await clickNav(client, '实例'));
  await wait(400);
  const previewClick = await client.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '预演');
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
  console.log('preview click:', previewClick);
  if (previewClick !== 'CLICKED') throw new Error('未找到“预演”按钮');
  const planReady = await waitFor(client, 'document.querySelectorAll(".metric").length >= 3');
  const summary = await client.evaluate(`(() => {
    const metrics = Array.from(document.querySelectorAll('.metric')).map(n => n.innerText.replace(/\\n+/g, ' | '));
    const warnings = Array.from(document.querySelectorAll('.warning')).map(n => n.innerText);
    return {
      metrics,
      warnings,
      hasCommandLine: document.body.innerText.includes('完整命令行'),
      hasRationale: document.body.innerText.includes('参数说明'),
      instanceTitle: document.querySelector('.detail-title-row h2')?.textContent ?? null,
    };
  })()`);
  console.log('plan ready:', planReady);
  console.log('plan summary:', JSON.stringify(summary, null, 2));
  if (!planReady || summary.metrics.length < 3) throw new Error('启动计划面板未渲染');
  const hasInstanceInstall = await client.evaluate(`document.body.innerText.includes('安装版本')`);
  if (!hasInstanceInstall) throw new Error('实例页缺少版本安装入口');

  // 2) 主题：浅色 / 深色 / 自动跟随
  console.log('theme light:', await clickTheme(client, 'light'));
  await wait(400);
  const lightTheme = await client.evaluate('document.documentElement.dataset.theme');
  if (lightTheme !== 'light') throw new Error(`浅色主题未生效: ${lightTheme}`);
  await screenshot(client, '01-instances-light');

  console.log('theme dark:', await clickTheme(client, 'dark'));
  await wait(400);
  const darkTheme = await client.evaluate('document.documentElement.dataset.theme');
  if (darkTheme !== 'dark') throw new Error(`深色主题未生效: ${darkTheme}`);
  await screenshot(client, '02-instances-dark');

  console.log('theme auto:', await clickTheme(client, 'auto'));
  await wait(400);
  const autoState = await client.evaluate(`({ theme: document.documentElement.dataset.theme, systemDark: matchMedia('(prefers-color-scheme: dark)').matches })`);
  if (autoState.theme !== (autoState.systemDark ? 'dark' : 'light')) {
    throw new Error(`自动主题未跟随系统: ${JSON.stringify(autoState)}`);
  }
  console.log('auto theme:', JSON.stringify(autoState));

  // 3) 资源市场：真实 Modrinth 搜索 + 项目详情
  console.log('nav market:', await clickNav(client, '资源'));
  const marketReady = await waitFor(client, 'document.querySelectorAll(".market-card").length > 0', 20_000);
  const marketInfo = await client.evaluate(`(() => ({
    cards: document.querySelectorAll('.market-card').length,
    firstTitle: document.querySelector('.market-card .project-title-row strong')?.textContent ?? null,
    context: document.querySelector('.context-row')?.innerText ?? '',
    tabs: Array.from(document.querySelectorAll('.market-tabs button')).map((node) => node.textContent.trim()),
    error: document.querySelector('.alert.error')?.innerText ?? null,
  }))()`);
  console.log('market:', JSON.stringify(marketInfo, null, 2));
  if (!marketReady) throw new Error(`资源市场没有返回结果: ${marketInfo.error ?? 'unknown'}`);
  if (marketInfo.tabs.join(',') !== 'Mods,资源包,光影') throw new Error(`资源页职责不正确: ${marketInfo.tabs.join(',')}`);
  await client.evaluate('document.querySelector(".market-card")?.click()');
  const detailReady = await waitFor(client, 'document.body.innerText.includes("安装到")', 20_000);
  const detailInfo = await client.evaluate(`(() => ({
    title: document.querySelector('.project-detail-head h3')?.textContent ?? null,
    versions: document.querySelectorAll('.project-detail option').length,
    installTarget: document.querySelector('.project-detail .btn.primary')?.textContent?.trim() ?? null,
    deps: document.querySelector('.version-facts')?.innerText ?? null,
  }))()`);
  console.log('project detail:', JSON.stringify(detailInfo, null, 2));
  if (!detailReady) throw new Error('项目详情未渲染安装按钮');

  // 真实安装：通过 UI IPC 下载到当前实例
  const installClick = await client.evaluate(`(() => {
    const btn = document.querySelector('.project-detail .btn.primary');
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
  console.log('install click:', installClick);
  const installReady = await waitFor(client, 'document.querySelector(".install-result") !== null', 60_000);
  const installInfo = await client.evaluate(`(() => ({
    text: document.querySelector('.install-result')?.innerText ?? '',
    items: Array.from(document.querySelectorAll('.install-item')).map(n => n.innerText),
    error: document.querySelector('.project-detail .alert.error')?.innerText ?? null,
  }))()`);
  console.log('install result:', JSON.stringify(installInfo, null, 2));
  if (!installReady) throw new Error(`UI 安装失败: ${installInfo.error ?? installInfo.text}`);
  await screenshot(client, '03-market');

  // 4) 设置 / Java 运行时 / 游戏截图背景
  const demoShots = [
    path.resolve(outDir, 'game', 'screenshots', '2026-01-01_12.00.00.png'),
    path.resolve(outDir, 'data', 'captures', 'last-game.png'),
  ];
  const sampleSource = path.resolve(outDir, '00-home.png');
  const sampleImage = fs.existsSync(sampleSource)
    ? fs.readFileSync(sampleSource)
    : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwS6WQAAAABJRU5ErkJggg==', 'base64');
  for (const target of demoShots) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, sampleImage);
  }

  console.log('nav settings:', await clickNav(client, '设置'));
  const appearanceBeforeGallery = await client.evaluate(`localStorage.getItem('qcl.appearance')`);
  await wait(500);
  const settingsInfo = await client.evaluate(`(() => ({
    javaRows: document.querySelectorAll('.java-row').length,
    themeCards: document.querySelectorAll('.theme-card').length,
    hasPaths: document.body.innerText.includes('游戏目录'),
    hasAbout: document.body.innerText.includes('关于'),
    hasBackground: document.body.innerText.includes('背景'),
    hasImageOpacity: document.body.innerText.includes('图片透明度'),
    hasSurfaceOpacity: document.body.innerText.includes('界面透明度'),
    hasBlur: document.body.innerText.includes('模糊'),
    hasInstall: document.body.innerText.includes('安装游戏版本'),
  }))()`);
  console.log('settings:', JSON.stringify(settingsInfo));
  if (
    settingsInfo.javaRows < 1 ||
    settingsInfo.themeCards !== 3 ||
    !settingsInfo.hasBackground ||
    !settingsInfo.hasImageOpacity ||
    !settingsInfo.hasSurfaceOpacity ||
    settingsInfo.hasBlur ||
    settingsInfo.hasInstall
  ) {
    throw new Error('设置页渲染或职责不符合预期');
  }
  await screenshot(client, '04-settings');

  const shots = await client.evaluate('window.qcl.listBackgroundScreenshots()');
  const shotSources = shots.map((item) => item.source);
  console.log('game screenshots:', JSON.stringify({ count: shots.length, sources: shotSources }));
  if (!shotSources.includes('capture') || !shotSources.includes('screenshots')) {
    throw new Error('截图列表未包含退出前画面与游戏截图');
  }
  const galleryClick = await client.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.background-actions button')).find((node) => node.textContent.trim() === '游戏截图');
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
  if (galleryClick !== 'CLICKED' || !(await waitFor(client, 'document.querySelector(".screenshot-dialog") !== null'))) {
    throw new Error('游戏截图面板未打开');
  }
  await wait(500);
  const galleryInfo = await client.evaluate(`(() => ({
    items: document.querySelectorAll('.screenshot-item').length,
    labels: Array.from(document.querySelectorAll('.screenshot-meta strong')).map((node) => node.textContent.trim()),
  }))()`);
  console.log('screenshot gallery:', JSON.stringify(galleryInfo));
  if (galleryInfo.items < 2) throw new Error('游戏截图面板内容不足');
  await screenshot(client, '04b-screenshots');
  await client.evaluate('document.querySelector(".screenshot-item")?.click()');
  if (!(await waitFor(client, 'document.querySelector(".screenshot-dialog") === null'))) throw new Error('选择截图后面板未关闭');
  const chosenBackground = await client.evaluate(`document.querySelector('.app-backdrop')?.style.backgroundImage ?? ''`);
  if (!chosenBackground.includes('background-') || !chosenBackground.endsWith('.png")')) {
    throw new Error(`游戏截图背景未生效: ${chosenBackground}`);
  }
  console.log('chosen background:', chosenBackground);

  if (appearanceBeforeGallery === null) await client.evaluate(`localStorage.removeItem('qcl.appearance')`);
  else await client.evaluate(`localStorage.setItem('qcl.appearance', ${JSON.stringify(appearanceBeforeGallery)})`);
  await client.evaluate('location.reload()');
  await wait(1200);

  // 5) 首页
  console.log('nav home:', await clickNav(client, '首页'));
  await wait(500);
  const homeInfo = await client.evaluate(`(() => ({
    hero: document.querySelector('.launch-identity h2')?.textContent ?? null,
    launchButton: document.querySelector('.launch-actions .btn.primary')?.textContent?.trim() ?? null,
    instanceCards: document.querySelectorAll('.home-instance').length,
    hasSystemStrip: document.querySelector('.system-strip') !== null,
    hasLog: document.querySelector('.log-panel') !== null,
  }))()`);
  console.log('home:', JSON.stringify(homeInfo));
  if (!homeInfo.hero || !homeInfo.hasSystemStrip || homeInfo.instanceCards < 1 || homeInfo.hasLog) {
    throw new Error('首页渲染不符合预期');
  }
  await screenshot(client, '00-home');

  // 6) 自定义背景与界面透明度：文字与边框必须保持不透明
  const bgPath = path.resolve(outDir, 'background.svg');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    bgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1b22"/><stop offset="1" stop-color="#123b34"/></linearGradient><radialGradient id="r" cx="0.8" cy="0.2" r="0.7"><stop offset="0" stop-color="#3ddc97" stop-opacity="0.5"/><stop offset="1" stop-color="#3ddc97" stop-opacity="0"/></radialGradient></defs><rect width="1600" height="1000" fill="url(#g)"/><rect width="1600" height="1000" fill="url(#r)"/></svg>',
  );
  const bgUrl = pathToFileURL(bgPath).href;
  const previousAppearance = await client.evaluate(`localStorage.getItem('qcl.appearance')`);
  await client.evaluate(
    `localStorage.setItem('qcl.appearance', JSON.stringify({ background: ${JSON.stringify(bgUrl)}, backgroundOpacity: 65, surfaceOpacity: 65 })); location.reload();`,
  );
  await wait(1400);
  const backgroundInfo = await client.evaluate(`(() => {
    const node = document.querySelector('.app-backdrop');
    const style = getComputedStyle(node);
    const title = document.querySelector('.launch-identity h2');
    const titleStyle = title ? getComputedStyle(title) : null;
    const card = document.querySelector('.launch-card');
    const cardStyle = card ? getComputedStyle(card) : null;
    return {
      image: style.backgroundImage,
      filter: style.filter,
      backdropOpacity: style.opacity,
      loaded: style.backgroundImage.includes('background.svg'),
      surface: getComputedStyle(document.documentElement).getPropertyValue('--surface-opacity').trim(),
      surfaceBackground: getComputedStyle(document.querySelector('.app-surface')).backgroundColor,
      textColor: titleStyle?.color ?? null,
      textOpacity: titleStyle?.opacity ?? null,
      borderColor: cardStyle?.borderTopColor ?? null,
    };
  })()`);
  console.log('background:', JSON.stringify(backgroundInfo));
  if (
    !backgroundInfo.loaded ||
    backgroundInfo.filter !== 'none' ||
    Math.abs(Number(backgroundInfo.backdropOpacity) - 0.65) > 0.02 ||
    backgroundInfo.surface !== '0.65' ||
    backgroundInfo.textOpacity !== '1' ||
    !backgroundInfo.textColor?.startsWith('rgb') ||
    backgroundInfo.textColor.startsWith('rgba') ||
    !backgroundInfo.borderColor?.startsWith('rgb') ||
    backgroundInfo.borderColor.startsWith('rgba')
  ) {
    throw new Error(`自定义背景或界面透明度未生效: ${JSON.stringify(backgroundInfo)}`);
  }
  await screenshot(client, '05-home-background');

  await client.evaluate(
    `localStorage.setItem('qcl.appearance', JSON.stringify({ background: ${JSON.stringify(bgUrl)}, backgroundOpacity: 100, surfaceOpacity: 0 })); location.reload();`,
  );
  await wait(1200);
  const transparentInfo = await client.evaluate(`(() => {
    const title = document.querySelector('.launch-identity h2');
    const titleStyle = title ? getComputedStyle(title) : null;
    const card = document.querySelector('.launch-card');
    return {
      surface: getComputedStyle(document.documentElement).getPropertyValue('--surface-opacity').trim(),
      surfaceBackground: getComputedStyle(document.querySelector('.app-surface')).backgroundColor,
      textColor: titleStyle?.color ?? null,
      textOpacity: titleStyle?.opacity ?? null,
      borderColor: card ? getComputedStyle(card).borderTopColor : null,
    };
  })()`);
  console.log('transparent surfaces:', JSON.stringify(transparentInfo));
  if (
    transparentInfo.surface !== '0' ||
    transparentInfo.textOpacity !== '1' ||
    !transparentInfo.textColor?.startsWith('rgb') ||
    transparentInfo.textColor.startsWith('rgba') ||
    !transparentInfo.borderColor?.startsWith('rgb') ||
    transparentInfo.borderColor.startsWith('rgba')
  ) {
    throw new Error(`完全透明模式未保持文字与边框不透明: ${JSON.stringify(transparentInfo)}`);
  }
  await screenshot(client, '06-home-transparent');

  if (previousAppearance === null) await client.evaluate(`localStorage.removeItem('qcl.appearance')`);
  else await client.evaluate(`localStorage.setItem('qcl.appearance', ${JSON.stringify(previousAppearance)})`);
  await client.evaluate('location.reload()');
  await wait(600);

  console.log('UI_CHECK_OK');
} finally {
  client.close();
}
