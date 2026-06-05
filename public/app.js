document.addEventListener('DOMContentLoaded', () => {
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${window.location.host}`;
  let ws = null;

  const codexWsStatus = document.getElementById('codex-ws-status');
  const logConsole = document.getElementById('log-console');
  const codexLights = {
    red: document.getElementById('codex-light-red'),
    orange: document.getElementById('codex-light-orange'),
    green: document.getElementById('codex-light-green')
  };
  const codexStateText = document.getElementById('codex-state-text');
  const displayState = { state: 'finished', activeSince: 0, timer: null };
  const GREEN_DELAY_MS = 350;
  const MIN_ACTIVE_MS = 600;

  const configForm = document.getElementById('config-form');
  const syncLaunchToggle = document.getElementById('sync-launch-toggle');
  const scaleSlider = document.getElementById('scale-slider');
  const scaleValueDisplay = document.getElementById('scale-value-display');
  const quotaDisplaySelect = document.getElementById('quota-display-select');
  const codexLogPathInput = document.getElementById('codex-log-path');
  const codexAppPathInput = document.getElementById('codex-app-path');
  const launcherLogFileInput = document.getElementById('launcher-log-file');
  const httpProxyInput = document.getElementById('http-proxy');
  const allProxyInput = document.getElementById('all-proxy');
  const noProxyInput = document.getElementById('no-proxy');
  const proxyHostInput = document.getElementById('proxy-host');
  const proxyPortInput = document.getElementById('proxy-port');
  const voiceEnabledToggle = document.getElementById('voice-enabled-toggle');
  const voiceNameInput = document.getElementById('voice-name');
  const startVoiceTextInput = document.getElementById('start-voice-text');
  const stopVoiceTextInput = document.getElementById('stop-voice-text');
  const saveSuccessMsg = document.getElementById('save-success-msg');
  const btnClearLogs = document.getElementById('btn-clear-logs');
  const actionButtons = document.querySelectorAll('[data-codex-action]');
  const quotaPanel = document.getElementById('quota-panel');
  const quotaPrimary = document.getElementById('quota-primary');
  const quotaSecondary = document.getElementById('quota-secondary');
  const quotaReset = document.getElementById('quota-reset');
  const quotaPrimaryFill = document.getElementById('quota-primary-fill');
  const appLogo = document.getElementById('app-logo');
  const mainTitle = document.getElementById('main-title');
  const appVersionLabel = document.getElementById('app-version-label');
  const APP_NAME = 'Codex light';

  let currentConfig = {};
  let latestQuota = null;

  function addLog(text, type = 'system') {
    const timestamp = new Date().toLocaleTimeString();
    const logLine = document.createElement('div');
    logLine.className = `log-line ${type}-line`;
    logLine.textContent = `[${timestamp}] ${text}`;
    logConsole.appendChild(logLine);
    logConsole.scrollTop = logConsole.scrollHeight;

    while (logConsole.childNodes.length > 240) {
      logConsole.removeChild(logConsole.firstChild);
    }
  }

  function setBusy(isBusy) {
    actionButtons.forEach((button) => {
      button.disabled = isBusy;
      button.classList.toggle('is-busy', isBusy);
    });
  }

  function shouldShowQuota(target) {
    const mode = currentConfig.quotaDisplay || 'app';
    return mode === 'both' || mode === target;
  }

  function applyBranding() {
    document.title = APP_NAME;
    if (mainTitle) {
      mainTitle.textContent = APP_NAME;
    }
    if (appVersionLabel) {
      appVersionLabel.textContent = `${APP_NAME} v0.1.3`;
    }
    if (!appLogo) return;
    appLogo.classList.add('custom-logo');
    appLogo.style.backgroundImage = "url('codex-light-logo.svg')";
  }

  function updateQuota(quota) {
    if (quota) latestQuota = quota;
    quota = quota || latestQuota;
    quotaPanel.classList.toggle('hidden', !shouldShowQuota('app'));
    if (!quota) {
      quotaPrimary.textContent = '等待数据';
      quotaSecondary.textContent = '等待数据';
      quotaReset.textContent = '-';
      quotaPrimaryFill.style.width = '0%';
      return;
    }

    const primary = quota.primaryRemaining === null ? null : Math.round(quota.primaryRemaining);
    const secondary = quota.secondaryRemaining === null ? null : Math.round(quota.secondaryRemaining);
    const primaryUsed = quota.primaryUsed === null ? null : Math.round(quota.primaryUsed);
    const secondaryUsed = quota.secondaryUsed === null ? null : Math.round(quota.secondaryUsed);
    quotaPrimary.textContent = primary === null ? '未知' : `剩余 ${primary}% / 已用 ${primaryUsed}%`;
    quotaSecondary.textContent = secondary === null ? '未知' : `剩余 ${secondary}% / 已用 ${secondaryUsed}%`;
    const source = quota.sourceKind === 'account' ? 'Codex账户' : '日志兜底';
    quotaReset.textContent = quota.primaryResetText ? `${source} · ${quota.primaryResetText} 重置` : `${source} · 已更新`;
    quotaPrimaryFill.style.width = `${primary === null ? 0 : primary}%`;
  }

  function setCodexLight(data) {
    const state = typeof data === 'string' ? data : data.state;
    const detail = typeof data === 'string' ? '' : data.detail;
    const counts = typeof data === 'string' ? null : (data.counts || null);
    const meta = window.CodexStatusMeta.get(state);
    const counters = {
      red: document.getElementById('codex-counter-red'),
      orange: document.getElementById('codex-counter-orange'),
      green: document.getElementById('codex-counter-green')
    };

    codexLights.red.classList.remove('active', 'error', 'offline');
    codexLights.orange.classList.remove('active', 'offline');
    codexLights.green.classList.remove('active', 'offline');
    codexStateText.classList.remove('red-text', 'orange-text', 'green-text', 'error-text', 'offline-text');

    const updateCounter = (key, count) => {
      if (!counters[key]) return;
      counters[key].textContent = count || 0;
      counters[key].classList.toggle('visible', count > 1);
    };

    if (counts) {
      updateCounter('red', window.CodexStatusMeta.redCount(counts));
      updateCounter('orange', counts.thinking || 0);
      updateCounter('green', 0);
    }

    if (meta.light === 'offline') {
      codexLights.red.classList.add('offline');
      codexLights.orange.classList.add('offline');
      codexLights.green.classList.add('offline');
    } else if (meta.light === 'red') {
      codexLights.red.classList.add('active');
      if (meta.flash) codexLights.red.classList.add('error');
    } else if (meta.light === 'orange') {
      codexLights.orange.classList.add('active');
    } else {
      codexLights.green.classList.add('active');
    }

    codexStateText.textContent = detail || meta.text;
    codexStateText.classList.add(meta.textClass);
    if (detail && meta.logType) addLog(`[CODEX] ${detail}`, meta.logType);
  }

  function scheduleCodexLight(data, immediate = false) {
    const nextState = typeof data === 'string' ? data : data.state;

    if (displayState.timer) {
      clearTimeout(displayState.timer);
      displayState.timer = null;
    }

    const apply = () => {
      const previousState = displayState.state;
      displayState.state = nextState;
      if (nextState !== 'finished' && nextState !== 'offline') {
        displayState.activeSince = Date.now();
      } else if (previousState !== nextState) {
        displayState.activeSince = 0;
      }
      setCodexLight(data);
    };

    if (immediate || nextState === 'permission' || nextState === 'error' || nextState === 'thinking' || nextState === 'executing' || nextState === 'offline') {
      apply();
      return;
    }

    const activeElapsed = displayState.activeSince ? Date.now() - displayState.activeSince : MIN_ACTIVE_MS;
    const delay = Math.max(GREEN_DELAY_MS, MIN_ACTIVE_MS - activeElapsed, 0);
    displayState.timer = setTimeout(apply, delay);
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      if (!res.ok) throw new Error('配置读取失败');
      const config = await res.json();
      currentConfig = config;
      applyBranding();
      syncLaunchToggle.checked = !!config.syncLaunch;
      quotaDisplaySelect.value = config.quotaDisplay || 'app';

      const scaleVal = parseFloat(config.scale) || 1.0;
      scaleSlider.value = scaleVal;
      scaleValueDisplay.textContent = scaleVal.toFixed(1);
      codexLogPathInput.value = config.codexLogPath || '';
      codexAppPathInput.value = config.codexAppPath || '';
      launcherLogFileInput.value = config.launcherLogFile || '';
      httpProxyInput.value = config.httpProxy || '';
      allProxyInput.value = config.allProxy || '';
      noProxyInput.value = config.noProxy || '';
      proxyHostInput.value = config.proxyHost || '';
      proxyPortInput.value = config.proxyPort || '';
      voiceEnabledToggle.checked = config.voiceEnabled !== false;
      voiceNameInput.value = config.voiceName || '';
      startVoiceTextInput.value = config.startVoiceText || '';
      stopVoiceTextInput.value = config.stopVoiceText || '';
      updateQuota(latestQuota);
      addLog('[SYSTEM] 配置载入成功');
    } catch (error) {
      addLog(`[ERROR] ${error.message}`, 'error');
    }
  }

  async function runCodexAction(action) {
    const label = {
      start: '启动 Codex',
      stop: '关闭 Codex',
      restart: '重启 Codex',
      status: '查看状态',
      log: '读取日志'
    }[action] || action;

    setBusy(true);
    addLog(`[ACTION] ${label}...`);

    try {
      const res = await fetch(`/api/codex/${action}`, { method: 'POST' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || payload.success === false) {
        throw new Error(payload.error || '命令执行失败');
      }
      addLog(payload.output || '命令已完成', action === 'log' ? 'codex' : 'system');
      fetch('/api/refresh-status', { method: 'POST' }).catch(() => {});
    } catch (error) {
      addLog(`[ERROR] ${error.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  configForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const config = {
      syncLaunch: syncLaunchToggle.checked,
      quotaDisplay: quotaDisplaySelect.value,
      scale: parseFloat(scaleSlider.value) || 1.0,
      codexLogPath: codexLogPathInput.value.trim(),
      codexAppPath: codexAppPathInput.value.trim(),
      launcherLogFile: launcherLogFileInput.value.trim(),
      httpProxy: httpProxyInput.value.trim(),
      allProxy: allProxyInput.value.trim(),
      noProxy: noProxyInput.value.trim(),
      proxyHost: proxyHostInput.value.trim(),
      proxyPort: proxyPortInput.value.trim(),
      voiceEnabled: voiceEnabledToggle.checked,
      voiceName: voiceNameInput.value.trim(),
      startVoiceText: startVoiceTextInput.value.trim(),
      stopVoiceText: stopVoiceTextInput.value.trim()
    };

    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      if (!res.ok) throw new Error('保存失败');
      currentConfig = { ...currentConfig, ...config };
      applyBranding(currentConfig);
      updateQuota(latestQuota);
      addLog('[SYSTEM] 配置已保存');
      saveSuccessMsg.classList.add('show');
      setTimeout(() => saveSuccessMsg.classList.remove('show'), 2400);
    } catch (error) {
      addLog(`[ERROR] ${error.message}`, 'error');
    }
  });

  scaleSlider.addEventListener('input', () => {
    scaleValueDisplay.textContent = parseFloat(scaleSlider.value).toFixed(1);
  });

  actionButtons.forEach((button) => {
    button.addEventListener('click', () => runCodexAction(button.dataset.codexAction));
  });

  btnClearLogs.addEventListener('click', () => {
    logConsole.innerHTML = '<div class="log-line system-line">[SYSTEM] 控制台已清空。</div>';
  });

  function connectWebSocket() {
    addLog(`[SYSTEM] 正在连接状态服务: ${wsUrl}`);
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      addLog('[SYSTEM] 状态服务已连接');
      codexWsStatus.textContent = '实时监控中';
      codexWsStatus.classList.add('online');
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'status') {
          if (message.config) {
            currentConfig = { ...currentConfig, ...message.config };
            applyBranding();
          }
          scheduleCodexLight(message.data.codex, true);
          updateQuota(message.data.quota);
        } else if (message.type === 'event' && message.data.agent === 'codex') {
          scheduleCodexLight(message.data);
          updateQuota(message.data.quota);
        } else if (message.type === 'quota') {
          updateQuota(message.data);
        } else if (message.type === 'config') {
          currentConfig = { ...currentConfig, ...message.data };
          applyBranding();
          quotaDisplaySelect.value = currentConfig.quotaDisplay || 'app';
          updateQuota(latestQuota);
        }
      } catch (error) {
        addLog(`[ERROR] 状态事件解析失败: ${error.message}`, 'error');
      }
    };

    ws.onclose = () => {
      addLog('[WARNING] 状态服务断开，正在重连...', 'error');
      codexWsStatus.textContent = '连接已断开';
      codexWsStatus.classList.remove('online');
      setTimeout(connectWebSocket, 3000);
    };
  }

  loadConfig();
  connectWebSocket();

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      fetch('/api/refresh-status', { method: 'POST' }).catch(() => {});
    }
  });

  window.addEventListener('focus', () => {
    fetch('/api/refresh-status', { method: 'POST' }).catch(() => {});
  });
});
