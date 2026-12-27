// tests/api-smoke.mjs — NEXA 校园数字人 Web 后端 API 冒烟测试（纯 Node 18+，无第三方依赖）
//
// 用法：node tests/api-smoke.mjs
// 流程：清空 tests/.tmp-data → spawn server-web.mjs（PORT=8790 / HOST=127.0.0.1 /
//       NEXA_DATA_DIR=tests/.tmp-data）→ 轮询 /api/health 就绪 → 顺序执行用例 →
//       杀掉子进程并清理临时目录 → 输出统计，失败时进程退出码为 1。
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SERVER = join(ROOT, 'server-web.mjs');
const TMP = join(HERE, '.tmp-data');
const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;

const S = {}; // 用例之间共享的 id / token
const results = [];
let assertCount = 0;
let child = null;
let stopping = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- 断言与用例框架 ---------- */
function fail(msg) { throw new Error(msg); }
function assert(cond, msg) {
  assertCount += 1;
  if (!cond) fail(msg);
}
function assertEqual(actual, expected, msg) {
  assertCount += 1;
  if (actual !== expected) fail(`${msg}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
}
function assertStatus(res, expected, label) {
  assertCount += 1;
  if (res.status !== expected) {
    fail(`${label}：期望 HTTP ${expected}，实际 ${res.status}，响应 ${JSON.stringify(res.body).slice(0, 300)}`);
  }
}

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, error: err && err.message ? err.message : String(err) });
  }
}

/* ---------- HTTP 辅助 ---------- */
async function api(method, path, body, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { _raw: text }; }
  return { status: res.status, body: parsed, headers: res.headers };
}

/* ---------- 测试服务生命周期 ---------- */
function spawnServer() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(join(TMP, 'data', 'uploads'), { recursive: true });
  // 分享用例要求 DATA_DIR 下存在视频文件：准备一个 16 字节的假 mp4
  writeFileSync(join(TMP, 'data', 'share-dummy.mp4'), Buffer.from('0000000000000000'));
  child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', NEXA_DATA_DIR: TMP },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (d) => { if (process.env.DEBUG_SERVER) process.stdout.write(`[server] ${d}`); });
  child.stderr.on('data', (d) => process.stderr.write(`[server:stderr] ${d}`));
  child.on('exit', (code, signal) => {
    if (!stopping) console.error(`\n[警告] 测试服务提前退出 code=${code} signal=${signal}`);
  });
}

async function waitForHealth() {
  const deadline = Date.now() + 20000;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`服务进程已退出（code=${child.exitCode}），无法就绪`);
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return await res.json();
    } catch (err) { lastErr = err; }
    await sleep(150);
  }
  throw new Error(`服务 20s 内未就绪${lastErr ? `：${lastErr.message}` : ''}`);
}

async function stopServer() {
  stopping = true;
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

/* ---------- 用例区 ---------- */
async function runCases() {
  /* ========== 1. 健康检查与配置 ========== */
  await test('GET /api/health 返回服务健康状态', async () => {
    const res = await api('GET', '/api/health');
    assertStatus(res, 200, 'health');
    assertEqual(res.body.ok, true, 'health.ok');
    assertEqual(res.body.service, 'nexa-web', 'health.service');
    assert(!!res.headers.get('x-request-id'), '应回传 X-Request-Id 请求关联头');
  });

  await test('GET /api/config 返回模型配置（测试环境无 Key）', async () => {
    const res = await api('GET', '/api/config');
    assertStatus(res, 200, 'config');
    assertEqual(res.body.hasKey, false, 'config.hasKey');
    assertEqual(typeof res.body.baseUrl, 'string', 'config.baseUrl 类型');
    assertEqual(typeof res.body.videoModel, 'string', 'config.videoModel 类型');
  });

  /* ========== 2. 角色库 ========== */
  await test('GET /api/roles 返回内置角色库', async () => {
    const res = await api('GET', '/api/roles');
    assertStatus(res, 200, 'roles list');
    assert(Array.isArray(res.body.roles), 'roles 应为数组');
    assert(res.body.roles.length >= 6, `内置角色应至少 6 个，实际 ${res.body.roles.length}`);
    const teacher = res.body.roles.find((r) => r.id === 'role-teacher');
    assert(!!teacher && teacher.builtin === true, '应包含内置角色 role-teacher');
  });

  await test('POST /api/roles 缺少 name 返回 400', async () => {
    const res = await api('POST', '/api/roles', { title: '没有名字' });
    assertStatus(res, 400, 'roles create missing name');
    assertEqual(res.body.field, 'name', '错误字段');
  });

  await test('POST /api/roles 新增自定义角色', async () => {
    const res = await api('POST', '/api/roles', {
      name: 'API 测试角色',
      title: '自动化测试 / 冒烟',
      tone: '平稳',
      stylePrompt: '用于接口自动化测试的角色。',
      presetScript: '这是一段测试用预设话术。',
      tags: ['测试', 'API'],
    });
    assertStatus(res, 201, 'roles create');
    assertEqual(res.body.role.builtin, false, '自定义角色 builtin');
    assert(/^role-[A-Za-z0-9_-]{1,64}$/.test(res.body.role.id), '角色 id 格式');
    assertEqual(res.body.role.tags.length, 2, 'tags 归一化');
    S.roleId = res.body.role.id;
  });

  await test('PUT /api/roles/:id 修改角色', async () => {
    const res = await api('PUT', `/api/roles/${S.roleId}`, { name: 'API 测试角色（改）', tone: '轻快' });
    assertStatus(res, 200, 'roles update');
    assertEqual(res.body.role.name, 'API 测试角色（改）', '角色名已更新');
    assertEqual(res.body.role.tone, '轻快', 'tone 已更新');
  });

  await test('PUT /api/roles/:id 修改不存在的角色返回 404', async () => {
    const res = await api('PUT', '/api/roles/role-not-exist', { name: 'x' });
    assertStatus(res, 404, 'roles update 404');
  });

  await test('DELETE /api/roles/:id 内置角色保护返回 400', async () => {
    const res = await api('DELETE', '/api/roles/role-teacher');
    assertStatus(res, 400, 'roles delete builtin');
    assert(String(res.body.error || '').includes('内置'), '错误信息应说明内置保护');
  });

  await test('DELETE /api/roles/:id 删除自定义角色', async () => {
    const res = await api('DELETE', `/api/roles/${S.roleId}`);
    assertStatus(res, 200, 'roles delete');
    assertEqual(res.body.removed, S.roleId, 'removed 应为角色 id');
  });

  await test('DELETE /api/roles/:id 重复删除返回 404', async () => {
    const res = await api('DELETE', `/api/roles/${S.roleId}`);
    assertStatus(res, 404, 'roles delete again');
  });

  /* ========== 3. 模板播报 ========== */
  await test('GET /api/templates 返回内置模板库', async () => {
    const res = await api('GET', '/api/templates');
    assertStatus(res, 200, 'templates list');
    assert(Array.isArray(res.body.templates), 'templates 应为数组');
    assert(res.body.templates.length >= 5, `内置模板应至少 5 个，实际 ${res.body.templates.length}`);
  });

  await test('POST /api/templates 缺 title / 缺 script 均返回 400', async () => {
    let res = await api('POST', '/api/templates', { script: '没有标题' });
    assertStatus(res, 400, 'templates 缺 title');
    assertEqual(res.body.field, 'title', '缺 title 字段');
    res = await api('POST', '/api/templates', { title: '没有话术' });
    assertStatus(res, 400, 'templates 缺 script');
    assertEqual(res.body.field, 'script', '缺 script 字段');
  });

  await test('POST /api/templates 新增模板并解析占位符', async () => {
    const res = await api('POST', '/api/templates', {
      title: 'API 测试模板',
      category: '测试',
      script: '大家好，{{date}}在{{place}}举行{{event}}。',
      tags: ['测试'],
    });
    assertStatus(res, 201, 'templates create');
    assertEqual(res.body.template.title, 'API 测试模板', '模板标题');
    assert(Array.isArray(res.body.template.placeholders), 'placeholders 应为数组');
    assertEqual(res.body.template.placeholders.join(','), 'date,place,event', '占位符解析结果');
    S.tplId = res.body.template.id;
  });

  await test('POST /api/templates/:id/render 缺变量返回 400', async () => {
    const res = await api('POST', `/api/templates/${S.tplId}/render`, { values: { date: '2026-12-09' } });
    assertStatus(res, 400, 'render missing vars');
    assert(Array.isArray(res.body.missing), 'missing 应为数组');
    assert(res.body.missing.includes('place') && res.body.missing.includes('event'), 'missing 应包含 place/event');
  });

  await test('POST /api/templates/:id/render 传齐变量返回 200', async () => {
    const res = await api('POST', `/api/templates/${S.tplId}/render`, {
      values: { date: '2026-12-09', place: '中心广场', event: '社团招新' },
    });
    assertStatus(res, 200, 'render ok');
    assert(!String(res.body.script).includes('{{'), '渲染结果不应残留占位符');
    assert(String(res.body.script).includes('2026-12-09') && String(res.body.script).includes('中心广场'), '渲染结果应填入变量值');
    assert(Array.isArray(res.body.used) && res.body.used.length === 3, 'used 应记录 3 个变量');
  });

  await test('POST /api/templates/:id/render 模板不存在返回 404', async () => {
    const res = await api('POST', '/api/templates/tpl-not-exist/render', { values: {} });
    assertStatus(res, 404, 'render 404');
  });

  await test('PUT /api/templates/:id 修改话术并刷新占位符', async () => {
    const res = await api('PUT', `/api/templates/${S.tplId}`, { script: '欢迎来到{{school}}，今天是{{date}}。' });
    assertStatus(res, 200, 'templates update');
    assertEqual(res.body.template.placeholders.join(','), 'school,date', '修改后占位符');
  });

  await test('DELETE /api/templates/:id 内置保护与删除自定义模板', async () => {
    let res = await api('DELETE', '/api/templates/tpl-ceremony');
    assertStatus(res, 400, 'templates delete builtin');
    res = await api('DELETE', `/api/templates/${S.tplId}`);
    assertStatus(res, 200, 'templates delete custom');
    assertEqual(res.body.removed, S.tplId, 'removed 应为模板 id');
  });

  /* ========== 4. 问答库 ========== */
  await test('GET /api/faqs 返回内置问答库', async () => {
    const res = await api('GET', '/api/faqs');
    assertStatus(res, 200, 'faqs list');
    assert(Array.isArray(res.body.faqs), 'faqs 应为数组');
    assert(res.body.faqs.length >= 5, `内置问答应至少 5 条，实际 ${res.body.faqs.length}`);
    const faq = res.body.faqs.find((f) => f.id === 'faq-address');
    assert(!!faq, '应包含 faq-address');
    S.builtinFaqId = faq.id;
    S.builtinFaqQuestion = faq.question;
  });

  await test('POST /api/faqs 缺 question / 缺 answer 均返回 400', async () => {
    let res = await api('POST', '/api/faqs', { answer: '只有答案' });
    assertStatus(res, 400, 'faqs 缺 question');
    assertEqual(res.body.field, 'question', '缺 question 字段');
    res = await api('POST', '/api/faqs', { question: '只有问题' });
    assertStatus(res, 400, 'faqs 缺 answer');
    assertEqual(res.body.field, 'answer', '缺 answer 字段');
  });

  await test('POST /api/faqs 新增问答', async () => {
    const res = await api('POST', '/api/faqs', {
      question: 'API 测试问题：食堂几点开饭？',
      answer: 'API 测试答案：中午 11:30 开放。',
      category: '测试',
      tags: ['测试', '食堂'],
    });
    assertStatus(res, 201, 'faqs create');
    assert(/^faq-[A-Za-z0-9_-]+$/.test(res.body.faq.id), '问答 id 格式');
    assertEqual(res.body.faq.category, '测试', '分类');
    S.faqId = res.body.faq.id;
  });

  await test('PUT /api/faqs/:id 修改问答', async () => {
    const res = await api('PUT', `/api/faqs/${S.faqId}`, { answer: 'API 测试答案（已更新）：中午 11:00 开放。' });
    assertStatus(res, 200, 'faqs update');
    assertEqual(res.body.faq.answer, 'API 测试答案（已更新）：中午 11:00 开放。', '答案已更新');
  });

  await test('DELETE /api/faqs/:id 删除问答并二次删除返回 404', async () => {
    let res = await api('DELETE', `/api/faqs/${S.faqId}`);
    assertStatus(res, 200, 'faqs delete');
    res = await api('DELETE', `/api/faqs/${S.faqId}`);
    assertStatus(res, 404, 'faqs delete again');
  });

  /* ========== 5. 问答脚本生成 ========== */
  await test('POST /api/scripts/qa 缺参返回 400', async () => {
    const res = await api('POST', '/api/scripts/qa', {});
    assertStatus(res, 400, 'qa missing params');
    assertEqual(res.body.field, 'faqIds', '缺参错误字段');
  });

  await test('POST /api/scripts/qa 选中问答生成脚本', async () => {
    const res = await api('POST', '/api/scripts/qa', {
      faqIds: [S.builtinFaqId],
      roleId: 'role-teacher',
      intro: '大家好，欢迎收听本期校园问答。',
      outro: '以上就是本期内容，感谢收听。',
    });
    assertStatus(res, 200, 'qa generate');
    assertEqual(typeof res.body.script, 'string', 'script 类型');
    assert(res.body.script.includes(S.builtinFaqQuestion), 'script 应包含选中问答的问题');
    assert(res.body.script.includes('感谢收听'), 'script 应包含结尾');
    assertEqual(res.body.segments.length, 4, 'segments 应为 intro+问+答+outro 共 4 段');
    assert(res.body.charCount > 0, 'charCount 应大于 0');
    assertEqual(res.body.role && res.body.role.name, '专业课教师', '关联角色名');
    assertEqual(res.body.compliance && res.body.compliance.passed, true, '合规扫描通过');
  });

  await test('POST /api/scripts/qa 选中问答已不存在返回 400', async () => {
    const res = await api('POST', '/api/scripts/qa', { faqIds: ['faq-not-exist'] });
    assertStatus(res, 400, 'qa unknown faq');
  });

  /* ========== 6. 合规检查 ========== */
  await test('POST /api/compliance/check 命中敏感词 passed=false', async () => {
    const res = await api('POST', '/api/compliance/check', { text: '我们承诺百分百通过，并且无需到场。' });
    assertStatus(res, 200, 'compliance hit');
    assertEqual(res.body.passed, false, '命中敏感词 passed');
    assert(Array.isArray(res.body.hits) && res.body.hits.length >= 2, 'hits 应至少命中 2 个敏感词');
    assert(res.body.hits.some((h) => h.term === '百分百通过'), '应命中百分百通过');
    assertEqual(typeof res.body.checkedAt, 'number', 'checkedAt 时间戳');
  });

  await test('POST /api/compliance/check 未命中 passed=true', async () => {
    const res = await api('POST', '/api/compliance/check', { text: '校园环境优美，欢迎考生和家长来校参观。' });
    assertStatus(res, 200, 'compliance clean');
    assertEqual(res.body.passed, true, '未命中 passed');
    assertEqual(res.body.hits.length, 0, '未命中 hits 应为空');
  });

  await test('POST /api/compliance/check 缺 text 返回 400', async () => {
    const res = await api('POST', '/api/compliance/check', {});
    assertStatus(res, 400, 'compliance missing text');
  });

  await test('GET /api/compliance/terms 返回敏感词库', async () => {
    const res = await api('GET', '/api/compliance/terms');
    assertStatus(res, 200, 'terms');
    assert(Array.isArray(res.body.terms), 'terms 应为数组');
    assert(res.body.terms.includes('包过'), '词库应包含包过');
  });

  /* ========== 7. 操作留痕与审核 ========== */
  await test('GET /api/audit 返回留痕列表', async () => {
    const res = await api('GET', '/api/audit');
    assertStatus(res, 200, 'audit list');
    assert(Array.isArray(res.body.audit), 'audit 应为数组');
    assert(res.body.audit.length > 0, '已有操作留痕');
    assertEqual(typeof res.body.total, 'number', 'total 类型');
    assert(res.body.total >= res.body.audit.length, 'total 应不小于当页条数');
  });

  await test('POST /api/audit/:id/review 非法决策返回 400', async () => {
    const res = await api('POST', '/api/audit/00000000-0000-4000-8000-000000000000/review', { decision: 'maybe' });
    assertStatus(res, 400, 'audit review bad decision');
    assertEqual(res.body.field, 'decision', '非法决策字段');
  });

  await test('POST /api/audit/:id/review 记录不存在返回 404', async () => {
    const res = await api('POST', '/api/audit/00000000-0000-4000-8000-000000000000/review', { decision: 'approved' });
    assertStatus(res, 404, 'audit review 404');
  });

  await test('POST /api/audit/:id/review 审核通过留痕记录', async () => {
    const list = await api('GET', '/api/audit?type=role&limit=5');
    assertStatus(list, 200, 'audit role list');
    assert(list.body.audit.length > 0, '应存在角色类型留痕');
    const target = list.body.audit[0];
    const res = await api('POST', `/api/audit/${target.id}/review`, {
      decision: 'approved',
      reviewer: 'api-test',
      note: '自动化测试审核',
    });
    assertStatus(res, 200, 'audit review approved');
    assertEqual(res.body.record.status, 'approved', '审核后状态');
    assertEqual(res.body.record.reviewer, 'api-test', '审核人');
    assert(res.body.record.reviewedAt > 0, 'reviewedAt 时间戳');
  });

  await test('GET /api/audit?status=approved 过滤生效', async () => {
    const res = await api('GET', '/api/audit?status=approved&limit=20');
    assertStatus(res, 200, 'audit approved filter');
    assert(res.body.audit.length > 0, '应能筛出已通过记录');
    assert(res.body.audit.every((r) => r.status === 'approved'), '过滤结果应全部为 approved');
  });

  /* ========== 8. 分享链接 ========== */
  await test('POST /api/shares 缺 humanId / 缺视频均返回 400', async () => {
    let res = await api('POST', '/api/shares', { videoPath: 'share-dummy.mp4' });
    assertStatus(res, 400, 'shares 缺 humanId');
    assertEqual(res.body.field, 'humanId', '缺 humanId 字段');
    res = await api('POST', '/api/shares', { humanId: 'h-share' });
    assertStatus(res, 400, 'shares 缺 videoPath');
    assertEqual(res.body.field, 'videoPath', '缺 videoPath 字段');
  });

  await test('PUT /api/workspace 建立分享用测试数字人', async () => {
    const res = await api('PUT', '/api/workspace', {
      humans: [{ id: 'h-share', name: '测试数字人', status: 'ready', createdAt: Date.now() }],
      deployments: [],
    });
    assertStatus(res, 200, 'workspace seed');
    assertEqual(res.body.ok, true, 'workspace seed ok');
    assert(res.body.ids.includes('h-share'), 'ids 应包含 h-share');
  });

  await test('POST /api/shares 视频文件不存在返回 400', async () => {
    const res = await api('POST', '/api/shares', { humanId: 'h-share', videoPath: 'no-such-video.mp4' });
    assertStatus(res, 400, 'shares no video');
    assert(String(res.body.error || '').includes('视频文件不存在'), '错误信息应说明视频不存在');
  });

  await test('POST /api/shares 数字人不存在返回 404', async () => {
    const res = await api('POST', '/api/shares', { humanId: 'h-not-exist', videoPath: 'share-dummy.mp4' });
    assertStatus(res, 404, 'shares no human');
  });

  await test('POST /api/shares 创建分享链接', async () => {
    const res = await api('POST', '/api/shares', {
      humanId: 'h-share',
      videoPath: 'share-dummy.mp4',
      title: 'API 测试分享',
      note: '自动化测试创建',
      expiresInHours: 24,
    });
    assertStatus(res, 201, 'shares create');
    assert(/^[0-9a-fA-F-]{36}$/.test(res.body.share.id), '分享 id 应为 UUID');
    assert(typeof res.body.share.token === 'string' && res.body.share.token.length >= 16, '分享 token');
    assertEqual(res.body.share.status, 'active', '分享状态');
    assertEqual(res.body.share.passcodeProtected, false, '无需口令');
    assert(String(res.body.url).startsWith('/s/'), '分享链接路径');
    S.shareId = res.body.share.id;
    S.shareToken = res.body.share.token;
  });

  await test('GET /api/shares?humanId= 按数字人过滤', async () => {
    const res = await api('GET', '/api/shares?humanId=h-share');
    assertStatus(res, 200, 'shares list');
    assert(Array.isArray(res.body.shares), 'shares 应为数组');
    const found = res.body.shares.find((s) => s.id === S.shareId);
    assert(!!found, '列表应包含刚创建的分享');
    assertEqual(found.title, 'API 测试分享', '分享标题');
  });

  await test('POST /api/shares/:token/verify 无口令分享可访问', async () => {
    const res = await api('POST', `/api/shares/${encodeURIComponent(S.shareToken)}/verify`, { passcode: '' });
    assertStatus(res, 200, 'share verify');
    assert(String(res.body.videoUrl || '').startsWith('/api/media/'), '返回视频地址');
    assert(res.body.views >= 1, '访问计数递增');
  });

  await test('POST /api/shares 创建带口令分享', async () => {
    const res = await api('POST', '/api/shares', {
      humanId: 'h-share',
      videoPath: 'share-dummy.mp4',
      title: 'API 测试口令分享',
      passcode: 'abcd1234',
    });
    assertStatus(res, 201, 'shares create passcode');
    assertEqual(res.body.share.passcodeProtected, true, 'passcodeProtected');
    S.passShareId = res.body.share.id;
    S.passShareToken = res.body.share.token;
  });

  await test('POST /api/shares/:token/verify 错误口令返回 401', async () => {
    const res = await api('POST', `/api/shares/${encodeURIComponent(S.passShareToken)}/verify`, { passcode: 'wrong9999' });
    assertStatus(res, 401, 'share verify wrong passcode');
  });

  await test('POST /api/shares/:token/verify 正确口令返回 200（回归 BUG-01）', async () => {
    const res = await api('POST', `/api/shares/${encodeURIComponent(S.passShareToken)}/verify`, { passcode: 'abcd1234' });
    assertStatus(res, 200, 'share verify correct passcode');
    assertEqual(res.body.title, 'API 测试口令分享', '口令分享标题');
  });

  await test('DELETE /api/shares/:id 撤销分享并返回 revoked', async () => {
    const res = await api('DELETE', `/api/shares/${S.shareId}`);
    assertStatus(res, 200, 'shares delete');
    assertEqual(res.body.share.status, 'revoked', '分享状态已撤销');
  });

  await test('POST /api/shares/:token/verify 已撤销分享返回 410', async () => {
    const res = await api('POST', `/api/shares/${encodeURIComponent(S.shareToken)}/verify`, {});
    assertStatus(res, 410, 'share verify revoked');
  });

  await test('DELETE /api/shares/:id 不存在返回 404', async () => {
    const res = await api('DELETE', '/api/shares/11111111-1111-4111-8111-111111111111');
    assertStatus(res, 404, 'shares delete 404');
  });

  /* ========== 9. workspace 与墓碑 ========== */
  await test('GET /api/workspace 返回 humans/deployments', async () => {
    const res = await api('GET', '/api/workspace');
    assertStatus(res, 200, 'workspace get');
    assert(Array.isArray(res.body.humans), 'humans 应为数组');
    assert(Array.isArray(res.body.deployments), 'deployments 应为数组');
    assert(res.body.humans.some((h) => h.id === 'h-share'), '应包含 h-share');
  });

  await test('PUT /api/workspace 非法输入返回 400', async () => {
    const res = await api('PUT', '/api/workspace', { humans: 'not-an-array' });
    assertStatus(res, 400, 'workspace invalid humans');
    assertEqual(res.body.error, 'humans 必须是数组', '非法输入错误信息');
  });

  await test('PUT /api/workspace 新增 h-tomb', async () => {
    const res = await api('PUT', '/api/workspace', { humans: [{ id: 'h-tomb', name: '墓碑测试数字人', status: 'ready' }] });
    assertStatus(res, 200, 'workspace add h-tomb');
    assert(res.body.ids.includes('h-tomb'), '新增后 ids 应包含 h-tomb');
  });

  await test('PUT /api/workspace deletedIds 墓碑生效', async () => {
    const res = await api('PUT', '/api/workspace', { humans: [], deletedIds: ['h-tomb'] });
    assertStatus(res, 200, 'workspace tombstone');
    assert(!res.body.ids.includes('h-tomb'), '删除后响应 ids 不应包含 h-tomb');
    const got = await api('GET', '/api/workspace');
    assert(!got.body.humans.some((h) => h.id === 'h-tomb'), '墓碑后 GET 不应包含 h-tomb');
  });

  await test('PUT /api/workspace 过期客户端尝试复活被墓碑阻断', async () => {
    const res = await api('PUT', '/api/workspace', { humans: [{ id: 'h-tomb', name: '复活尝试' }] });
    assertStatus(res, 200, 'workspace revive attempt');
    assert(!res.body.ids.includes('h-tomb'), '复活请求不应写回 h-tomb');
    const got = await api('GET', '/api/workspace');
    assert(!got.body.humans.some((h) => h.id === 'h-tomb'), 'GET 仍不应包含 h-tomb');
  });

  /* ========== 10. 404 与非法输入 ========== */
  await test('未知路由返回 404', async () => {
    const res = await api('GET', '/api/nonexistent-route');
    assertStatus(res, 404, 'unknown route');
    assert(String(res.body.error || '').includes('未找到路由'), '404 错误信息');
  });

  await test('非法 JSON 请求体返回 400（角色接口）', async () => {
    const res = await api('POST', '/api/roles', '{"name":');
    assertStatus(res, 400, 'invalid json roles');
  });

  await test('非法 JSON 请求体返回 400（workspace 接口）', async () => {
    const res = await api('PUT', '/api/workspace', 'not-a-json');
    assertStatus(res, 400, 'invalid json workspace');
  });

  /* ========== 11. 其他基础接口 ========== */
  await test('GET /api/models 无 Key 时回退内置模型清单', async () => {
    const res = await api('GET', '/api/models');
    assertStatus(res, 200, 'models');
    assert(Array.isArray(res.body.video) && res.body.video.length > 0, 'video 模型列表');
    assert(Array.isArray(res.body.tts) && res.body.tts.length > 0, 'tts 模型列表');
  });

  await test('POST /api/tts 缺 text 返回 400', async () => {
    const res = await api('POST', '/api/tts', {});
    assertStatus(res, 400, 'tts missing text');
  });
}

/* ---------- 入口 ---------- */
async function main() {
  console.log('NEXA 校园数字人 API 冒烟测试');
  console.log(`服务脚本: ${SERVER}`);
  console.log(`测试端口: ${PORT} | 临时数据目录: ${TMP}\n`);

  spawnServer();
  const health = await waitForHealth();
  console.log(`服务已就绪: ${JSON.stringify(health)}\n`);

  try {
    await runCases();
  } finally {
    await stopServer();
    rmSync(TMP, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  results.forEach((r, index) => {
    const no = String(index + 1).padStart(2, '0');
    if (r.ok) console.log(`  ✔ ${no} ${r.name}`);
    else console.log(`  ✘ ${no} ${r.name}\n       ${r.error}`);
  });
  console.log('\n================ 测试统计 ================');
  console.log(`用例: ${results.length} | 通过: ${passed} | 失败: ${failed} | 断言: ${assertCount}`);
  console.log(`结果: ${failed === 0 ? 'PASS' : 'FAIL'}`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch(async (err) => {
  console.error('测试运行失败:', err);
  await stopServer().catch(() => {});
  rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 1;
});