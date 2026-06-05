const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');

const os = require('os');

const CONFIG_FILE = path.join(os.homedir(), '.traffic-light-service-config.json');
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const DEFAULT_PROXY_HOST = '127.0.0.1';

function detectCodexAppPath() {
  const candidates = [
    '/Applications/Codex.app',
    path.join(os.homedir(), 'Applications', 'Codex.app')
  ];
  return candidates.find(candidate => fs.existsSync(path.join(candidate, 'Contents', 'MacOS', 'Codex'))) || candidates[0];
}

function canConnectHostPortSync(host, port) {
  if (!host || !port) return false;
  try {
    execFileSync('nc', ['-z', '-G', '1', host, String(port)], { stdio: 'ignore', timeout: 1500 });
    return true;
  } catch (e) {
    return false;
  }
}

function detectProxyDefaults() {
  const host = DEFAULT_PROXY_HOST;
  const httpPorts = ['7890', '7897', '1087', '1080'];
  const port = httpPorts.find(candidate => canConnectHostPortSync(host, candidate)) || '';
  if (!port) {
    return {
      httpProxy: '',
      allProxy: '',
      noProxy: DEFAULT_NO_PROXY,
      proxyHost: host,
      proxyPort: ''
    };
  }

  const socksPort = canConnectHostPortSync(host, String(Number(port) + 1)) ? String(Number(port) + 1) : port;
  return {
    httpProxy: `http://${host}:${port}`,
    allProxy: `socks5h://${host}:${socksPort}`,
    noProxy: DEFAULT_NO_PROXY,
    proxyHost: host,
    proxyPort: port
  };
}

function createDefaultConfig() {
  return {
    syncLaunch: true,
    scale: 1.0,
    quotaDisplay: 'app',
    codexLogPath: '',
    codexRolloutDir: path.join(os.homedir(), '.codex', 'sessions'),
    codexDesktopLogDir: path.join(os.homedir(), '.codex', 'logs'),
    launcherPath: '',
    codexAppPath: detectCodexAppPath(),
    launcherLogFile: path.join(os.homedir(), 'Library', 'Logs', 'codex-light-launcher.log'),
    ...detectProxyDefaults(),
    voiceEnabled: false,
    voiceName: '',
    startVoiceText: '正在启动 Codex',
    stopVoiceText: '正在关闭 Codex'
  };
}

// Configuration
let config = createDefaultConfig();

function expandHome(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function loadConfig() {
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      config = { ...createDefaultConfig(), ...data };
      sanitizeConfig();
    } catch (e) {
      console.error('Failed to load config:', e.message);
    }
  }
  applyAutomaticConfigDefaults();
}

function sanitizeConfig() {
  delete config.appDisplayName;
  delete config.appLogoPath;
}

function applyAutomaticConfigDefaults() {
  if (!config.codexAppPath || !fs.existsSync(path.join(expandHome(config.codexAppPath), 'Contents', 'MacOS', 'Codex'))) {
    config.codexAppPath = detectCodexAppPath();
  }

  if (!config.codexRolloutDir) {
    config.codexRolloutDir = path.join(os.homedir(), '.codex', 'sessions');
  }

  if (!config.codexDesktopLogDir) {
    config.codexDesktopLogDir = path.join(os.homedir(), '.codex', 'logs');
  }

  if (!config.launcherLogFile) {
    config.launcherLogFile = path.join(os.homedir(), 'Library', 'Logs', 'codex-light-launcher.log');
  }

  if (config.launcherPath && !fs.existsSync(expandHome(config.launcherPath))) {
    config.launcherPath = '';
  }

  if (!config.noProxy) {
    config.noProxy = DEFAULT_NO_PROXY;
  }

  if (!config.proxyHost) {
    config.proxyHost = DEFAULT_PROXY_HOST;
  }
}

function saveConfig() {
  try {
    sanitizeConfig();
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to save config:', e.message);
  }
}

loadConfig();

// System State
const state = {
  codexSessions: {}, // Map of filePath -> { state, detail, lastActive }
  codexActiveFilePath: null,
  quota: null
};

// Aggregated Codex State Helper
function normalizeCodexSessions(now = Date.now()) {
  Object.values(state.codexSessions).forEach((session) => {
    if (session.state !== 'finished' && (now - session.lastActive) > CODEX_IDLE_TIMEOUT_MS) {
      session.state = 'finished';
      session.detail = '自动超时恢复';
      session.permissionHoldUntil = 0;
    }
  });
}

function getAggregateCodexState() {
  normalizeCodexSessions();
  const sessions = Object.entries(state.codexSessions).map(([filePath, session]) => ({
    filePath,
    ...session
  }));
  const counts = { permission: 0, error: 0, executing: 0, thinking: 0, finished: 0, offline: 0 };
  
  sessions.forEach(s => {
    if (counts[s.state] !== undefined) counts[s.state]++;
  });

  const activeSessions = sessions
    .filter(s => s.state !== 'finished' && s.state !== 'offline')
    .sort((a, b) => b.lastActive - a.lastActive);
  const permissionSessions = sessions
    .filter(s => s.state === 'permission')
    .sort((a, b) => b.lastActive - a.lastActive);
  const errorSessions = sessions
    .filter(s => s.state === 'error')
    .sort((a, b) => b.lastActive - a.lastActive);
  const thinkingSessions = sessions
    .filter(s => s.state === 'thinking')
    .sort((a, b) => b.lastActive - a.lastActive);
  const executingSessions = sessions
    .filter(s => s.state === 'executing')
    .sort((a, b) => b.lastActive - a.lastActive);
  const latestActive = activeSessions[0] || null;
  const latestSession = sessions.slice().sort((a, b) => b.lastActive - a.lastActive)[0] || null;

  let aggregateState = 'finished';
  let detail = '所有会话空闲';

  if (counts.permission > 0) {
    aggregateState = 'permission';
    detail = permissionSessions[0].detail || `${counts.permission} 个会话等待权限确认`;
  } else if (counts.error > 0) {
    aggregateState = 'error';
    detail = errorSessions[0].detail || `${counts.error} 个会话错误/阻塞`;
  } else if (executingSessions.length > 0) {
    aggregateState = 'executing';
    detail = executingSessions[0].detail || `${executingSessions.length} 个会话正在输出/执行`;
  } else if (thinkingSessions.length > 0) {
    aggregateState = 'thinking';
    detail = thinkingSessions[0].detail || `${thinkingSessions.length} 个会话正在思考`;
  } else {
    aggregateState = 'finished';
    detail = '执行完毕 / 空闲中';
  }

  state.codexActiveFilePath = permissionSessions[0]?.filePath || errorSessions[0]?.filePath || executingSessions[0]?.filePath || thinkingSessions[0]?.filePath || latestActive?.filePath || latestSession?.filePath || null;

  return {
    state: aggregateState,
    detail,
    counts,
    activeSession: state.codexActiveFilePath ? path.basename(state.codexActiveFilePath) : ''
  };
}

const knownFileSizes = {}; // Persistent tracking of file positions to handle session switching
const CODEX_INFER_BYTES = 512 * 1024;
const CODEX_IDLE_TIMEOUT_MS = 60000;
const CODEX_WATCH_COUNT = 100;
const CODEX_DISCOVERY_INTERVAL_MS = 300;
const CODEX_RATE_LIMIT_POLL_MS = 30000;
const CODEX_PERMISSION_DELAY_MS = 1800;

let lastCodexAggregateSignature = '';
let quotaRefreshInFlight = false;
let pendingPermissionTimers = new Map();

function broadcastCodexAggregate(force = false) {
  const aggregate = getAggregateCodexState();
  const signature = JSON.stringify({
    state: aggregate.state,
    detail: aggregate.detail,
    counts: aggregate.counts,
    activeSession: aggregate.activeSession,
    quota: state.quota
  });

  if (!force && signature === lastCodexAggregateSignature) return;
  lastCodexAggregateSignature = signature;
  broadcast('event', { agent: 'codex', ...aggregate, quota: state.quota });
}

function normalizePercent(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function formatResetTime(seconds) {
  if (!seconds || typeof seconds !== 'number') return '';
  try {
    return new Date(seconds * 1000).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return '';
  }
}

function updateQuotaFromEntry(entry, filePath = '', shouldBroadcast = true) {
  const payload = entry.payload || entry;
  if (payload.type !== 'token_count' || !payload.rate_limits) return false;
  if (state.quota?.sourceKind === 'account') return false;

  const entryTime = entry.timestamp ? Date.parse(entry.timestamp) : Date.now();
  if (state.quota?.timestampMs && entryTime && entryTime < state.quota.timestampMs) {
    return false;
  }

  const primaryUsed = normalizePercent(payload.rate_limits.primary?.used_percent);
  const secondaryUsed = normalizePercent(payload.rate_limits.secondary?.used_percent);
  const primaryRemaining = primaryUsed === null ? null : normalizePercent(100 - primaryUsed);
  const secondaryRemaining = secondaryUsed === null ? null : normalizePercent(100 - secondaryUsed);

  state.quota = {
    primaryUsed,
    secondaryUsed,
    primaryRemaining,
    secondaryRemaining,
    primaryWindowMinutes: payload.rate_limits.primary?.window_minutes || null,
    secondaryWindowMinutes: payload.rate_limits.secondary?.window_minutes || null,
    primaryResetsAt: payload.rate_limits.primary?.resets_at || null,
    secondaryResetsAt: payload.rate_limits.secondary?.resets_at || null,
    primaryResetText: formatResetTime(payload.rate_limits.primary?.resets_at),
    secondaryResetText: formatResetTime(payload.rate_limits.secondary?.resets_at),
    totalTokens: payload.info?.total_token_usage?.total_tokens || null,
    lastTokens: payload.info?.last_token_usage?.total_tokens || null,
    source: filePath ? path.basename(filePath) : '',
    sourceKind: 'log',
    updatedAt: entry.timestamp || new Date().toISOString(),
    timestampMs: entryTime || Date.now()
  };

  if (shouldBroadcast) {
    broadcast('quota', state.quota);
    broadcastCodexAggregate(true);
  }
  return true;
}

function getCodexCliPath() {
  const settings = getLauncherSettings();
  return path.join(settings.appPath, 'Contents', 'Resources', 'codex');
}

function getCodexProxyEnv() {
  const settings = getLauncherSettings();
  const env = {
    ...process.env,
    NO_PROXY: settings.noProxy,
    no_proxy: settings.noProxy
  };

  if (isProxyConfigured(settings) && canConnectHostPortSync(settings.proxyHost, settings.proxyPort)) {
    env.HTTP_PROXY = settings.httpProxy;
    env.HTTPS_PROXY = settings.httpProxy;
    env.http_proxy = settings.httpProxy;
    env.https_proxy = settings.httpProxy;
    if (settings.allProxy) {
      env.ALL_PROXY = settings.allProxy;
      env.all_proxy = settings.allProxy;
    }
  }

  return env;
}

function requestCodexRateLimits() {
  const codexCliPath = getCodexCliPath();
  if (!fs.existsSync(codexCliPath)) {
    return Promise.reject(new Error(`Codex CLI not found: ${codexCliPath}`));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBuffer = '';
    let stderrBuffer = '';
    let initialized = false;
    const child = spawn(codexCliPath, ['app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: getCodexProxyEnv()
    });

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        child.kill();
      } catch (e) {
        // Process may have already exited.
      }
      if (error) reject(error);
      else resolve(result);
    };

    const send = (id, method, params = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    };

    const handleLine = (line) => {
      if (!line.trim()) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch (e) {
        return;
      }

      if (message.id === 1) {
        if (message.error) {
          finish(new Error(message.error.message || 'Codex app-server initialize failed'));
          return;
        }
        initialized = true;
        send(2, 'account/rateLimits/read', {});
        return;
      }

      if (message.id === 2) {
        if (message.error) {
          finish(new Error(message.error.message || 'Codex rate limit read failed'));
          return;
        }
        finish(null, message.result);
      }
    };

    const timeout = setTimeout(() => {
      const suffix = stderrBuffer.trim() ? `: ${stderrBuffer.trim().slice(-300)}` : '';
      finish(new Error(`Codex rate limit read timed out${suffix}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      lines.forEach(handleLine);
    });

    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk.toString('utf8');
    });

    child.on('error', (error) => finish(error));
    child.on('exit', (code) => {
      if (settled) return;
      const details = stderrBuffer.trim() || `Codex app-server exited with code ${code}`;
      finish(new Error(initialized ? details : `Codex app-server failed before initialize: ${details}`));
    });

    send(1, 'initialize', {
      clientInfo: { name: 'codex-light', version: '0.1.3' },
      capabilities: { experimentalApi: true }
    });
  });
}

function updateQuotaFromAccountRateLimits(result, shouldBroadcast = true) {
  const snapshot = result?.rateLimitsByLimitId?.codex || result?.rateLimits || result;
  if (!snapshot || typeof snapshot !== 'object') return false;

  const primaryUsed = normalizePercent(snapshot.primary?.usedPercent);
  const secondaryUsed = normalizePercent(snapshot.secondary?.usedPercent);
  const primaryRemaining = primaryUsed === null ? null : normalizePercent(100 - primaryUsed);
  const secondaryRemaining = secondaryUsed === null ? null : normalizePercent(100 - secondaryUsed);
  const updatedAt = new Date().toISOString();

  state.quota = {
    primaryUsed,
    secondaryUsed,
    primaryRemaining,
    secondaryRemaining,
    primaryWindowMinutes: snapshot.primary?.windowDurationMins || null,
    secondaryWindowMinutes: snapshot.secondary?.windowDurationMins || null,
    primaryResetsAt: snapshot.primary?.resetsAt || null,
    secondaryResetsAt: snapshot.secondary?.resetsAt || null,
    primaryResetText: formatResetTime(snapshot.primary?.resetsAt),
    secondaryResetText: formatResetTime(snapshot.secondary?.resetsAt),
    totalTokens: null,
    lastTokens: null,
    source: 'Codex 账户',
    sourceKind: 'account',
    limitId: snapshot.limitId || null,
    planType: snapshot.planType || null,
    updatedAt,
    timestampMs: Date.now()
  };

  if (shouldBroadcast) {
    broadcast('quota', state.quota);
    broadcastCodexAggregate(true);
  }
  return true;
}

async function refreshCodexAccountQuota() {
  if (quotaRefreshInFlight) return;
  quotaRefreshInFlight = true;
  try {
    const result = await requestCodexRateLimits();
    updateQuotaFromAccountRateLimits(result, true);
  } catch (e) {
    console.error('[Quota] Failed to read Codex account rate limits:', e.message);
  } finally {
    quotaRefreshInFlight = false;
  }
}

// Express Setup
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// WebSocket broadcast helper
function broadcast(type, data) {
  const payload = JSON.stringify({ type, data });
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

// Update Agent State
function updateAgentState(agent, newState, detail = '', filePath = 'default') {
  if (agent === 'codex') {
    const now = Date.now();
    if (!state.codexSessions[filePath]) {
      state.codexSessions[filePath] = { state: 'finished', detail: '已连接', lastActive: now, permissionHoldUntil: 0 };
    }

    const session = state.codexSessions[filePath];
    if (newState === 'permission') {
      session.permissionHoldUntil = 0;
    } else if (newState === 'finished' || newState === 'error') {
      session.permissionHoldUntil = 0;
    }

    if (session.state !== newState || session.detail !== detail) {
      console.log(`[Session Change] ${path.basename(filePath)}: ${session.state} -> ${newState} (${detail})`);
      
      session.state = newState;
      session.detail = detail;
      session.lastActive = now;
      
      broadcastCodexAggregate();
    } else {
      session.lastActive = now;
      broadcastCodexAggregate();
    }
  }
}

// Log Tailer Engine
class LogTailer {
  constructor(filePath, onLine, options = {}) {
    this.filePath = filePath;
    this.onLine = onLine;
    this.watcher = null;
    this.pollInterval = null;
    this.position = options.startPos || 0;
    this.startAtEnd = options.startAtEnd || false;
    this.lineBuffer = '';
    console.log(`[LogTailer] Initializing for ${path.basename(filePath)} at pos ${this.position}`);
    this.start();
  }

  start() {
    if (!fs.existsSync(this.filePath)) {
      console.log(`[LogTailer] File does not exist: ${this.filePath}. Waiting...`);
      setTimeout(() => this.start(), 1000);
      return;
    }

    try {
      const stats = fs.statSync(this.filePath);
      if (this.startAtEnd) {
        this.position = stats.size;
        this.startAtEnd = false; 
      }
      knownFileSizes[this.filePath] = this.position;
      console.log(`[LogTailer] Started tailing ${path.basename(this.filePath)} (Size: ${stats.size}, WatchPos: ${this.position})`);

      this.readNewContent();

      if (this.watcher) this.watcher.close();
      this.watcher = fs.watch(this.filePath, (eventType) => {
        if (eventType === 'change') {
          this.readNewContent();
        } else if (eventType === 'rename') {
          console.log(`[LogTailer] File renamed/rotated: ${this.filePath}. Restarting...`);
          setTimeout(() => this.start(), 500);
        }
      });

      if (this.pollInterval) clearInterval(this.pollInterval);
      this.pollInterval = setInterval(() => {
        this.readNewContent();
      }, 300); 

    } catch (err) {
      console.error(`[LogTailer] Failed to tail ${this.filePath}:`, err.message);
      setTimeout(() => this.start(), 1000);
    }
  }

  readNewContent() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const stats = fs.statSync(this.filePath);
      
      if (stats.size < this.position) {
        console.log(`[LogTailer] File truncated/reset: ${path.basename(this.filePath)} (${this.position} -> 0)`);
        this.position = 0;
        this.lineBuffer = '';
      }

      const bytesToRead = stats.size - this.position;
      if (bytesToRead <= 0) return;

      console.log(`[LogTailer] ${path.basename(this.filePath)} grew: +${bytesToRead} bytes`);

      const buffer = Buffer.alloc(bytesToRead);
      const fd = fs.openSync(this.filePath, 'r');
      fs.readSync(fd, buffer, 0, bytesToRead, this.position);
      fs.closeSync(fd);

      this.position = stats.size;
      knownFileSizes[this.filePath] = this.position;
      
      const newText = this.lineBuffer + buffer.toString('utf8');
      const lines = newText.split(/\r?\n/);
      
      this.lineBuffer = lines.pop() || '';
      
      lines.forEach((line) => {
        if (line.trim()) {
          try {
            this.onLine(line);
          } catch (e) {
            console.error(`[LogTailer] Callback error:`, e.message);
          }
        }
      });
    } catch (err) {
      console.error(`[LogTailer] Error reading ${this.filePath}:`, err.message);
    }
  }

  stop() {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }
}

function classifyCodexLogLine(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch (e) {
    return null;
  }

  const payload = entry.payload || entry;
  const rawString = line.toLowerCase();

  const isPermissionRequest =
    payload.type === 'exec_approval_request' ||
    payload.type === 'apply_patch_approval_request' ||
    payload.type === 'request_user_input' ||
    payload.type === 'tool_request_user_input' ||
    payload.type === 'elicitation_request' ||
    payload.type === 'dynamic_tool_call_request' ||
    payload.type === 'ask_user' ||
    payload.name === 'ask_user' ||
    payload.type === 'user_intervention' ||
    payload.status === 'requires_action' ||
    rawString.includes('"type":"exec_approval_request"') ||
    rawString.includes('"type":"apply_patch_approval_request"') ||
    rawString.includes('"type":"request_user_input"') ||
    rawString.includes('"type":"tool_request_user_input"') ||
    rawString.includes('"status":"requires_action"') ||
    rawString.includes('authorization_required');

  const isError =
    payload.type === 'error' ||
    payload.status === 'failed' ||
    payload.status === 'error' ||
    rawString.includes('"type":"error"') ||
    rawString.includes('"status":"failed"');

  if (isPermissionRequest) {
    return { state: 'permission', detail: '等待权限确认...' };
  }

  if (isError) {
    return { state: 'error', detail: `错误: ${payload.message || '执行失败'}` };
  }

  if (entry.type === 'compacted') {
    return { state: 'thinking', detail: '正在压缩上下文...' };
  }

  if (entry.type === 'session_meta' || entry.type === 'turn_context') {
    return null;
  }

  if (entry.type !== 'response_item' && entry.type !== 'event_msg' && entry.type !== 'tool_call') {
    return null;
  }

  if (payload.type === 'token_count') {
    return null;
  }

  if (payload.type === 'task_complete') {
    return { state: 'finished', detail: '任务执行完毕' };
  }

  if (payload.phase === 'final_answer') {
    return { state: 'finished', detail: '任务执行完毕' };
  }

  if (payload.type === 'reasoning' || payload.type === 'task_started') {
    return { state: 'thinking', detail: '正在深度思考中...' };
  }

  if (payload.type === 'agent_message' || payload.type === 'message') {
    return null;
  }

  if (
    payload.type === 'custom_tool_call' ||
    payload.type === 'function_call' ||
    payload.type === 'web_search_call' ||
    payload.type === 'tool_call'
  ) {
    const toolName = payload.name || payload.tool || '工具';
    return { state: 'executing', detail: `正在执行: ${toolName}` };
  }

  if (
    payload.type === 'custom_tool_call_output' ||
    payload.type === 'function_call_output' ||
    payload.type === 'web_search_end' ||
    payload.type === 'patch_apply_start' ||
    payload.type === 'patch_apply_end'
  ) {
    return { state: 'executing', detail: '处理执行结果...' };
  }

  if (payload.type === 'thread_goal_updated') {
    return { state: 'thinking', detail: '正在规划任务...' };
  }

  return null;
}

function getPayloadArgs(payload) {
  if (!payload || payload.arguments === undefined) return null;
  if (typeof payload.arguments === 'object') return payload.arguments;
  if (typeof payload.arguments !== 'string') return null;
  try {
    return JSON.parse(payload.arguments);
  } catch (e) {
    return null;
  }
}

function getToolCallKey(entry, filePath) {
  const payload = entry.payload || entry;
  const callId = payload.call_id || payload.callId || payload.id;
  if (callId) return `${filePath}:${callId}`;
  return `${filePath}:${entry.timestamp || Date.now()}:${payload.name || payload.tool || payload.type || 'tool'}`;
}

function isEscalatedToolCall(entry) {
  const payload = entry.payload || entry;
  if (
    payload.type !== 'custom_tool_call' &&
    payload.type !== 'function_call' &&
    payload.type !== 'tool_call'
  ) {
    return false;
  }

  const args = getPayloadArgs(payload);
  return args?.sandbox_permissions === 'require_escalated' || args?.sandboxPermissions === 'require_escalated';
}

function isToolCallOutput(entry) {
  const payload = entry.payload || entry;
  return (
    payload.type === 'custom_tool_call_output' ||
    payload.type === 'function_call_output' ||
    payload.type === 'tool_call_output'
  );
}

function clearPendingPermission(entry, filePath) {
  const key = getToolCallKey(entry, filePath);
  const pending = pendingPermissionTimers.get(key);
  if (!pending) return;

  const session = state.codexSessions[filePath];
  if (session?.state === 'permission') {
    session.permissionHoldUntil = 0;
  }

  clearTimeout(pending.timer);
  pendingPermissionTimers.delete(key);
}

function schedulePendingPermission(entry, filePath) {
  if (!isEscalatedToolCall(entry)) return;
  const key = getToolCallKey(entry, filePath);
  if (pendingPermissionTimers.has(key)) return;

  const payload = entry.payload || entry;
  const toolName = payload.name || payload.tool || '工具';
  const timer = setTimeout(() => {
    pendingPermissionTimers.delete(key);
    updateAgentState('codex', 'permission', `等待权限确认: ${toolName}`, filePath);
  }, CODEX_PERMISSION_DELAY_MS);

  pendingPermissionTimers.set(key, { timer, toolName });
}

function inferCodexSessionFromTail(filePath, stats) {
  try {
    if (!stats || stats.size <= 0) return null;

    const bytesToRead = Math.min(stats.size, CODEX_INFER_BYTES);
    const buffer = Buffer.alloc(bytesToRead);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buffer, 0, bytesToRead, stats.size - bytesToRead);
    fs.closeSync(fd);

    const lines = buffer.toString('utf8').split(/\r?\n/).filter(Boolean);
    let inferred = null;

    lines.forEach((line) => {
      try {
        const entry = JSON.parse(line);
        updateQuotaFromEntry(entry, filePath, false);
      } catch (e) {}
      const parsed = classifyCodexLogLine(line);
      if (parsed) inferred = parsed;
    });

    return inferred;
  } catch (e) {
    console.error(`[Infer] Failed to infer Codex state from ${path.basename(filePath)}:`, e.message);
    return null;
  }
}

// Helpers to find the latest log files
function getRecentCodexRollouts(count = 5) {
  try {
    const baseDir = config.codexRolloutDir;
    if (!fs.existsSync(baseDir)) return [];
    
    let allFiles = [];
    const years = fs.readdirSync(baseDir).filter(y => /^\d{4}$/.test(y));
    years.sort((a, b) => b - a).slice(0, 2).forEach(year => {
      const yearDir = path.join(baseDir, year);
      const months = fs.readdirSync(yearDir).filter(m => /^\d{2}$/.test(m));
      months.sort((a, b) => b - a).slice(0, 2).forEach(month => {
        const monthDir = path.join(yearDir, month);
        const days = fs.readdirSync(monthDir).filter(d => /^\d{2}$/.test(d));
        days.sort((a, b) => b - a).slice(0, 15).forEach(day => {
          const dayDir = path.join(monthDir, day);
          try {
            const files = fs.readdirSync(dayDir)
              .filter(f => f.startsWith('rollout-') && f.endsWith('.jsonl'))
              .map(f => {
                const fullPath = path.join(dayDir, f);
                const stats = fs.statSync(fullPath);
                return { name: f, path: fullPath, mtime: stats.mtimeMs, size: stats.size };
              });
            allFiles = allFiles.concat(files);
          } catch (e) {}
        });
      });
    });

    if (allFiles.length === 0) return [];
    allFiles.sort((a, b) => b.mtime - a.mtime);
    return allFiles.slice(0, count).map(f => f.path);
  } catch (e) {
    console.error('[Finder] Error finding Codex rollouts:', e.message);
  }
  return [];
}

function getLatestCodexDesktopLog() {
  try {
    const baseDir = config.codexDesktopLogDir;
    if (!fs.existsSync(baseDir)) return null;
    
    let allFiles = [];
    const years = fs.readdirSync(baseDir).filter(y => /^\d{4}$/.test(y));
    years.sort((a, b) => b - a).slice(0, 2).forEach(year => {
      const yearDir = path.join(baseDir, year);
      const months = fs.readdirSync(yearDir).filter(m => /^\d{2}$/.test(m));
      months.sort((a, b) => b - a).slice(0, 2).forEach(month => {
        const monthDir = path.join(yearDir, month);
        const days = fs.readdirSync(monthDir).filter(d => /^\d{2}$/.test(d));
        days.sort((a, b) => b - a).slice(0, 10).forEach(day => {
          const dayDir = path.join(monthDir, day);
          try {
            const files = fs.readdirSync(dayDir)
              .filter(f => f.startsWith('codex-desktop-') && f.endsWith('.log'))
              .map(f => ({ path: path.join(dayDir, f), mtime: fs.statSync(path.join(dayDir, f)).mtimeMs }));
            allFiles = allFiles.concat(files);
          } catch (e) {}
        });
      });
    });

    if (allFiles.length === 0) return null;
    allFiles.sort((a, b) => b.mtime - a.mtime);
    return allFiles[0].path;
  } catch (e) {
    console.error('[Finder] Error finding Codex desktop log:', e.message);
  }
  return null;
}

// Log watch instances
let codexRolloutWatchers = [];
let codexDesktopWatcher = null;

function createCodexRolloutWatcher(rolloutPath, isInitialLoad = false) {
  let startPos = 0;
  const stats = fs.existsSync(rolloutPath) ? fs.statSync(rolloutPath) : { size: 0 };

  if (knownFileSizes[rolloutPath] !== undefined) {
    startPos = knownFileSizes[rolloutPath];
  } else if (isInitialLoad) {
    startPos = stats.size;
  } else {
    startPos = Math.max(0, stats.size - 10240);
  }

  const isRecent = (Date.now() - stats.mtimeMs) < CODEX_IDLE_TIMEOUT_MS;
  const inferred = isRecent ? inferCodexSessionFromTail(rolloutPath, stats) : null;
  state.codexSessions[rolloutPath] = {
    state: inferred ? inferred.state : 'finished',
    detail: inferred ? inferred.detail : '已连接',
    lastActive: stats.mtimeMs || Date.now(),
    permissionHoldUntil: 0
  };

  return new LogTailer(rolloutPath, (line) => {
    try {
      const entry = JSON.parse(line);
      console.log(`[Parser] ${path.basename(rolloutPath)}: ${entry.type}`);
      updateQuotaFromEntry(entry, rolloutPath, true);
      if (isToolCallOutput(entry)) {
        clearPendingPermission(entry, rolloutPath);
      }
      schedulePendingPermission(entry, rolloutPath);
      const parsed = classifyCodexLogLine(line);
      if (parsed) {
        updateAgentState('codex', parsed.state, parsed.detail, rolloutPath);
      } else if (state.codexSessions[rolloutPath]) {
        state.codexSessions[rolloutPath].lastActive = Date.now();
      }
    } catch (e) {}
  }, { startPos });
}

function syncCodexRolloutWatchers(isInitialLoad = false) {
  const rolloutPaths = getRecentCodexRollouts(CODEX_WATCH_COUNT);
  const latestSet = new Set(rolloutPaths);
  const currentSet = new Set(codexRolloutWatchers.map(w => w.filePath));
  let changed = false;

  codexRolloutWatchers = codexRolloutWatchers.filter((watcher) => {
    if (latestSet.has(watcher.filePath)) return true;
    watcher.stop();
    delete state.codexSessions[watcher.filePath];
    changed = true;
    return false;
  });

  rolloutPaths.forEach((rolloutPath) => {
    if (currentSet.has(rolloutPath)) return;
    console.log(`[Watcher] Adding Codex rollout watcher: ${path.basename(rolloutPath)}`);
    codexRolloutWatchers.push(createCodexRolloutWatcher(rolloutPath, isInitialLoad));
    changed = true;
  });

  if (changed) {
    broadcastCodexAggregate(true);
  }
}

function initLogWatchers(isInitialLoad = false) {
  codexRolloutWatchers.forEach(w => w.stop());
  codexRolloutWatchers = [];
  if (codexDesktopWatcher) codexDesktopWatcher.stop();
  pendingPermissionTimers.forEach(timer => clearTimeout(timer));
  pendingPermissionTimers = new Map();

  // Clear stale session states to prevent 'stuck' aggregate results
  state.codexSessions = {};
  state.codexActiveFilePath = null;
  lastCodexAggregateSignature = '';

  console.log(`[Watcher] Initializing Codex rollout watchers. isInitialLoad: ${isInitialLoad}`);
  syncCodexRolloutWatchers(isInitialLoad);

  const desktopLogPath = getLatestCodexDesktopLog();

  if (desktopLogPath) {
    codexDesktopWatcher = new LogTailer(desktopLogPath, (line) => {}, { startAtEnd: true });
  }

  broadcastCodexAggregate(true);
}

// Status Heartbeat
setInterval(() => {
  const aggregate = getAggregateCodexState();
  broadcast('status', { codex: aggregate, quota: state.quota, config: config });
}, 5000);

// Official account quota, used by Codex's own account menu.
setInterval(() => {
  refreshCodexAccountQuota();
}, CODEX_RATE_LIMIT_POLL_MS);

// Detect session changes
setInterval(() => {
  syncCodexRolloutWatchers(false);
}, CODEX_DISCOVERY_INTERVAL_MS);

// Auto-Idle
setInterval(() => {
  const now = Date.now();
  let changed = false;
  Object.keys(state.codexSessions).forEach(p => {
    const s = state.codexSessions[p];
    if (s.state !== 'finished' && (now - s.lastActive) > CODEX_IDLE_TIMEOUT_MS) {
      s.state = 'finished';
      s.detail = '自动超时恢复';
      changed = true;
    }
  });
  if (changed) {
    broadcastCodexAggregate();
  }
}, 5000);

// Sync Launch Process Daemon
let isCodexRunning = false;

function getLauncherSettings() {
  const appPath = expandHome(config.codexAppPath || '/Applications/Codex.app');
  return {
    appPath,
    exePath: path.join(appPath, 'Contents', 'MacOS', 'Codex'),
    appName: path.basename(appPath, '.app') || 'Codex',
    logFile: expandHome(config.launcherLogFile || path.join(os.homedir(), 'Library', 'Logs', 'codex-light-launcher.log')),
    httpProxy: config.httpProxy || 'http://127.0.0.1:7890',
    allProxy: config.allProxy || 'socks5h://127.0.0.1:7891',
    noProxy: config.noProxy || 'localhost,127.0.0.1,::1',
    proxyHost: config.proxyHost || '127.0.0.1',
    proxyPort: String(config.proxyPort || '7890')
  };
}

function isProxyConfigured(settings) {
  return Boolean(settings.httpProxy && settings.proxyHost && settings.proxyPort);
}

function appendLauncherLog(message) {
  const settings = getLauncherSettings();
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${message}\n`;
  try {
    fs.mkdirSync(path.dirname(settings.logFile), { recursive: true });
    fs.appendFileSync(settings.logFile, line, 'utf8');
  } catch (e) {
    console.error('[Launcher] Failed to write log:', e.message);
  }
  return line.trim();
}

function execFilePromise(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      const output = [stdout, stderr].filter(Boolean).join('\n').trim();
      if (error) {
        error.output = output || error.message;
        reject(error);
        return;
      }
      resolve(output);
    });
  });
}

async function isCodexProcessRunning() {
  const settings = getLauncherSettings();
  try {
    await execFilePromise('pgrep', ['-f', settings.exePath], { timeout: 5000 });
    return true;
  } catch (e) {
    return false;
  }
}

function speakIfEnabled(text) {
  const phrase = (text || '').trim();
  if (!config.voiceEnabled || !phrase) return;
  const args = config.voiceName ? ['-v', config.voiceName, phrase] : [phrase];
  const child = spawn('say', args, { detached: true, stdio: 'ignore' });
  child.unref();
}

async function checkProxy() {
  const settings = getLauncherSettings();
  if (!isProxyConfigured(settings)) {
    appendLauncherLog('未配置代理，使用系统默认网络');
    return false;
  }

  appendLauncherLog('正在检查代理端口');
  try {
    await execFilePromise('nc', ['-z', settings.proxyHost, settings.proxyPort], { timeout: 5000 });
    appendLauncherLog('代理端口可用');
    return true;
  } catch (e) {
    appendLauncherLog('代理端口不可用，使用系统默认网络');
    return false;
  }
}

async function stopCodex(options = {}) {
  const settings = getLauncherSettings();
  const shouldSpeak = options.speak !== false;
  if (shouldSpeak) speakIfEnabled(config.stopVoiceText);

  if (!(await isCodexProcessRunning())) {
    return appendLauncherLog('Codex 没有运行');
  }

  appendLauncherLog('正在关闭 Codex');
  try {
    await execFilePromise('osascript', ['-e', `tell application "${settings.appName}" to quit`], { timeout: 10000 });
  } catch (e) {
    appendLauncherLog(`关闭请求失败: ${e.output || e.message}`);
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
  return appendLauncherLog('Codex 关闭请求已发送');
}

async function startCodex() {
  const settings = getLauncherSettings();
  speakIfEnabled(config.startVoiceText);

  if (!fs.existsSync(settings.exePath)) {
    appendLauncherLog(`没有找到 Codex 应用: ${settings.exePath}`);
    throw new Error(`没有找到 Codex 应用：${settings.exePath}`);
  }

  const useProxy = await checkProxy();
  await stopCodex({ speak: false });

  fs.mkdirSync(path.dirname(settings.logFile), { recursive: true });
  fs.writeFileSync(settings.logFile, '', 'utf8');
  appendLauncherLog('正在启动 Codex');

  const outFd = fs.openSync(settings.logFile, 'a');
  const launchArgs = useProxy
    ? [`--proxy-server=${settings.httpProxy}`, '--proxy-bypass-list=localhost;127.0.0.1;::1']
    : [];
  const launchEnv = {
    ...process.env,
    NO_PROXY: settings.noProxy,
    no_proxy: settings.noProxy
  };

  if (useProxy) {
    Object.assign(launchEnv, {
      HTTP_PROXY: settings.httpProxy,
      HTTPS_PROXY: settings.httpProxy,
      ALL_PROXY: settings.allProxy,
      http_proxy: settings.httpProxy,
      https_proxy: settings.httpProxy,
      all_proxy: settings.allProxy
    });
  }

  const child = spawn(settings.exePath, launchArgs, {
    detached: true,
    stdio: ['ignore', outFd, outFd],
    env: launchEnv
  });
  child.unref();
  fs.closeSync(outFd);

  return appendLauncherLog('Codex 已启动，正在等待项目加载');
}

async function readLauncherLog() {
  const settings = getLauncherSettings();
  if (!fs.existsSync(settings.logFile)) return '启动日志还不存在';
  const content = fs.readFileSync(settings.logFile, 'utf8');
  return content.split(/\r?\n/).slice(-80).join('\n').trim() || '启动日志为空';
}

function scanProcesses() {
  isCodexProcessRunning().then((isNowRunning) => {
    if (isNowRunning && !isCodexRunning) {
      isCodexRunning = true;
      if (config.syncLaunch && module.exports.onCodexDetected) module.exports.onCodexDetected();
      if (codexRolloutWatchers.length === 0) {
        initLogWatchers(false);
      } else {
        syncCodexRolloutWatchers(false);
      }
    } else if (!isNowRunning && isCodexRunning) {
      isCodexRunning = false;
    }
  }).catch(() => {});
}
setInterval(scanProcesses, 3000);

async function runCodexLauncher(action) {
  const allowedActions = new Set(['start', 'stop', 'restart', 'status', 'log']);
  if (!allowedActions.has(action)) {
    return Promise.reject(new Error(`Unsupported action: ${action}`));
  }

  if (action === 'start') {
    return startCodex();
  }
  if (action === 'stop') {
    return stopCodex();
  }
  if (action === 'restart') {
    await stopCodex();
    return startCodex();
  }
  if (action === 'status') {
    return appendLauncherLog((await isCodexProcessRunning()) ? 'Codex 正在运行' : 'Codex 没有运行');
  }
  if (action === 'log') {
    return readLauncherLog();
  }
}

// API Endpoints
app.post('/api/event', (req, res) => {
  const { tool, state: newState, detail } = req.body;
  if (tool && newState) {
    updateAgentState(tool.toLowerCase(), newState, detail);
    res.json({ success: true });
  } else {
    res.status(400).json({ error: 'Missing params' });
  }
});

app.post('/api/refresh-status', (req, res) => {
  syncCodexRolloutWatchers(false);
  refreshCodexAccountQuota();
  broadcastCodexAggregate(true);
  res.json({ success: true });
});

app.post('/api/codex/:action', async (req, res) => {
  try {
    const output = await runCodexLauncher(req.params.action);
    if (req.params.action === 'start' || req.params.action === 'restart') {
      setTimeout(() => {
        syncCodexRolloutWatchers(false);
        broadcastCodexAggregate(true);
      }, 1500);
    }
    res.json({ success: true, output });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.output || error.message || '执行失败'
    });
  }
});

app.get('/api/codex/log', async (req, res) => {
  try {
    const output = await runCodexLauncher('log');
    res.type('text/plain').send(output);
  } catch (error) {
    res.status(500).type('text/plain').send(error.output || error.message || '读取日志失败');
  }
});

app.get('/api/config', (req, res) => res.json(config));
app.post('/api/config', (req, res) => {
  Object.assign(config, req.body);
  sanitizeConfig();
  saveConfig();
  initLogWatchers(false);
  if (module.exports.onConfigUpdated) module.exports.onConfigUpdated(config);
  broadcast('config', config);
  res.json({ success: true });
});

app.post('/api/quit', (req, res) => {
  res.json({ success: true });
  if (module.exports.onQuitRequested) {
    module.exports.onQuitRequested();
  } else {
    process.exit(0);
  }
});

wss.on('connection', (ws) => {
  const aggregate = getAggregateCodexState();
  ws.send(JSON.stringify({ 
    type: 'status', 
    data: { codex: aggregate, quota: state.quota }, 
    config: config 
  }));
});

initLogWatchers(true);
refreshCodexAccountQuota();
server.listen(19001, () => {
  console.log(`🚦 Monitor Service Live on http://localhost:19001`);
});

module.exports = {
  onCodexDetected: null,
  onConfigUpdated: null,
  getConfig: () => config,
  broadcastConfig: (newConfig) => {
    config = { ...config, ...newConfig };
    broadcast('config', config);
  }
};
