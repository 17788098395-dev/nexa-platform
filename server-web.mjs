// NEXA 在线版后端 —— 真接 DashScope 的网页版服务
// 端口默认 8787；Key 从 .nexa/credentials.json 读
import { createServer } from 'node:http';
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream,
  statSync, openSync, writeSync, fsyncSync, closeSync, renameSync, unlinkSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = here;
const PUBLIC = join(ROOT, 'public-web');      // 静态 HTML
// 数据根目录：本地（Windows）沿用项目内 .nexa；云端运行时程序目录只读，改用 TMPDIR 下的可写目录
const DEPLOY_TMP = process.env.TMPDIR || '/tmp';
const DATA_ROOT = process.env.NEXA_DATA_DIR
  || (process.platform === 'win32' ? join(ROOT, '.nexa') : join(DEPLOY_TMP, 'nexa'));
const DATA_DIR = join(DATA_ROOT, 'data');
const UPLOAD_DIR = join(DATA_DIR, 'uploads');
const CONFIG = join(DATA_ROOT, 'credentials.json');

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOAD_DIR, { recursive: true });

/* ---------- 落盘安全：原子写 + 损坏不静默 ----------
   1) writeFileSync 直接覆盖时断电/并发写入会留下半截 JSON；下次读取解析失败，
      旧代码 catch 后返回空对象，用户数据就被“静默清空”了。
      这里统一改为「写临时文件 → fsync → rename」的原子替换。
   2) 读取时把「文件不存在」与「文件损坏」分开：损坏就把坏文件改名保留
      （*.corrupt-<时间戳>），记录到 dataIncidents，/api/health 会暴露出来。
*/
const dataIncidents = [];
function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const fd = openSync(tmp, 'w');
  try {
    if (Buffer.isBuffer(data)) writeSync(fd, data, 0, data.length, null);
    else writeSync(fd, String(data), null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
function readJSONSafe(file, label) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: false, missing: true };
    throw e;
  }
  if (!raw.trim()) return { ok: true, data: null };
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    const bak = `${file}.corrupt-${Date.now()}`;
    let kept = false;
    try { renameSync(file, bak); kept = true; } catch { /* 备份失败也不覆盖原文件 */ }
    const rec = { file: label, at: Date.now(), backup: kept ? bak : null, reason: e.message };
    dataIncidents.push(rec);
    if (dataIncidents.length > 20) dataIncidents.shift();
    console.error(`[data] ${label} 解析失败：${e.message}；` + (kept ? `已备份为 ${bak}` : '备份失败，原文件保持不动'));
    return { ok: false, corrupt: true, backup: kept ? bak : null };
  }
}

// 本机访问基址（阿里云需要能访问到的公网 URL，本机内网穿透才真正可用；先用局域网 IP）
import { networkInterfaces } from 'node:os';
function getLanIp() {
  const nets = networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

/* ---------- 配置 ---------- */
const CONFIG_DEFAULTS = {
  dashscope: {
    apiKey: '',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    videoModel: 'wan2.2-s2v',
    ttsModel: 'cosyvoice-v3-flash',
    voice: 'longanyang',
    resolution: '720P',
  },
};
function readConfig() {
  const r = readJSONSafe(CONFIG, 'credentials.json');
  let cfg = (r.ok && r.data && typeof r.data === 'object') ? r.data : {};
  cfg.dashscope = Object.assign({}, CONFIG_DEFAULTS.dashscope, cfg.dashscope || {});
  return cfg;
}
function writeConfig(cfg) { atomicWrite(CONFIG, JSON.stringify(cfg, null, 2)); }
function getKey() { return readConfig().dashscope.apiKey; }
function getBase() { return readConfig().dashscope.baseUrl || CONFIG_DEFAULTS.dashscope.baseUrl; }
function getModels() {
  const d = readConfig().dashscope;
  return { videoModel: d.videoModel, ttsModel: d.ttsModel, voice: d.voice, resolution: d.resolution };
}

/* ---------- 接口基址白名单 ----------
   旧实现允许把 baseUrl 改成任意地址：随后 /api/tts、/api/generate 会带着
   明文 `Authorization: Bearer <key>` 请求过去，Key 直接外泄。
   这里只放行阿里云 DashScope 域名；本地联调 mock 需显式 NEXA_ALLOW_DEV_BASE=1。 */
const BASE_URL_HOSTS = ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'];
const ALLOW_DEV_BASE = process.env.NEXA_ALLOW_DEV_BASE === '1';
function hostOf(u) {
  try { return new URL(String(u)).hostname.toLowerCase(); } catch { return ''; }
}
function checkBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, error: '接口地址不能为空' };
  let u;
  try { u = new URL(s); } catch { return { ok: false, error: '接口地址格式不正确（需以 https:// 开头）' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: '接口地址只支持 http/https' };
  const host = (u.hostname || '').toLowerCase();
  const isAli = BASE_URL_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
  const isDevLocal = ALLOW_DEV_BASE && (host === 'localhost' || host === '127.0.0.1' || host === '::1');
  if (!isAli && !isDevLocal) {
    return { ok: false, error: '接口地址只允许阿里云 DashScope 域名（dashscope.aliyuncs.com）' };
  }
  const pathPart = u.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${u.origin}${pathPart}` };
}

/* ---------- 动态模型清单（按用户 Key 从账号拉取） ---------- */
let modelCache = { at: 0, data: null };
function dashscopeOrigin() {
  const b = getBase();
  return String(b).replace(/\/+$/, '').replace(/\/api\/v1$/, '');
}
async function fetchAllModels() {
  const key = getKey();
  if (!key) throw new Error('未配置 API Key');
  const origin = dashscopeOrigin();
  const out = [];
  let page = 1, total = Infinity;
  while (out.length < total && page <= 12) {
    const r = await fetch(`${origin}/api/v1/models?page_no=${page}&page_size=100`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`模型清单接口 HTTP ${r.status}`);
    const j = await r.json();
    const list = (j && j.output && j.output.models) || [];
    total = (j && j.output && j.output.total) || list.length;
    out.push(...list);
    if (!list.length) break;
    page += 1;
  }
  return out;
}
async function listClonedVoices() {
  const key = getKey();
  if (!key) return [];
  try {
    const origin = dashscopeOrigin();
    const r = await fetch(`${origin}/api/v1/services/audio/tts/customization`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'voice-enrollment', input: { action: 'list_voice' } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return [];
    const j = await r.json();
    return ((j.output && j.output.voice_list) || []).map(v => ({ id: v.voice_id, status: v.status, targetModel: v.target_model }));
  } catch (e) { return []; }
}

/* ---------- workspace 持久化（原 localStorage 改为文件） ---------- */
const WS_FILE = join(DATA_DIR, 'workspace.json');
function readWS() {
  const r = readJSONSafe(WS_FILE, 'workspace.json');
  const raw = (r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  if (!raw) return { humans: [], deployments: [] };
  return { humans: raw.humans || [], deployments: raw.deployments || [] };
}
function writeWS(ws) { atomicWrite(WS_FILE, JSON.stringify(ws, null, 2)); }

/* 已删除数字人的墓碑：防止被其它标签页/旧客户端的过期保存“复活” */
const TOMB_FILE = join(DATA_DIR, 'tombstones.json');
function readTomb() {
  const r = readJSONSafe(TOMB_FILE, 'tombstones.json');
  return (r.ok && Array.isArray(r.data)) ? r.data : [];
}
function writeTomb(a) { try { atomicWrite(TOMB_FILE, JSON.stringify(a.slice(-2000), null, 2)); } catch (e) { console.error('writeTomb', e); } }

/* ---------- 生成任务记录 ---------- */
const TASKS_FILE = join(DATA_DIR, 'tasks.json');
function readTasks() {
  const r = readJSONSafe(TASKS_FILE, 'tasks.json');
  return (r.ok && Array.isArray(r.data)) ? r.data : [];
}
function writeTasks(t) { atomicWrite(TASKS_FILE, JSON.stringify(t, null, 2)); }

/* ---------- HTTP helpers ---------- */
function sendJSON(res, status, obj) {
  if (res.headersSent) return res.end();
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function sendErr(res, status, message, extra = {}) { sendJSON(res, status, { error: message, ...extra }); }

const BODY_LIMIT = 20 * 1024 * 1024;
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      reject(e);
      req.pause();
    };
    req.on('data', c => {
      if (settled) return;
      size += c.length;
      if (size > BODY_LIMIT) {
        const err = new Error(`上传内容过大（上限 ${Math.round(BODY_LIMIT / 1024 / 1024)}MB），请压缩后再试`);
        err.status = 413;
        return fail(err);
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const buf = Buffer.concat(chunks).toString('utf8');
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch { resolve({ _raw: buf }); }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({});
    });
  });
}

/* ---------- 静态文件 ---------- */
const MIME = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json', '.png':'image/png',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon',
  '.woff2':'font/woff2', '.woff':'font/woff', '.mp4':'video/mp4', '.mp3':'audio/mpeg',
  '.wav':'audio/wav',
};
function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}
// 允许浏览器内联播放/预览的类型；其余一律按附件下载，避免上传内容被当成页面执行（同源 XSS）
// 注意：前端自身的静态资源（.html/.js/.css…）必须内联，否则首页会被当附件下载、整站打不开
const INLINE_SAFE = new Set([
  '.html', '.js', '.css', '.json', '.svg', '.ico', '.woff2', '.woff', '.map',
  '.mp4', '.mp3', '.wav', '.webm', '.m4a', '.png', '.jpg', '.jpeg', '.webp', '.gif',
]);
/**
 * 统一文件响应：Content-Length + 单段 Range(206) + HEAD + 流错误兜底。
 * 旧实现不带 Content-Length 也不解析 Range，视频 seek 失效、部分浏览器直接不播。
 */
function sendFile(req, res, filePath, opts = {}) {
  let st;
  try { st = statSync(filePath); } catch { return sendErr(res, 404, '文件不存在'); }
  if (!st.isFile()) return sendErr(res, 404, '文件不存在');
  const ext = extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const inline = INLINE_SAFE.has(ext);
  const name = opts.name || 'file';
  const headers = {
    'Content-Type': inline ? type : 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
    'Content-Disposition': inline ? `inline; filename="${name}"` : `attachment; filename="${encodeURIComponent(name)}"`,
  };
  const total = st.size;
  const range = String(req.headers.range || '').trim();
  let start = 0;
  let end = total - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (total > 0 && m && (m[1] || m[2])) {
    if (m[1] === '') {
      const n = parseInt(m[2], 10);
      start = Math.max(0, total - n);
    } else {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}`, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  }
  headers['Content-Length'] = String(status === 206 ? end - start + 1 : Math.max(total, 0));
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || total === 0) return res.end();
  const stream = createReadStream(filePath, { start, end });
  stream.on('error', (e) => {
    console.error('[media] 读取失败', filePath, e.message);
    if (!res.headersSent) sendErr(res, 500, '文件读取失败');
    else res.destroy();
  });
  stream.pipe(res);
  return undefined;
}
function serveStatic(req, res, filePath) {
  if (!isFile(filePath)) return false;
  sendFile(req, res, filePath, { name: filePath.split(/[\\/]/).pop() });
  return true;
}

/* ============================================================
   DashScope 调用
   ============================================================ */
async function dashscopeSubmit({ image_url, audio_url, style = 'speech', resolution = '480P', model = 'wan2.2-s2v' }) {
  const key = getKey();
  if (!key) throw new Error('未配置 DashScope API Key');
  // image_url 支持 base64 dataUrl、公网 http(s) URL；音频同样
  // wan2.2-s2v 数据检查器支持 dataUrl（无需公网）
  const res = await fetch(`${getBase()}/services/aigc/image2video/video-synthesis`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-DashScope-Async': 'enable',
    },
    body: JSON.stringify({
      model,
      input: { image_url, audio_url },
      parameters: { style, resolution },
    }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`提交响应无法解析: ${text.slice(0, 300)}`); }
  if (!res.ok) {
    throw new Error(data?.message || data?.error?.message || `提交失败 HTTP ${res.status}`);
  }
  const taskId = data.output?.task_id;
  if (!taskId) throw new Error(`未返回 task_id: ${text.slice(0, 300)}`);
  return { taskId, request_id: data.request_id };
}

async function dashscopePoll(taskId) {
  const key = getKey();
  const res = await fetch(`${getBase()}/tasks/${taskId}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.message || `查询失败 HTTP ${res.status}`);
  const status = data.output?.task_status;
  const videoUrl = data.output?.results?.video_url;
  const err = data.output?.message || data.output?.code;
  return { status, videoUrl, err, raw: data.output };
}

async function downloadTo(url, outPath) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  atomicWrite(outPath, buf);
  return buf.length;
}

// 口播稿 → 音频 URL（CosyVoice v3 flash，同步返回）
async function dashscopeTts(text, voice = 'longanyang', model = 'cosyvoice-v3-flash') {
  const key = getKey();
  if (!key) throw new Error('未配置 DashScope API Key');
  const res2 = await fetch(`${getBase()}/services/audio/tts/SpeechSynthesizer`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: { text, voice, format: 'wav', sample_rate: 24000 } }),
    signal: AbortSignal.timeout(45000),
  });
  const t = await res2.text();
  let d;
  try { d = JSON.parse(t); } catch { throw new Error(`TTS 响应无法解析: ${t.slice(0, 300)}`); }
  if (!res2.ok) throw new Error(d?.message || d?.error?.message || `TTS 失败 HTTP ${res2.status}`);
  const audioUrl = d.output?.audio?.url;
  if (!audioUrl) throw new Error(`TTS 未返回音频 URL: ${t.slice(0, 300)}`);
  return audioUrl;
}

/* ---------- 声音复刻（Voice Enrollment / CosyVoice v3 flash）----------
   用一段 10-30 秒清晰人声复刻用户音色，得到 voice_id 后 TTS 即用该音色。
   audio 支持 data URL（data:audio/...;base64,...），无需公网托管。
*/
async function dashscopeCreateVoice({ audio, prefix, targetModel = 'cosyvoice-v3-flash' }) {
  const key = getKey();
  if (!key) throw new Error('未配置 DashScope API Key');
  const res = await fetch(`${getBase()}/services/audio/tts/customization`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'voice-enrollment',
      input: { action: 'create_voice', target_model: targetModel, prefix, audio },
    }),
    signal: AbortSignal.timeout(120000),
  });
  const t = await res.text();
  let d;
  try { d = JSON.parse(t); } catch { throw new Error(`复刻响应无法解析: ${t.slice(0, 300)}`); }
  if (!res.ok) throw new Error(d?.message || d?.error?.message || `声音复刻失败 HTTP ${res.status}`);
  const voiceId = d.output?.voice_id;
  if (!voiceId) throw new Error(`复刻未返回 voice_id: ${t.slice(0, 300)}`);
  return voiceId;
}

async function dashscopeQueryVoice(voiceId) {
  const key = getKey();
  const res = await fetch(`${getBase()}/services/audio/tts/customization`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'voice-enrollment', input: { action: 'query_voice', voice_id: voiceId } }),
    signal: AbortSignal.timeout(15000),
  });
  const d = await res.json().catch(() => ({}));
  return d?.output?.status;
}

// 复刻并等待就绪（DEPLOYING → OK，通常 3-8 秒）
async function cloneVoiceAndWait(audioDataUrl, prefix) {
  const voiceId = await dashscopeCreateVoice({ audio: audioDataUrl, prefix: prefix || ('nx' + Math.random().toString(36).slice(2, 8)) });
  for (let i = 0; i < 40; i++) {
    const st = await dashscopeQueryVoice(voiceId).catch(() => null);
    if (st === 'OK') return { voiceId, status: 'OK' };
    await new Promise(r => setTimeout(r, 1500));
  }
  return { voiceId, status: 'PENDING' };
}

/* ---------- 后台任务（内存 + 落盘；服务重启后可续跑云端任务） ---------- */
const runningTasks = new Map(); // taskId -> { humanId, status, dsTaskId, videoUrl, error, localPath, progress }

function upsertTaskRecord(taskId, patch) {
  const tasks = readTasks();
  let rec = tasks.find(t => t.taskId === taskId);
  if (!rec) { rec = { taskId, createdAt: Date.now() }; tasks.push(rec); }
  Object.assign(rec, patch, { updatedAt: Date.now() });
  writeTasks(tasks);
  return rec;
}
function setHumanFields(humanId, patch) {
  const ws = readWS();
  const h = ws.humans.find(x => x.id === humanId);
  if (!h) return;
  Object.assign(h, patch);
  writeWS(ws);
}
function snapshotTask(taskId) {
  const t = runningTasks.get(taskId);
  if (t) return { taskId, humanId: t.humanId, status: t.status, videoUrl: t.videoUrl, error: t.error, localPath: t.localPath, progress: t.progress || 0 };
  const rec = readTasks().find(x => x.taskId === taskId);
  if (!rec) return null;
  return { taskId, humanId: rec.humanId, status: rec.status, videoUrl: rec.videoUrl, error: rec.error, localPath: rec.localPath, progress: rec.progress || 0 };
}

async function finalizeSuccess(taskId, humanId, dsTaskId, videoUrl) {
  const localName = `${dsTaskId}.mp4`;
  const localPath = join(DATA_DIR, localName);
  await downloadTo(videoUrl, localPath);
  const url = `/api/media/${localName}`;
  const t = runningTasks.get(taskId);
  if (t) { t.status = 'succeeded'; t.videoUrl = videoUrl; t.localPath = url; t.progress = 100; }
  upsertTaskRecord(taskId, { status: 'succeeded', dsTaskId, videoUrl, localPath: url, progress: 100 });
  const ws = readWS();
  const h = ws.humans.find(x => x.id === humanId);
  if (h) {
    h.status = 'ready';
    h.hasGenerated = true;
    h.lastVideo = url;
    delete h.taskId;
    h.videos = Array.isArray(h.videos) ? h.videos : [];
    h.videos.unshift({
      path: url, dsTaskId, createdAt: Date.now(),
      script: h.script || '', model: (t && t.videoModel) || h.lastModel || 'wan2.2-s2v',
      mode: h.lastMode || '', voice: h.lastVoice || '',
    });
    if (h.videos.length > 20) h.videos.length = 20;
    writeWS(ws);
  }
}
function finalizeFail(taskId, humanId, message) {
  const t = runningTasks.get(taskId);
  if (t) { t.status = 'failed'; t.error = message; }
  upsertTaskRecord(taskId, { status: 'failed', error: message });
  const ws = readWS();
  const h = ws.humans.find(x => x.id === humanId);
  if (h && h.status === 'generating') { h.status = 'ready'; delete h.taskId; writeWS(ws); }
}

async function runGeneration(taskId, { image_url, audio_url, humanId, videoModel, resolution }) {
  const t = runningTasks.get(taskId) || { humanId };
  runningTasks.set(taskId, t);
  try {
    t.humanId = humanId; t.videoModel = videoModel; t.status = 'submitted'; t.progress = 15;
    upsertTaskRecord(taskId, { humanId, status: 'submitted', videoModel, resolution, progress: 15 });
    const { taskId: dsTaskId } = await dashscopeSubmit({ image_url, audio_url, model: videoModel, resolution });
    t.dsTaskId = dsTaskId; t.status = 'polling'; t.progress = 35;
    upsertTaskRecord(taskId, { status: 'polling', dsTaskId, progress: 35 });
    setHumanFields(humanId, { status: 'generating', taskId, lastModel: videoModel });
    // base64 直传让 wan2.2-s2v 渲染较慢，通常 10-15 分钟，预留 30 分钟
    const maxAttempts = 180; // 180*10s = 30 min
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise(r => setTimeout(r, 10000));
      const r = await dashscopePoll(dsTaskId);
      t.lastPollAt = Date.now();
      if (r.status === 'SUCCEEDED') {
        t.status = 'downloading'; t.progress = 90;
        upsertTaskRecord(taskId, { status: 'downloading', progress: 90 });
        await finalizeSuccess(taskId, humanId, dsTaskId, r.videoUrl);
        return;
      } else if (r.status === 'FAILED') {
        finalizeFail(taskId, humanId, r.err || '生成失败');
        return;
      }
      t.progress = Math.min(88, 35 + i);
      if (i % 3 === 0) upsertTaskRecord(taskId, { status: 'polling', progress: t.progress });
    }
    finalizeFail(taskId, humanId, '轮询超时（超过 30 分钟）');
  } catch (e) {
    finalizeFail(taskId, humanId, e.message);
  }
}

// 为历史数字人回填生成历史（老数据只有 lastVideo，没有 videos 数组）
function backfillHistories() {
  try {
    const tasks = readTasks();
    const ws = readWS();
    let changed = false;
    ws.humans.forEach(h => {
      if (Array.isArray(h.videos) && h.videos.length) return;
      const succ = tasks.filter(t => t.humanId === h.id && t.status === 'succeeded' && t.localPath);
      if (!succ.length) return;
      h.videos = succ
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .map(t => ({ path: t.localPath, dsTaskId: t.dsTaskId, createdAt: t.createdAt || Date.now(), script: '', model: t.videoModel || 'wan2.2-s2v' }));
      if (!h.lastVideo) h.lastVideo = h.videos[0].path;
      changed = true;
    });
    if (changed) writeWS(ws);
  } catch (e) { console.error('backfillHistories error', e); }
}

// 服务重启后：续跑上次未完成的云端任务（DashScope 任务仍在跑，继续轮询即可拿回结果）
async function resumePendingOnStartup() {
  let tasks;
  try { tasks = readTasks(); } catch { return; }
  const pending = tasks.filter(t => ['submitted', 'polling', 'downloading'].includes(t.status));
  for (const rec of pending) {
    if (!rec.dsTaskId) {
      upsertTaskRecord(rec.taskId, { status: 'failed', error: '服务重启前任务尚未提交，请重新生成' });
      const ws = readWS();
      const h = ws.humans.find(x => x.id === rec.humanId);
      if (h && h.status === 'generating') { h.status = 'ready'; delete h.taskId; writeWS(ws); }
      continue;
    }
    console.log(`[resume] 续跑生成任务 ${rec.taskId} (ds=${rec.dsTaskId})`);
    runningTasks.set(rec.taskId, { humanId: rec.humanId, status: 'polling', dsTaskId: rec.dsTaskId, videoModel: rec.videoModel, progress: 35 });
    resumePoll(rec.taskId, rec);
  }
}
async function resumePoll(taskId, rec) {
  const t = runningTasks.get(taskId);
  try {
    const maxAttempts = 180;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise(r => setTimeout(r, 10000));
      const r = await dashscopePoll(rec.dsTaskId);
      if (r.status === 'SUCCEEDED') {
        t.status = 'downloading';
        upsertTaskRecord(taskId, { status: 'downloading', progress: 90 });
        await finalizeSuccess(taskId, rec.humanId, rec.dsTaskId, r.videoUrl);
        return;
      } else if (r.status === 'FAILED') {
        finalizeFail(taskId, rec.humanId, r.err || '生成失败');
        return;
      }
      t.progress = Math.min(88, 35 + i);
    }
    finalizeFail(taskId, rec.humanId, '轮询超时（超过 30 分钟）');
  } catch (e) {
    finalizeFail(taskId, rec.humanId, e.message);
  }
}

async function dashscopeGetPolicy(model = 'wan2.2-s2v') {
  const key = getKey();
  if (!key) throw new Error('未配置 DashScope API Key');
  const res = await fetch(`${getBase()}/uploads?action=getPolicy&model=${model}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`policy 响应无法解析: ${text.slice(0, 300)}`); }
  if (!res.ok) throw new Error(data?.message || `获取 policy 失败 HTTP ${res.status}`);
  const p = data.data;
  if (!p?.policy || !p?.signature || !p?.upload_dir || !p?.upload_host) {
    throw new Error(`policy 响应不完整: ${text.slice(0, 300)}`);
  }
  return {
    policy: p.policy,
    signature: p.signature,
    upload_dir: p.upload_dir,
    upload_host: p.upload_host,
    oss_access_key_id: p.oss_access_key_id,
    x_oss_object_acl: p.x_oss_object_acl || 'private',
    x_oss_forbid_overwrite: p.x_oss_forbid_overwrite || 'true',
    max_file_size_mb: p.max_file_size_mb,
    expire_in_seconds: p.expire_in_seconds,
  };
}

/* ============================================================
   校园计划扩展：角色库 / 模板播报 / 问答脚本 / 合规留痕 / 分享
   数据文件与 workspace.json 同级，全部落在 DATA_DIR 下
   ============================================================ */
const EXT_FILES = {
  roles: join(DATA_DIR, 'roles.json'),
  templates: join(DATA_DIR, 'templates.json'),
  faqs: join(DATA_DIR, 'faqs.json'),
  shares: join(DATA_DIR, 'shares.json'),
  audit: join(DATA_DIR, 'audit.json'),
  terms: join(DATA_DIR, 'compliance-terms.json'),
};

const DEFAULT_ROLES = [
  { id: 'role-teacher', name: '专业课教师', title: '课程讲解 / 知识串讲', tone: '严谨清晰', stylePrompt: '以专业课教师身份讲解，先给框架再讲要点，用词准确，不使用夸张承诺。', presetScript: '同学们好，欢迎来到本节课。今天我们围绕课程重点展开：先看整体框架，再逐条拆解关键概念，最后用一道例题串起来。', tags: ['教学', '课程'], builtin: true },
  { id: 'role-counselor', name: '辅导员', title: '日常通知 / 班级事务', tone: '亲切耐心', stylePrompt: '以辅导员身份说话，语气亲切、句子短，重点信息重复一遍。', presetScript: '同学们好，占用大家两分钟。近期有几项事务需要大家配合，我按时间顺序说一遍，请留意班级群里的具体通知。', tags: ['班级', '通知'], builtin: true },
  { id: 'role-admission', name: '招生咨询老师', title: '招生政策 / 专业介绍', tone: '热情稳重', stylePrompt: '以招生咨询老师身份介绍，信息准确，不承诺录取结果。', presetScript: '同学和家长好，欢迎了解我校。接下来我会从专业设置、培养方式、校园生活和报考流程四个方面做介绍，有问题可以随时提问。', tags: ['招生', '咨询'], builtin: true },
  { id: 'role-guide', name: '校园讲解员', title: '校史馆 / 校园参观', tone: '生动有画面感', stylePrompt: '以讲解员身份带看，按空间顺序推进，适当描述细节。', presetScript: '各位来宾好，欢迎来到校史馆。接下来我们将沿着时间线参观三个展区，了解学校从建校到今天的发展历程。', tags: ['校史', '参观'], builtin: true },
  { id: 'role-club', name: '社团负责人', title: '社团招新 / 活动宣传', tone: '轻快有感染力', stylePrompt: '以学生社团负责人身份说话，口语化、有热情，但不夸大。', presetScript: '大家好，我们是校学生社团。本周我们在中心广场招新，不论年级和专业都欢迎来体验一次活动，现场有学长学姐答疑。', tags: ['社团', '招新'], builtin: true },
  { id: 'role-student', name: '在校学生', title: '经验分享 / 校园生活', tone: '自然口语', stylePrompt: '以在校学生第一人称分享，真实、不官方。', presetScript: '大家好，我是在校生。今天想跟大家聊聊我这一年的大学生活：课程怎么安排、时间怎么分配、哪些坑可以提前避开。', tags: ['分享', '生活'], builtin: true },
];

const DEFAULT_TEMPLATES = [
  { id: 'tpl-ceremony', title: '开学典礼致辞', category: '仪式活动', script: '各位老师、各位同学，大家好！今天是{{date}}，我们在这里举行{{term}}开学典礼。我是{{host}}。新学期，学校将围绕{{theme}}持续发力，希望每位同学都能在{{school}}找到自己的节奏与方向。', durationHint: '60–90 秒', tags: ['开学', '典礼'], builtin: true },
  { id: 'tpl-notice', title: '校园通知', category: '日常通知', script: '同学们请注意，{{date}}起，{{place}}将进行{{event}}。请{{audience}}提前做好准备，具体安排以{{channel}}发布为准。如有疑问，请咨询{{contact}}。', durationHint: '30–45 秒', tags: ['通知'], builtin: true },
  { id: 'tpl-club', title: '社团招新', category: '学生活动', script: '大家好，我们是{{club}}。本周{{date}}在{{place}}进行招新，面向{{audience}}。如果你对{{interest}}感兴趣，欢迎来摊位聊聊，我们在{{place}}等你。', durationHint: '30–60 秒', tags: ['社团', '招新'], builtin: true },
  { id: 'tpl-safety', title: '安全提醒', category: '安全教育', script: '同学们好，这里是一条安全提醒。近期{{risk}}情况有所增加，请大家注意{{tip}}。遇到问题第一时间联系{{contact}}，不要轻信陌生链接与转账要求。', durationHint: '30–45 秒', tags: ['安全', '提醒'], builtin: true },
  { id: 'tpl-course', title: '课程介绍', category: '教学', script: '同学们好，我是{{teacher}}。本学期我们开设{{course}}，共{{hours}}学时，包含{{topic}}等模块。考核方式为{{exam}}，欢迎大家在{{channel}}提问交流。', durationHint: '60–90 秒', tags: ['课程'], builtin: true },
];

const DEFAULT_FAQS = [
  { id: 'faq-address', question: '学校的具体地址和交通方式是什么？', answer: '学校位于城市东部大学城，地铁 2 号线到“大学城站”下车，从 B 口步行约 800 米即到南门；自驾可导航到学校南门访客中心。', category: '到校指南', tags: ['地址', '交通'], builtin: true },
  { id: 'faq-report', question: '新生报到需要准备哪些材料？', answer: '请准备录取通知书、身份证原件及复印件、近期免冠照片若干，以及党团组织关系材料。具体清单以随录取通知书寄送的新生手册为准。', category: '报到', tags: ['新生'], builtin: true },
  { id: 'faq-dorm', question: '宿舍是几人间，有没有空调和独立卫浴？', answer: '本科生宿舍以四人间为主，配备空调、书桌和储物柜，每层设有公共盥洗室与热水间；部分楼栋有独立卫浴，具体以当年住宿安排为准。', category: '校园生活', tags: ['宿舍'], builtin: true },
  { id: 'faq-library', question: '图书馆的开放时间和借阅规则是怎样的？', answer: '图书馆周一至周日 8:00–22:00 开放，考试周会延长。本科生一次可借 10 册，借期 30 天，可在自助机上续借一次。', category: '校园生活', tags: ['图书馆'], builtin: true },
  { id: 'faq-scholarship', question: '奖学金什么时候评选，需要满足什么条件？', answer: '奖学金每学年秋季学期评选一次，主要参考上一学年的学业成绩和综合素质测评，具体比例与金额以学生手册和学院通知为准。', category: '奖助', tags: ['奖学金'], builtin: true },
];

const DEFAULT_TERMS = {
  terms: ['包过', '保过', '代考', '替考', '答案出售', '内部指标', '稳赚不赔', '绝对安全', '百分百通过', '无需到场'],
};

const EXT_DEFAULTS = {
  roles: DEFAULT_ROLES,
  templates: DEFAULT_TEMPLATES,
  faqs: DEFAULT_FAQS,
  shares: [],
  audit: [],
  terms: DEFAULT_TERMS,
};

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function pickStr(v, max = 200) { return String(v == null ? '' : v).trim().slice(0, max); }
function normalizeTags(v) {
  if (Array.isArray(v)) return v.map(x => pickStr(x, 16)).filter(Boolean).slice(0, 8);
  return pickStr(v, 120).split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 8);
}
function readExt(key) {
  const fallback = clone(EXT_DEFAULTS[key]);
  const r = readJSONSafe(EXT_FILES[key], `ext-${key}.json`);
  if (!r.ok) return fallback;
  const data = r.data;
  if (data == null) return fallback;
  if (Array.isArray(fallback) && !Array.isArray(data)) return fallback;
  return data;
}
function writeExt(key, data) { atomicWrite(EXT_FILES[key], JSON.stringify(data, null, 2)); }

function placeholdersOf(script) {
  const out = [];
  const re = /\{\{\s*([a-zA-Z0-9_]{1,30})\s*\}\}/g;
  let m;
  while ((m = re.exec(String(script || '')))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
function renderTemplateVars(script, values) {
  const missing = [];
  const used = [];
  const out = String(script || '').replace(/\{\{\s*([a-zA-Z0-9_]{1,30})\s*\}\}/g, (all, key) => {
    const v = pickStr(values && values[key], 200);
    if (!v) { if (!missing.includes(key)) missing.push(key); return all; }
    if (!used.includes(key)) used.push(key);
    return v;
  });
  return { script: out, missing, used };
}
function scanCompliance(text) {
  const data = readExt('terms');
  const terms = (Array.isArray(data) ? data : data.terms || []).map(t => pickStr(t, 30)).filter(Boolean);
  const s = String(text || '');
  const hits = [];
  for (const term of terms) {
    let i = s.indexOf(term);
    while (i >= 0 && hits.length < 50) {
      hits.push({ term, index: i });
      i = s.indexOf(term, i + term.length);
    }
  }
  return { passed: hits.length === 0, hits, checkedAt: Date.now(), terms: terms.length };
}
function appendAudit(entry) {
  const list = readExt('audit');
  const rec = { id: randomUUID(), createdAt: Date.now(), status: 'recorded', actor: 'local-user', ...entry };
  list.unshift(rec);
  if (list.length > 2000) list.length = 2000;
  writeExt('audit', list);
  return rec;
}
function sha256(s) { return createHash('sha256').update(String(s)).digest('hex'); }

/* 扩展名白名单：上传接口的 ext 一律由服务端判定，客户端传来的只做白名单校验。
   旧实现直接 `body.ext || extMap[mime]` 拼进文件名，传 ext="../.." 可写到数据目录外，
   传 ext="html" 可让上传内容以 text/html 内联返回（同源 XSS）。 */
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp']);
const AUDIO_EXT = new Set(['wav', 'mp3', 'webm', 'm4a', 'aac', 'ogg']);
function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  return '';
}
function safeExt(raw, allowed) {
  const e = String(raw || '').toLowerCase().replace(/^\./, '');
  return allowed.has(e) ? (e === 'jpeg' ? 'jpg' : e) : '';
}
function shareUrlPath(token) { return `/s/${token}`; }
function publicShare(s) {
  const { passcodeHash, passcodeSalt, failCount, lockedUntil, idempotencyKey, ...rest } = s;
  return { ...rest, passcodeProtected: !!passcodeHash };
}
function shareActive(s) {
  if (!s) return { ok: false, status: 404, message: '分享链接不存在或已被删除' };
  if (s.status === 'revoked') return { ok: false, status: 410, message: '该分享链接已停止访问' };
  if (s.status === 'rejected') return { ok: false, status: 410, message: '该分享内容未通过合规审核' };
  if (s.status === 'pending') return { ok: false, status: 409, message: '该分享内容正在合规审核，请稍后再试' };
  if (s.expiresAt && Date.now() > s.expiresAt) return { ok: false, status: 410, message: '该分享链接已过期' };
  return { ok: true };
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}
function errPage(title, message) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · NEXA 校园数字人</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1512;color:#eef4f0;font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:24px}main{max-width:440px;text-align:center}h1{font-size:22px;margin:0 0 10px}p{color:#a8b6ae;margin:0}</style>
</head><body><main><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}
function sharePageHtml(s) {
  const tokenLit = JSON.stringify(s.token);
  const needPass = !!s.passcodeHash;
  const expireText = s.expiresAt ? new Date(s.expiresAt).toLocaleString('zh-CN', { hour12: false }) : '长期有效';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(s.title)} · NEXA 校园数字人</title>
<style>
  :root{ --bg:#0f1512; --card:#17211c; --line:rgba(255,255,255,.1); --ink:#eef4f0; --ink2:#a8b6ae; --accent:#7ddba3; }
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:radial-gradient(900px 500px at 15% -10%, #1e3a2b 0%, transparent 60%),radial-gradient(700px 400px at 110% 10%, #17323f 0%, transparent 55%),var(--bg);color:var(--ink);font:15px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;justify-content:center;padding:32px 16px}
  .wrap{width:min(880px,100%)}
  .brand{display:flex;align-items:center;gap:10px;color:var(--ink2);font-size:12px;letter-spacing:.14em;text-transform:uppercase;margin-bottom:20px}
  .brand i{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#7ddba3,#3f8f68);display:block}
  .card{background:rgba(23,33,28,.82);border:1px solid var(--line);border-radius:20px;padding:26px;backdrop-filter:blur(8px)}
  h1{margin:0 0 6px;font-size:clamp(22px,4vw,30px);letter-spacing:-.01em}
  .meta{color:var(--ink2);font-size:13px;display:flex;gap:14px;flex-wrap:wrap;margin-bottom:20px}
  .stage{margin-top:18px;border-radius:16px;overflow:hidden;background:#000;aspect-ratio:16/9;display:grid;place-items:center}
  video{width:100%;height:100%;display:block;background:#000}
  .note{margin:18px 0 0;color:var(--ink2);font-size:14px;white-space:pre-wrap}
  .gate{display:grid;gap:12px;max-width:320px;margin:26px auto 4px;text-align:center}
  .gate input{width:100%;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:#0f1512;color:var(--ink);font-size:16px;letter-spacing:.12em;text-align:center}
  .gate button{padding:12px 16px;border-radius:12px;border:0;background:var(--accent);color:#08130c;font-weight:700;font-size:15px;cursor:pointer}
  .gate button:disabled{opacity:.6;cursor:default}
  .err{color:#ff9b8f;font-size:13px;min-height:18px}
  .hint{color:var(--ink2);font-size:12px;margin-top:22px;border-top:1px solid var(--line);padding-top:14px}
  .hide{display:none!important}
</style>
</head>
<body>
<main class="wrap">
  <div class="brand"><i></i>NEXA · 校园数字人</div>
  <section class="card">
    <h1>${esc(s.title)}</h1>
    <div class="meta"><span>${esc(s.humanName || '数字人')}</span><span>有效期至 ${esc(expireText)}</span></div>
    <div id="gate" class="gate ${needPass ? '' : 'hide'}">
      <p style="margin:0;color:var(--ink2);font-size:13px">该内容已设置访问口令，请输入后观看。</p>
      <input id="passcode" autocomplete="off" placeholder="访问口令" maxlength="24">
      <button id="unlock" type="button">验证并播放</button>
      <div class="err" id="err"></div>
    </div>
    <div id="stage" class="stage hide"></div>
    <p class="note" id="note">${esc(s.note || '')}</p>
    <div class="hint">本页面由 NEXA 校园数字人计划生成，仅用于校内教学与宣传演示。</div>
  </section>
</main>
<script>
(function(){
  var token = ${tokenLit};
  var needPass = ${needPass ? 'true' : 'false'};
  var stage = document.getElementById('stage');
  var gate = document.getElementById('gate');
  var err = document.getElementById('err');
  var btn = document.getElementById('unlock');
  function play(data){
    gate.classList.add('hide');
    stage.classList.remove('hide');
    stage.innerHTML = '';
    var v = document.createElement('video');
    v.controls = true; v.playsInline = true; v.preload = 'metadata';
    v.src = data.videoUrl;
    stage.appendChild(v);
    if (data.note) document.getElementById('note').textContent = data.note;
  }
  function verify(passcode){
    err.textContent = '';
    btn.disabled = true; btn.textContent = '验证中…';
    fetch('/api/shares/' + encodeURIComponent(token) + '/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: passcode || '' })
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){
        if (!r.ok) throw new Error(d.error || ('访问失败 HTTP ' + r.status));
        return d;
      });
    }).then(play).catch(function(e){
      err.textContent = e.message;
    }).then(function(){
      btn.disabled = false; btn.textContent = '验证并播放';
    });
  }
  btn.addEventListener('click', function(){ verify(document.getElementById('passcode').value.trim()); });
  document.getElementById('passcode').addEventListener('keydown', function(e){ if (e.key === 'Enter') btn.click(); });
  if (!needPass) verify('');
})();
</script>
</body>
</html>`;
}
async function handleSharePage(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const token = decodeURIComponent(url.pathname.split('/')[2] || '');
  const share = readExt('shares').find(x => x.token === token);
  if (!share) return sendHtml(res, 404, errPage('链接不存在', '这个分享链接可能已被删除，或者地址不完整。'));
  const state = shareActive(share);
  if (!state.ok) {
    const title = state.status === 409 ? '等待合规审核' : state.status === 404 ? '链接不存在' : '链接不可用';
    return sendHtml(res, state.status, errPage(title, state.message));
  }
  return sendHtml(res, 200, sharePageHtml(share));
}

/* ============================================================
   路由
   ============================================================ */
async function handleApi(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;
  // 每个请求一个关联标识：响应头回传，留痕记录里也带上，便于从界面追到落库结果
  const requestId = pickStr(req.headers['x-request-id'], 80) || randomUUID();
  res.setHeader('X-Request-Id', requestId);

  // CORS：应用与接口同源（同一端口），不再回 `Access-Control-Allow-Origin: *`
  // —— 旧实现允许任意网站读取本机接口（含 workspace 与分享 token）。
  if (method === 'OPTIONS') {
    res.writeHead(204, { 'Allow': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
    return res.end();
  }

  /* ---------- 健康检查 ---------- */
  if (path === '/api/health') {
    return sendJSON(res, 200, {
      ok: true,
      service: 'nexa-web',
      hasKey: !!getKey(),
      dataWarnings: dataIncidents.length,
      dataIncidents: dataIncidents.slice(-5),
      uptimeSec: Math.round(process.uptime()),
    });
  }

  /* ---------- 模型清单：按用户 Key 从账号动态拉取 ---------- */
  if (path === '/api/models' && method === 'GET') {
    const BUILTIN_VIDEO = [
      { id: 'wan2.2-s2v', name: '通义万相2.2-数字人 S2V（照片+音频对口型，推荐）', rec: true },
      { id: 'wan2.2-s2v-detect', name: '通义万相2.2-S2V-Detect' },
      { id: 'wan2.2-animate-move', name: '万相2.2-Animate-Move（参考视频驱动动作表情）' },
      { id: 'wan2.2-animate-mix', name: '万相2.2-Animate-Mix（人物替换）' },
      { id: 'wan2.2-i2v-plus', name: '万相2.2-I2V-Plus（图生视频，无音频）' },
      { id: 'wan2.2-t2v-plus', name: '万相2.2-T2V-Plus（文生视频，无音频）' },
    ];
    const BUILTIN_TTS = [
      { id: 'cosyvoice-v3-flash', name: 'CosyVoice-v3-flash（推荐）' },
      { id: 'cosyvoice-v3-plus', name: 'CosyVoice-v3-plus' },
      { id: 'cosyvoice-v3.5-flash', name: 'CosyVoice-v3.5-flash' },
      { id: 'cosyvoice-v3.5-plus', name: 'CosyVoice-v3.5-plus' },
      { id: 'cosyvoice-v2', name: 'CosyVoice-v2（兼容旧账号）' },
    ];
    const BUILTIN_VOICES = ['longanyang', 'longxiaochun', 'longwan', 'longcheng', 'longhua', 'longxiaoxia', 'longmiao', 'longshu', 'longjing', 'longxiang', 'longhao', 'longfei'];
    const builtinPayload = (err) => ({
      source: getKey() ? 'fallback' : 'none',
      error: err || (getKey() ? undefined : '未配置 API Key'),
      count: 0,
      video: BUILTIN_VIDEO,
      tts: BUILTIN_TTS,
      voices: BUILTIN_VOICES.map(id => ({ id, name: id })),
    });
    const mk = getKey();
    if (!mk) return sendJSON(res, 200, builtinPayload());
    const force = url.searchParams.get('refresh') === '1';
    try {
      if (!force && modelCache.data && (Date.now() - modelCache.at) < 10 * 60 * 1000) {
        return sendJSON(res, 200, modelCache.data);
      }
      const models = await fetchAllModels();
      const capsOf = m => Array.isArray(m.capabilities) ? m.capabilities : String(m.capabilities || '').split(',');
      const seen = new Set();
      const video = [], tts = [];
      for (const m of models) {
        const id = m.model || m.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const caps = capsOf(m);
        if (caps.includes('VG')) video.push({ id, name: `${m.name || id}${/s2v/i.test(id) ? '（照片+音频对口型，推荐）' : ''}`, rec: /s2v/i.test(id) });
        if (caps.includes('TTS')) tts.push({ id, name: m.name || id });
      }
      video.sort((a, b) => (b.rec ? 1 : 0) - (a.rec ? 1 : 0) || a.id.localeCompare(b.id));
      const ttsRank = id => /^cosyvoice/i.test(id) ? 0 : /^qwen.*tts/i.test(id) ? 1 : 2;
      tts.sort((a, b) => ttsRank(a.id) - ttsRank(b.id) || a.id.localeCompare(b.id));
      for (const t of tts) { if (/^cosyvoice/i.test(t.id)) t.name = `${t.name}（已适配）`; }
      const cloned = await listClonedVoices();
      const voices = [
        ...cloned.map(v => ({ id: v.id, name: `我的音色 · ${v.id}` })),
        ...BUILTIN_VOICES.map(id => ({ id, name: id })),
      ];
      const payload = { source: 'api', count: models.length, video, tts, voices, origin: dashscopeOrigin() };
      modelCache = { at: Date.now(), data: payload };
      return sendJSON(res, 200, payload);
    } catch (e) {
      return sendJSON(res, 200, builtinPayload(e.message));
    }
  }

  /* ---------- workspace ---------- */
  if (path === '/api/workspace' && method === 'GET') {
    return sendJSON(res, 200, readWS());
  }
  if (path === '/api/workspace' && method === 'PUT') {
    const body = await readBody(req);
    if (!Array.isArray(body.humans)) return sendErr(res, 400, 'humans 必须是数组');
    const cur = readWS();
    const incomingDeleted = Array.isArray(body.deletedIds) ? body.deletedIds : [];
    const deleted = new Set(incomingDeleted);
    const replaceAll = body.replaceAll === true;
    // 墓碑：已删除的 id 永久记录，旧客户端 / 其它标签页的过期保存无法把它“复活”
    const tomb = new Set(readTomb());
    if (incomingDeleted.length) { for (const id of incomingDeleted) tomb.add(id); writeTomb([...tomb]); }
    const blocked = (id) => deleted.has(id) || tomb.has(id);
    // 合并：保护服务端权威的“生成生命周期”字段，避免前端旧状态把生成结果覆盖丢失
    const mergeOne = (inc, srv) => {
      if (!srv) return inc;
      const out = Object.assign({}, inc);
      const active = srv.status === 'generating' ||
        (srv.taskId && [...runningTasks.values()].some(t => t.humanId === srv.id && ['submitted', 'polling', 'downloading'].includes(t.status)));
      if (active) {
        out.status = 'generating';
        out.taskId = srv.taskId;
        out.lastModel = srv.lastModel;
        if (srv.lastVideo) out.lastVideo = srv.lastVideo;
      } else {
        if (srv.lastVideo) { out.lastVideo = srv.lastVideo; out.hasGenerated = true; }
        if (Array.isArray(srv.videos) && (!Array.isArray(out.videos) || out.videos.length < srv.videos.length)) out.videos = srv.videos;
        if (out.status === 'generating') out.status = 'ready';
        if (!out.status) out.status = srv.status;
      }
      if (!out.photo && srv.photo) out.photo = srv.photo;
      if (!out.voiceId && srv.voiceId) { out.voiceId = srv.voiceId; out.voiceStatus = srv.voiceStatus; out.voiceSample = srv.voiceSample; }
      if (!out.fullPhoto && srv.fullPhoto) out.fullPhoto = srv.fullPhoto;
      if (!out.mode && srv.mode) out.mode = srv.mode;
      if (!out.createdAt && srv.createdAt) out.createdAt = srv.createdAt;
      return out;
    };
    let merged;
    if (replaceAll) {
      merged = body.humans
        .map(inc => mergeOne(inc, cur.humans.find(x => x.id === inc.id)))
        .filter(h => h && !deleted.has(h.id));
      // 显式整体替换若重新包含某个 id，则解除其墓碑
      const keep = new Set(merged.map(h => h.id));
      const t = [...tomb].filter(id => !keep.has(id));
      if (t.length !== tomb.size) writeTomb(t);
    } else {
      // 以服务端为基底做 upsert：前端只提交部分/单个数字人时不会误删其它数字人
      const byId = new Map();
      for (const h of cur.humans) { if (!blocked(h.id)) byId.set(h.id, h); }
      for (const inc of body.humans) {
        if (blocked(inc.id)) continue;
        byId.set(inc.id, mergeOne(inc, cur.humans.find(x => x.id === inc.id)));
      }
      merged = [...byId.values()];
    }
    let deployments;
    if (replaceAll) {
      deployments = Array.isArray(body.deployments) ? body.deployments : [];
    } else {
      const dk = d => `${d.humanId || ''}|${d.kind || ''}|${d.path || ''}`;
      const dmap = new Map();
      for (const d of (cur.deployments || [])) dmap.set(dk(d), d);
      for (const d of (body.deployments || [])) dmap.set(dk(d), d);
      deployments = [...dmap.values()];
    }
    writeWS({ humans: merged, deployments });
    return sendJSON(res, 200, { ok: true, humans: merged.length, ids: merged.map(h => h.id) });
  }

  /* ---------- DashScope Key + 模型配置 ---------- */
  if (path === '/api/config' && method === 'GET') {
    const cfg = readConfig();
    const k = cfg.dashscope.apiKey;
    return sendJSON(res, 200, {
      hasKey: !!k,
      keyMasked: k ? `${k.slice(0, 8)}...${k.slice(-4)}` : null,
      baseUrl: cfg.dashscope.baseUrl,
      videoModel: cfg.dashscope.videoModel,
      ttsModel: cfg.dashscope.ttsModel,
      voice: cfg.dashscope.voice,
      resolution: cfg.dashscope.resolution,
    });
  }
  if (path === '/api/config' && method === 'PUT') {
    const body = await readBody(req);
    const cfg = readConfig();
    const prevBase = String(cfg.dashscope.baseUrl || '').trim();
    if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
      const checked = checkBaseUrl(body.baseUrl);
      if (!checked.ok) return sendErr(res, 400, checked.error, { field: 'baseUrl' });
      cfg.dashscope.baseUrl = checked.url;
      // 基址换域名时清空 Key：避免把明文 Key 交给非预期服务器
      if (prevBase && hostOf(prevBase) !== hostOf(checked.url)) {
        cfg.dashscope.apiKey = '';
        writeConfig(cfg);
        return sendJSON(res, 200, {
          ok: true, hasKey: false, keyCleared: true,
          notice: '接口地址已更换，原 API Key 已清空，请重新填写',
          ...getModels(),
        });
      }
    }
    if (typeof body.apiKey === 'string') cfg.dashscope.apiKey = body.apiKey.trim();
    if (typeof body.videoModel === 'string' && body.videoModel.trim()) cfg.dashscope.videoModel = body.videoModel.trim();
    if (typeof body.ttsModel === 'string' && body.ttsModel.trim()) cfg.dashscope.ttsModel = body.ttsModel.trim();
    if (typeof body.voice === 'string' && body.voice.trim()) cfg.dashscope.voice = body.voice.trim();
    if (typeof body.resolution === 'string' && body.resolution.trim()) cfg.dashscope.resolution = body.resolution.trim();
    writeConfig(cfg);
    return sendJSON(res, 200, { ok: true, hasKey: !!getKey(), ...getModels() });
  }

  /* ---------- TTS：口播稿 → 音频 URL ----------
     方案：先试 CosyVoice 非实时 HTTP 端点；如果失败，前端必须给 audio_url。
     注意：TTS 也要花额度。这里实现非流式合成，返回音频 URL 或本地文件。
  */
  if (path === '/api/tts' && method === 'POST') {
    const body = await readBody(req);
    const text = (body.text || '').trim();
    if (!text) return sendErr(res, 400, '缺少 text');
    if (text.length > 500) return sendErr(res, 400, '文本过长，最多 500 字');
    const key = getKey();
    if (!key) return sendErr(res, 400, '未配置 DashScope API Key');
    const voice = body.voice || 'longanyang'; // 预置音色（cosyvoice-v3-flash 已验证可用）
    const model = body.model || 'cosyvoice-v3-flash';
    try {
      // 非实时 CosyVoice HTTP 端点（同步返回，非流式）
      const res2 = await fetch(`${getBase()}/services/audio/tts/SpeechSynthesizer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          input: { text, voice, format: 'wav', sample_rate: 24000 },
        }),
        signal: AbortSignal.timeout(45000),
      });
      const t = await res2.text();
      let d;
      try { d = JSON.parse(t); } catch { throw new Error(`TTS 响应无法解析: ${t.slice(0, 300)}`); }
      if (!res2.ok) throw new Error(d?.message || d?.error?.message || `TTS 失败 HTTP ${res2.status}`);
      const audioUrl = d.output?.audio?.url;
      if (!audioUrl) throw new Error(`未返回音频 URL: ${t.slice(0, 300)}`);
      return sendJSON(res, 200, { audioUrl });
    } catch (e) {
      return sendErr(res, 500, `TTS 失败：${e.message}`);
    }
  }

  /* ---------- 上传照片（本地保存，供生成时转 base64） ---------- */
  if (path === '/api/photo' && method === 'POST') {
    const body = await readBody(req);
    const dataUrl = body.dataUrl || '';
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!m) return sendErr(res, 400, 'dataUrl 必须是 data:...;base64, 格式');
    const mime = m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 20 * 1024 * 1024) return sendErr(res, 413, '照片超过 20MB');
    const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp' };
    const ext = extMap[mime] || sniffImageExt(buf) || safeExt(body.ext, IMAGE_EXT);
    if (!ext || !IMAGE_EXT.has(ext)) return sendErr(res, 400, '只支持 JPG / PNG / WebP 照片', { field: 'photo' });
    const name = `photo-${Date.now()}-${randomUUID().slice(0, 8)}.${ext === 'jpeg' ? 'jpg' : ext}`;
    atomicWrite(join(UPLOAD_DIR, name), buf);
    return sendJSON(res, 200, { name, size: buf.length, mime });
  }

  /* ---------- 声音复刻：上传声音样本 → 生成专属 voice_id 并绑定到数字人 ----------
     body: { humanId, dataUrl: "data:audio/wav;base64,...", name? }
     返回: { voiceId, status }
  */
  if (path === '/api/voice/clone' && method === 'POST') {
    const body = await readBody(req);
    const { humanId } = body;
    const dataUrl = body.dataUrl || '';
    if (!humanId) return sendErr(res, 400, '缺少 humanId');
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!m) return sendErr(res, 400, 'dataUrl 必须是 data:...;base64, 格式');
    const mime = m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 25 * 1024 * 1024) return sendErr(res, 413, '声音样本超过 25MB');
    if (buf.length < 8 * 1024) return sendErr(res, 400, '声音样本太短（建议 10-30 秒清晰人声）');
    if (!getKey()) return sendErr(res, 400, '未配置 DashScope API Key');
    try {
      const { voiceId, status } = await cloneVoiceAndWait(dataUrl, 'nx' + humanId.replace(/[^a-z0-9]/gi, '').slice(-8));
      const extMap = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg' };
      const ext = extMap[mime] || safeExt(body.ext, AUDIO_EXT) || 'wav';
      const sampleName = `voice-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
      try { atomicWrite(join(UPLOAD_DIR, sampleName), buf); } catch { /* 记录失败不阻塞 */ }
      setHumanFields(humanId, { voiceId, voiceStatus: status, voiceSample: sampleName, voicelabel: '已复刻' });
      return sendJSON(res, 200, { voiceId, status, sampleName });
    } catch (e) {
      return sendErr(res, 500, `声音复刻失败：${e.message}`);
    }
  }

  /* ---------- 提交视频生成任务 ----------
     body 支持两种：
       A) { humanId, image_url, audio_url }  直接给图片与音频
       B) { humanId, photoName, script }     本机照片文件名 + 口播稿（后端自动转 base64 / 做 TTS）
  */
  if (path === '/api/generate' && method === 'POST') {
    const body = await readBody(req);
    let { humanId, photoName, script } = body;
    let { image_url, audio_url } = body;
    if (!humanId) return sendErr(res, 400, '缺少 humanId');
    if (!getKey()) return sendErr(res, 400, '未配置 DashScope API Key，请到设置页填写');

    const ws = readWS();
    const human = ws.humans.find(x => x.id === humanId) || null;
    if (!human) return sendErr(res, 404, '数字人不存在或已被删除，请刷新后重试', { field: 'humanId' });
    const mode = body.mode === 'full' ? 'full'
      : body.mode === 'half' ? 'half'
      : (human && human.mode === 'full' ? 'full' : 'half');

    const mods = getModels();
    const videoModel = (typeof body.videoModel === 'string' && body.videoModel.trim()) || mods.videoModel;
    const ttsModel = (typeof body.ttsModel === 'string' && body.ttsModel.trim()) || mods.ttsModel;
    // 音色优先级：显式 voice > 该数字人已复刻的专属音色 > 全局默认音色
    const voice = (typeof body.voice === 'string' && body.voice.trim()) || (human && human.voiceId) || mods.voice;
    const resolution = (typeof body.resolution === 'string' && body.resolution.trim()) || mods.resolution;

    // 合规留痕：生成前扫描口播稿，命中敏感词只标记待审，不阻断既有生成流程
    const scriptForAudit = (typeof script === 'string' && script.trim()) || (human && human.script) || '';
    const compliance = scanCompliance(scriptForAudit);
    appendAudit({
      requestId, type: 'generate', action: 'submit', targetId: humanId, targetName: (human && human.name) || humanId,
      status: compliance.passed ? 'recorded' : 'pending',
      detail: `提交生成：${(human && human.name) || humanId}（${scriptForAudit.length} 字，${videoModel}）`,
      compliance,
    });

    // 未显式给图时按模式选择源照片：全身模式优先全场照，其次半身照
    if (!image_url && !photoName) {
      if (mode === 'full' && human && human.fullPhoto) photoName = human.fullPhoto;
      else if (human && human.photo) photoName = human.photo;
    }

    if (!image_url && photoName) {
      const safe = String(photoName).replace(/[^a-zA-Z0-9._-]/g, '');
      let p = join(UPLOAD_DIR, safe);
      if (!existsSync(p)) p = join(DATA_DIR, safe);
      if (!existsSync(p)) return sendErr(res, 400, '照片文件不存在，请重新上传');
      const buf = readFileSync(p);
      const ext = safe.split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      image_url = `data:${mime};base64,${buf.toString('base64')}`;
    }
    if (!image_url) return sendErr(res, 400, '缺少照片（photoName 或 image_url）');

    if (!audio_url && script) {
      try { audio_url = await dashscopeTts(String(script).trim(), voice, ttsModel); }
      catch (e) { return sendErr(res, 500, `语音合成失败：${e.message}`); }
    }
    if (!audio_url) return sendErr(res, 400, '缺少音频（audio_url 或 script）');

    const taskId = randomUUID();
    runningTasks.set(taskId, { humanId, status: 'submitted', createdAt: Date.now(), videoModel, mode, progress: 15 });
    upsertTaskRecord(taskId, { humanId, status: 'submitted', videoModel, resolution, voice, ttsModel, mode, progress: 15 });
    setHumanFields(humanId, { status: 'generating', taskId, lastModel: videoModel, lastMode: mode, lastVoice: voice });
    // 异步跑，前端轮询
    runGeneration(taskId, { image_url, audio_url, humanId, videoModel, resolution }).catch(e => {
      console.error('runGeneration error', e);
      finalizeFail(taskId, humanId, e.message);
    });
    return sendJSON(res, 200, { taskId, videoModel, resolution, ttsModel, voice, mode });
  }

  /* ---------- 轮询生成任务 ---------- */
  if (path.startsWith('/api/tasks/') && method === 'GET') {
    const taskId = path.split('/').pop();
    const t = snapshotTask(taskId);
    if (!t) return sendErr(res, 404, '任务不存在');
    return sendJSON(res, 200, t);
  }

  /* ---------- 历史任务 ---------- */
  if (path === '/api/tasks' && method === 'GET') {
    return sendJSON(res, 200, readTasks());
  }

  /* ---------- 媒体文件（下载好的 MP4 / 上传的素材） ---------- */
  if (path.startsWith('/api/media/')) {
    let decoded = '';
    try { decoded = decodeURIComponent(path.slice('/api/media/'.length)); } catch { decoded = ''; }
    const name = decoded.replace(/[^a-zA-Z0-9._-]/g, '');
    if (!name || name === '.' || name === '..') return sendErr(res, 400, '文件名不合法');
    // uploads 优先，其次生成结果
    let filePath = join(UPLOAD_DIR, name);
    if (!isFile(filePath)) filePath = join(DATA_DIR, name);
    if (!isFile(filePath)) return sendErr(res, 404, '文件不存在');
    return sendFile(req, res, filePath, { name });
  }

  /* ---------- 上传素材（图片/音频）→ OSS 直传 → 返回 oss:// 地址 ----------
     body: { dataUrl: "data:image/png;base64,..." , ext?: "png", model?: "wan2.2-s2v" }
     返回: { url: "oss://dashscope-file-mgr/...", key: "...", size: ... }
     协议：dashscopeGetPolicy() → multipart POST 到 OSS → 拼 oss:// 地址
  */
  if (path === '/api/upload' && method === 'POST') {
    const body = await readBody(req);
    const dataUrl = body.dataUrl || '';
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!m) return sendErr(res, 400, 'dataUrl 必须是 data:...;base64, 格式');
    const mime = m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 20 * 1024 * 1024) return sendErr(res, 413, '文件超过 20MB');
    const extMap = { 'image/png':'png','image/jpeg':'jpg','image/jpg':'jpg','image/webp':'webp',
                     'audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/webm':'webm','audio/mp4':'m4a' };
    const ext = extMap[mime] || safeExt(body.ext, new Set([...IMAGE_EXT, ...AUDIO_EXT])) || (mime.startsWith('image/') ? 'png' : 'mp3');
    const model = body.model || 'wan2.2-s2v';
    try {
      // Step 1: 获取 OSS 上传 policy
      const policy = await dashscopeGetPolicy(model);
      // Step 2: multipart 直传到 OSS
      const filename = `upload-${Date.now()}-${randomUUID().slice(0,8)}.${ext}`;
      const ossKey = `${policy.upload_dir}/${filename}`;
      const uploadRes = await fetch(`https://${policy.upload_host.replace(/^https?:\/\//, '')}`, {
        method: 'POST',
        body: (() => {
          const fd = new FormData();
          fd.append('OSSAccessKeyId', policy.oss_access_key_id);
          fd.append('policy', policy.policy);
          fd.append('Signature', policy.signature);
          fd.append('key', ossKey);
          fd.append('x-oss-object-acl', policy.x_oss_object_acl);
          fd.append('x-oss-forbid-overwrite', policy.x_oss_forbid_overwrite);
          fd.append('success_action_status', '200');
          fd.append('file', new Blob([buf], { type: mime }), filename);
          return fd;
        })(),
        signal: AbortSignal.timeout(180000),
      });
      if (uploadRes.status !== 200) {
        const txt = await uploadRes.text().catch(() => '');
        throw new Error(`OSS 直传 HTTP ${uploadRes.status}: ${txt.slice(0, 200)}`);
      }
      // Step 3: 拼 oss:// 地址（bucket = dashscope-file-mgr）
      const ossUrl = `oss://dashscope-file-mgr/${ossKey}`;
      // Step 4: 同时保存一份到本机 UPLOAD_DIR 作为备份
      const name = `upload-${Date.now()}-${randomUUID().slice(0,8)}.${ext}`;
      const filePath = join(UPLOAD_DIR, name);
      atomicWrite(filePath, buf);
      return sendJSON(res, 200, { url: ossUrl, key: ossKey, local: name, size: buf.length });
    } catch (e) {
      return sendErr(res, 500, `上传失败：${e.message}`);
    }
  }

  /* ============================================================
     校园计划扩展：角色库 / 模板播报 / 问答脚本 / 合规留痕 / 分享
     ============================================================ */

  /* ---------- 角色库 ---------- */
  if (path === '/api/roles' && method === 'GET') {
    return sendJSON(res, 200, { roles: readExt('roles') });
  }
  if (path === '/api/roles' && method === 'POST') {
    const body = await readBody(req);
    const name = pickStr(body.name, 40);
    if (!name) return sendErr(res, 400, '请填写角色名称', { field: 'name' });
    const roles = readExt('roles');
    const role = {
      id: `role-${randomUUID().slice(0, 8)}`,
      name,
      title: pickStr(body.title, 60),
      tone: pickStr(body.tone, 40),
      stylePrompt: pickStr(body.stylePrompt, 500),
      presetScript: pickStr(body.presetScript, 2000),
      tags: normalizeTags(body.tags),
      builtin: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    roles.unshift(role);
    writeExt('roles', roles);
    appendAudit({ requestId, type: 'role', action: 'create', targetId: role.id, targetName: role.name, status: 'recorded', detail: `新增角色：${role.name}` });
    return sendJSON(res, 201, { role });
  }
  const roleMatch = /^\/api\/roles\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (roleMatch && method === 'PUT') {
    const roles = readExt('roles');
    const role = roles.find(x => x.id === roleMatch[1]);
    if (!role) return sendErr(res, 404, '角色不存在', { field: 'id' });
    const body = await readBody(req);
    if (body.name !== undefined) {
      const name = pickStr(body.name, 40);
      if (!name) return sendErr(res, 400, '请填写角色名称', { field: 'name' });
      role.name = name;
    }
    if (body.title !== undefined) role.title = pickStr(body.title, 60);
    if (body.tone !== undefined) role.tone = pickStr(body.tone, 40);
    if (body.stylePrompt !== undefined) role.stylePrompt = pickStr(body.stylePrompt, 500);
    if (body.presetScript !== undefined) role.presetScript = pickStr(body.presetScript, 2000);
    if (body.tags !== undefined) role.tags = normalizeTags(body.tags);
    role.updatedAt = Date.now();
    writeExt('roles', roles);
    appendAudit({ requestId, type: 'role', action: 'update', targetId: role.id, targetName: role.name, status: 'recorded', detail: `更新角色：${role.name}` });
    return sendJSON(res, 200, { role });
  }
  if (roleMatch && method === 'DELETE') {
    const roles = readExt('roles');
    const idx = roles.findIndex(x => x.id === roleMatch[1]);
    if (idx < 0) return sendErr(res, 404, '角色不存在', { field: 'id' });
    if (roles[idx].builtin) return sendErr(res, 400, '内置角色不可删除，可以修改', { field: 'id' });
    const [removed] = roles.splice(idx, 1);
    writeExt('roles', roles);
    appendAudit({ requestId, type: 'role', action: 'delete', targetId: removed.id, targetName: removed.name, status: 'recorded', detail: `删除角色：${removed.name}` });
    return sendJSON(res, 200, { removed: removed.id });
  }

  /* ---------- 模板播报 ---------- */
  if (path === '/api/templates' && method === 'GET') {
    const templates = readExt('templates').map(t => ({ ...t, placeholders: placeholdersOf(t.script) }));
    return sendJSON(res, 200, { templates });
  }
  if (path === '/api/templates' && method === 'POST') {
    const body = await readBody(req);
    const title = pickStr(body.title, 60);
    const script = pickStr(body.script, 4000);
    if (!title) return sendErr(res, 400, '请填写模板名称', { field: 'title' });
    if (!script) return sendErr(res, 400, '请填写模板话术', { field: 'script' });
    const templates = readExt('templates');
    const tpl = {
      id: `tpl-${randomUUID().slice(0, 8)}`,
      title,
      category: pickStr(body.category, 30) || '自定义',
      script,
      placeholders: placeholdersOf(script),
      durationHint: pickStr(body.durationHint, 30),
      tags: normalizeTags(body.tags),
      builtin: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    templates.unshift(tpl);
    writeExt('templates', templates);
    appendAudit({ requestId, type: 'template', action: 'create', targetId: tpl.id, targetName: tpl.title, status: 'recorded', detail: `新增模板：${tpl.title}` });
    return sendJSON(res, 201, { template: tpl });
  }
  const tplMatch = /^\/api\/templates\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (tplMatch && method === 'PUT') {
    const templates = readExt('templates');
    const tpl = templates.find(x => x.id === tplMatch[1]);
    if (!tpl) return sendErr(res, 404, '模板不存在', { field: 'id' });
    const body = await readBody(req);
    if (body.title !== undefined) {
      const title = pickStr(body.title, 60);
      if (!title) return sendErr(res, 400, '请填写模板名称', { field: 'title' });
      tpl.title = title;
    }
    if (body.category !== undefined) tpl.category = pickStr(body.category, 30) || '自定义';
    if (body.script !== undefined) {
      const script = pickStr(body.script, 4000);
      if (!script) return sendErr(res, 400, '请填写模板话术', { field: 'script' });
      tpl.script = script;
      tpl.placeholders = placeholdersOf(script);
    }
    if (body.durationHint !== undefined) tpl.durationHint = pickStr(body.durationHint, 30);
    if (body.tags !== undefined) tpl.tags = normalizeTags(body.tags);
    tpl.updatedAt = Date.now();
    writeExt('templates', templates);
    appendAudit({ requestId, type: 'template', action: 'update', targetId: tpl.id, targetName: tpl.title, status: 'recorded', detail: `更新模板：${tpl.title}` });
    return sendJSON(res, 200, { template: tpl });
  }
  if (tplMatch && method === 'DELETE') {
    const templates = readExt('templates');
    const idx = templates.findIndex(x => x.id === tplMatch[1]);
    if (idx < 0) return sendErr(res, 404, '模板不存在', { field: 'id' });
    if (templates[idx].builtin) return sendErr(res, 400, '内置模板不可删除，可以修改', { field: 'id' });
    const [removed] = templates.splice(idx, 1);
    writeExt('templates', templates);
    appendAudit({ requestId, type: 'template', action: 'delete', targetId: removed.id, targetName: removed.title, status: 'recorded', detail: `删除模板：${removed.title}` });
    return sendJSON(res, 200, { removed: removed.id });
  }
  const tplRender = /^\/api\/templates\/([A-Za-z0-9_-]{1,64})\/render$/.exec(path);
  if (tplRender && method === 'POST') {
    const templates = readExt('templates');
    const tpl = templates.find(x => x.id === tplRender[1]);
    if (!tpl) return sendErr(res, 404, '模板不存在', { field: 'id' });
    const body = await readBody(req);
    const values = body.values && typeof body.values === 'object' ? body.values : {};
    const out = renderTemplateVars(tpl.script, values);
    if (out.missing.length) {
      return sendErr(res, 400, `还有变量未填写：${out.missing.join('、')}`, { field: 'values', missing: out.missing });
    }
    const compliance = scanCompliance(out.script);
    appendAudit({ requestId, type: 'script', action: 'template-render', targetId: tpl.id, targetName: tpl.title, status: compliance.passed ? 'recorded' : 'pending', detail: `套用模板生成稿件：${tpl.title}（${out.script.length} 字）`, compliance });
    return sendJSON(res, 200, { script: out.script, used: out.used, compliance, template: { id: tpl.id, title: tpl.title } });
  }

  /* ---------- 问答脚本 ---------- */
  if (path === '/api/faqs' && method === 'GET') {
    return sendJSON(res, 200, { faqs: readExt('faqs') });
  }
  if (path === '/api/faqs' && method === 'POST') {
    const body = await readBody(req);
    const question = pickStr(body.question, 200);
    const answer = pickStr(body.answer, 1000);
    if (!question) return sendErr(res, 400, '请填写问题', { field: 'question' });
    if (!answer) return sendErr(res, 400, '请填写答案', { field: 'answer' });
    const faqs = readExt('faqs');
    const faq = {
      id: `faq-${randomUUID().slice(0, 8)}`,
      question,
      answer,
      category: pickStr(body.category, 30) || '校园咨询',
      tags: normalizeTags(body.tags),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    faqs.unshift(faq);
    writeExt('faqs', faqs);
    appendAudit({ requestId, type: 'faq', action: 'create', targetId: faq.id, targetName: question, status: 'recorded', detail: `新增问答：${question}` });
    return sendJSON(res, 201, { faq });
  }
  const faqMatch = /^\/api\/faqs\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (faqMatch && method === 'PUT') {
    const faqs = readExt('faqs');
    const faq = faqs.find(x => x.id === faqMatch[1]);
    if (!faq) return sendErr(res, 404, '问答不存在', { field: 'id' });
    const body = await readBody(req);
    if (body.question !== undefined) {
      const question = pickStr(body.question, 200);
      if (!question) return sendErr(res, 400, '请填写问题', { field: 'question' });
      faq.question = question;
    }
    if (body.answer !== undefined) {
      const answer = pickStr(body.answer, 1000);
      if (!answer) return sendErr(res, 400, '请填写答案', { field: 'answer' });
      faq.answer = answer;
    }
    if (body.category !== undefined) faq.category = pickStr(body.category, 30) || '校园咨询';
    if (body.tags !== undefined) faq.tags = normalizeTags(body.tags);
    faq.updatedAt = Date.now();
    writeExt('faqs', faqs);
    appendAudit({ requestId, type: 'faq', action: 'update', targetId: faq.id, targetName: faq.question, status: 'recorded', detail: `更新问答：${faq.question}` });
    return sendJSON(res, 200, { faq });
  }
  if (faqMatch && method === 'DELETE') {
    const faqs = readExt('faqs');
    const idx = faqs.findIndex(x => x.id === faqMatch[1]);
    if (idx < 0) return sendErr(res, 404, '问答不存在', { field: 'id' });
    const [removed] = faqs.splice(idx, 1);
    writeExt('faqs', faqs);
    appendAudit({ requestId, type: 'faq', action: 'delete', targetId: removed.id, targetName: removed.question, status: 'recorded', detail: `删除问答：${removed.question}` });
    return sendJSON(res, 200, { removed: removed.id });
  }
  if (path === '/api/scripts/qa' && method === 'POST') {
    const body = await readBody(req);
    const faqs = readExt('faqs');
    let picked = [];
    if (Array.isArray(body.faqIds) && body.faqIds.length) {
      picked = body.faqIds.map(id => faqs.find(f => f.id === id)).filter(Boolean);
      if (!picked.length) return sendErr(res, 400, '选中的问答已不存在，请刷新后重试', { field: 'faqIds' });
    }
    if (!picked.length && Array.isArray(body.faqs)) {
      picked = body.faqs
        .map(f => ({ question: pickStr(f && f.question, 200), answer: pickStr(f && f.answer, 1000) }))
        .filter(f => f.question && f.answer);
    }
    if (!picked.length) return sendErr(res, 400, '请至少勾选一条问答', { field: 'faqIds' });
    const roles = readExt('roles');
    const role = roles.find(r => r.id === body.roleId) || null;
    const intro = pickStr(body.intro, 300)
      || `大家好${role ? `，我是${role.name}` : ''}。下面用 ${picked.length} 个常见问题，带大家快速了解。`;
    const outro = pickStr(body.outro, 300) || '以上就是今天的问答内容。如需进一步了解，欢迎在评论区留言，我们会逐条回复。';
    const nums = '一二三四五六七八九十';
    const segments = [{ kind: 'intro', text: intro }];
    picked.forEach((f, i) => {
      const n = i < 10 ? `第${nums[i]}个问题` : `第 ${i + 1} 个问题`;
      segments.push({ kind: 'question', text: `${n}：${f.question}` });
      segments.push({ kind: 'answer', text: f.answer });
    });
    segments.push({ kind: 'outro', text: outro });
    const script = segments.map(s => s.text).join('\n');
    const charCount = script.replace(/\s/g, '').length;
    const compliance = scanCompliance(script);
    const title = pickStr(body.title, 60) || `问答播报（${picked.length} 问）`;
    appendAudit({ requestId, type: 'script', action: 'qa-generate', targetId: role ? role.id : '', targetName: title, status: compliance.passed ? 'recorded' : 'pending', detail: `问答生成稿件：${title}（${charCount} 字）`, compliance });
    return sendJSON(res, 200, { script, segments, charCount, compliance, role: role ? { id: role.id, name: role.name } : null });
  }

  /* ---------- 合规留痕 ---------- */
  if (path === '/api/compliance/terms' && method === 'GET') {
    return sendJSON(res, 200, readExt('terms'));
  }
  if (path === '/api/compliance/check' && method === 'POST') {
    const body = await readBody(req);
    const text = pickStr(body.text, 4000);
    if (!text) return sendErr(res, 400, '请先输入要检查的文本', { field: 'text' });
    return sendJSON(res, 200, { text: text.slice(0, 200), ...scanCompliance(text) });
  }
  if (path === '/api/audit' && method === 'GET') {
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 200);
    const type = pickStr(url.searchParams.get('type'), 20);
    const status = pickStr(url.searchParams.get('status'), 20);
    const targetId = pickStr(url.searchParams.get('targetId'), 64);
    let list = readExt('audit');
    if (type) list = list.filter(x => x.type === type);
    if (status) list = list.filter(x => x.status === status);
    if (targetId) list = list.filter(x => x.targetId === targetId);
    return sendJSON(res, 200, { audit: list.slice(0, limit), total: list.length });
  }
  const reviewMatch = /^\/api\/audit\/([0-9a-fA-F-]{36})\/review$/.exec(path);
  if (reviewMatch && method === 'POST') {
    const body = await readBody(req);
    const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
    if (!decision) return sendErr(res, 400, '请选择通过或驳回', { field: 'decision' });
    const list = readExt('audit');
    const rec = list.find(x => x.id === reviewMatch[1]);
    if (!rec) return sendErr(res, 404, '留痕记录不存在', { field: 'id' });
    rec.status = decision;
    rec.reviewer = pickStr(body.reviewer, 40) || 'local-user';
    rec.note = pickStr(body.note, 300);
    rec.reviewedAt = Date.now();
    let share = null;
    if (rec.type === 'share') {
      const shares = readExt('shares');
      const s = shares.find(x => x.id === rec.targetId);
      if (s) {
        s.status = decision === 'approved' ? 'active' : 'rejected';
        s.updatedAt = Date.now();
        writeExt('shares', shares);
        share = publicShare(s);
      }
    }
    writeExt('audit', list);
    return sendJSON(res, 200, { record: rec, share });
  }

  /* ---------- 分享 ---------- */
  if (path === '/api/shares' && method === 'POST') {
    const body = await readBody(req);
    const humanId = pickStr(body.humanId, 64);
    const rawPath = pickStr(body.videoPath || body.videoName, 300);
    if (!humanId) return sendErr(res, 400, '请选择数字人', { field: 'humanId' });
    if (!rawPath) return sendErr(res, 400, '请选择要分享的视频', { field: 'videoPath' });
    const videoName = rawPath.split(/[\\/]/).pop().replace(/[^a-zA-Z0-9._-]/g, '');
    if (!videoName || !(existsSync(join(DATA_DIR, videoName)) || existsSync(join(UPLOAD_DIR, videoName)))) {
      return sendErr(res, 400, '视频文件不存在，请先生成视频再分享', { field: 'videoPath' });
    }
    const ws = readWS();
    const human = ws.humans.find(x => x.id === humanId);
    if (!human) return sendErr(res, 404, '数字人不存在，请刷新后重试', { field: 'humanId' });
    const shares = readExt('shares');
    const idempotencyKey = pickStr(body.idempotencyKey, 80);
    if (idempotencyKey) {
      const dup = shares.find(s => s.idempotencyKey === idempotencyKey && s.humanId === humanId && s.videoName === videoName);
      if (dup) return sendJSON(res, 200, { share: publicShare(dup), url: shareUrlPath(dup.token), replay: true });
    }
    const title = pickStr(body.title, 80) || `${human.name} 的播报视频`;
    const note = pickStr(body.note, 300);
    const passcode = pickStr(body.passcode, 24);
    if (passcode && !/^[A-Za-z0-9]{4,24}$/.test(passcode)) {
      return sendErr(res, 400, '访问口令需为 4–24 位字母或数字', { field: 'passcode' });
    }
    let expiresAt = 0;
    if (body.expiresInHours !== undefined && body.expiresInHours !== null && body.expiresInHours !== '') {
      const hours = Number(body.expiresInHours);
      if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
        return sendErr(res, 400, '有效期需在 1–720 小时之间', { field: 'expiresInHours' });
      }
      expiresAt = Date.now() + Math.round(hours) * 3600 * 1000;
    }
    const compliance = scanCompliance(`${title}\n${note}`);
    const salt = randomBytes(8).toString('hex');
    // 修正：passcodeHash 必须绑定 share.id（校验端按 id 计算），否则正确口令永远校验失败
    const shareId = randomUUID();
    const share = {
      id: shareId,
      token: randomBytes(18).toString('base64url'),
      humanId,
      humanName: human.name || '',
      videoName,
      title,
      note,
      status: compliance.passed ? 'active' : 'pending',
      expiresAt,
      passcodeSalt: passcode ? salt : '',
      passcodeHash: passcode ? sha256(`${shareId}:${passcode}:${salt}`) : '',
      idempotencyKey,
      views: 0,
      failCount: 0,
      lockedUntil: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    shares.unshift(share);
    writeExt('shares', shares);
    appendAudit({
      requestId, type: 'share', action: 'create', targetId: share.id, targetName: title,
      status: compliance.passed ? 'recorded' : 'pending',
      detail: `创建分享：${title}（${expiresAt ? '有效期至 ' + new Date(expiresAt).toLocaleString('zh-CN', { hour12: false }) : '长期有效'}${passcode ? '，需口令' : ''}）`,
      compliance,
    });
    return sendJSON(res, 201, { share: publicShare(share), url: shareUrlPath(share.token) });
  }
  if (path === '/api/shares' && method === 'GET') {
    const humanId = pickStr(url.searchParams.get('humanId'), 64);
    let shares = readExt('shares');
    if (humanId) shares = shares.filter(s => s.humanId === humanId);
    return sendJSON(res, 200, { shares: shares.map(publicShare) });
  }
  const shareIdMatch = /^\/api\/shares\/([0-9a-fA-F-]{36})$/.exec(path);
  if (shareIdMatch && method === 'DELETE') {
    const shares = readExt('shares');
    const s = shares.find(x => x.id === shareIdMatch[1]);
    if (!s) return sendErr(res, 404, '分享记录不存在', { field: 'id' });
    s.status = 'revoked';
    s.updatedAt = Date.now();
    writeExt('shares', shares);
    appendAudit({ requestId, type: 'share', action: 'revoke', targetId: s.id, targetName: s.title, status: 'recorded', detail: `停止分享：${s.title}` });
    return sendJSON(res, 200, { share: publicShare(s) });
  }
  const shareVerify = /^\/api\/shares\/([A-Za-z0-9_-]{16,64})\/verify$/.exec(path);
  if (shareVerify && method === 'POST') {
    const body = await readBody(req);
    const shares = readExt('shares');
    const s = shares.find(x => x.token === shareVerify[1]);
    const state = shareActive(s);
    if (!state.ok) return sendErr(res, state.status, state.message);
    if (s.passcodeHash) {
      if (s.lockedUntil && Date.now() < s.lockedUntil) {
        return sendErr(res, 429, '尝试次数过多，请 10 分钟后再试', { field: 'passcode' });
      }
      const passcode = pickStr(body.passcode, 24);
      const hash = sha256(`${s.id}:${passcode}:${s.passcodeSalt}`);
      if (hash !== s.passcodeHash) {
        s.failCount = (s.failCount || 0) + 1;
        if (s.failCount >= 5) { s.failCount = 0; s.lockedUntil = Date.now() + 10 * 60 * 1000; }
        writeExt('shares', shares);
        return sendErr(res, 401, '访问口令不正确', { field: 'passcode' });
      }
      s.failCount = 0;
      s.lockedUntil = 0;
    }
    s.views = (s.views || 0) + 1;
    s.lastViewedAt = Date.now();
    writeExt('shares', shares);
    return sendJSON(res, 200, {
      title: s.title,
      note: s.note || '',
      humanName: s.humanName || '',
      videoUrl: `/api/media/${encodeURIComponent(s.videoName)}`,
      views: s.views,
      expiresAt: s.expiresAt || 0,
      createdAt: s.createdAt,
    });
  }

  /* ---------- 404 ---------- */
  return sendErr(res, 404, `未找到路由 ${method} ${path}`);
}

/* ============================================================
   启动服务
   ============================================================ */
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8787;
// 默认仍监听全部网卡（局域网内手机可访问）；HOST=127.0.0.1 时仅本机可访问，便于本地自测
const HOST = process.env.HOST || '0.0.0.0';
const server = createServer(async (req, res) => {
  try {
    if (req.url?.startsWith('/api')) return await handleApi(req, res);
    if (req.url?.startsWith('/s/')) return await handleSharePage(req, res);
    const url = new URL(req.url, 'http://localhost');
    let filePath = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const resolved = join(PUBLIC, filePath);
    if (!resolved.startsWith(PUBLIC)) return sendErr(res, 403, 'forbidden');
    if (!serveStatic(req, res, resolved)) {
      // SPA fallback
      const index = join(PUBLIC, 'index.html');
      if (isFile(index)) return serveStatic(req, res, index);
      return sendJSON(res, 200, {
        ok: true,
        service: 'NEXA Web',
        message: '前端尚未构建。运行 `npm run build` 生成 dist/ 后刷新。',
        api: ['GET /api/health', 'GET /api/workspace', 'PUT /api/workspace',
              'GET /api/config', 'PUT /api/config', 'POST /api/tts',
              'POST /api/generate', 'GET /api/tasks/:id'],
      });
    }
  } catch (e) {
    const status = Number.isInteger(e?.status) ? e.status : 500;
    if (status >= 500) console.error('server error', e);
    else console.warn('request rejected', req.method, req.url, e.message);
    if (!res.headersSent) sendErr(res, status, e.message || '服务开小差了，请稍后重试');
    else if (!res.writableEnded) res.end();
  }
});
// 单个连接的解析错误（畸形请求、裸 TCP 探测）不应影响进程
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  else socket.destroy();
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`❌ 端口 ${PORT} 已被占用：可能已有一个 NEXA 服务在运行（换 PORT=8788 再启动）`);
    process.exit(1);
  }
  console.error('server error', e);
});
// 兜底：任何漏网的异常都记录并保持服务可用（旧实现遇到 EISDIR 直接退出）
process.on('uncaughtException', (e) => { console.error('[uncaughtException]', e); });
process.on('unhandledRejection', (e) => { console.error('[unhandledRejection]', e); });

server.listen(PORT, HOST, () => {
  console.log(`✅ NEXA Web 后端已启动: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`   数据目录: ${DATA_DIR}`);
  console.log(`   DashScope Key: ${getKey() ? '已配置' : '未配置（到设置页填写）'}`);
  const m = getModels();
  console.log(`   生成参数: ${m.videoModel} · ${m.ttsModel} · ${m.voice} · ${m.resolution}`);
  backfillHistories();
  // 服务重启后自动续跑未完成的生成任务（用户在生成途中重启/崩溃也不会丢）
  resumePendingOnStartup().catch(e => console.error('resumePendingOnStartup error', e));
});

export { server };
