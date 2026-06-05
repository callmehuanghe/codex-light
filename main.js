const { app, BrowserWindow, screen } = require('electron');
const path = require('path');
const fs = require('fs');

// Start Express background monitoring server
const monitorServer = require('./server.js');

let widgetWindow = null;
let controlWindow = null;
let CONFIG_FILE;
const WIDGET_BASE_WIDTH = 140;
const WIDGET_BASE_HEIGHT = 450;
const WIDGET_MIN_SCALE = 0.4;
const WIDGET_MAX_SCALE = 2.0;
const APP_DISPLAY_NAME = 'Codex light';

function getAppDisplayName() {
  return APP_DISPLAY_NAME;
}

function initConfigPath() {
  if (!CONFIG_FILE) {
    CONFIG_FILE = path.join(app.getPath('userData'), 'traffic-light-config.json');
  }
}

function getSavedPosition() {
  initConfigPath();
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (config.widgetX !== undefined && config.widgetY !== undefined) {
        return { x: config.widgetX, y: config.widgetY };
      }
    } catch (err) {
      console.error('Failed to parse config for position:', err.message);
    }
  }
  return null;
}

function savePosition(x, y) {
  try {
    let config = {};
    if (fs.existsSync(CONFIG_FILE)) {
      try {
        config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      } catch (e) {}
    }
    config.widgetX = x;
    config.widgetY = y;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save window position:', err.message);
  }
}

function createControlWindow() {
  if (controlWindow) {
    controlWindow.show();
    controlWindow.focus();
    return;
  }

  controlWindow = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 860,
    minHeight: 620,
    title: getAppDisplayName(),
    backgroundColor: '#0a0b10',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  controlWindow.loadURL('http://localhost:19001/index.html');

  controlWindow.on('closed', () => {
    controlWindow = null;
  });
}

function createWidgetWindow() {
  initConfigPath();
  const savedPos = getSavedPosition();
  let x = savedPos ? savedPos.x : undefined;
  let y = savedPos ? savedPos.y : undefined;

  let scale = 1.0;
  let currentConfig = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      currentConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (currentConfig.scale !== undefined) {
        scale = parseFloat(currentConfig.scale) || 1.0;
      }
    } catch (e) {}
  }

  if (x === undefined || y === undefined) {
    const primaryDisplay = screen.getPrimaryDisplay();
    const { width, height } = primaryDisplay.workAreaSize;
    x = width - Math.round((WIDGET_BASE_WIDTH * scale) + 40);
    y = (height - Math.round(WIDGET_BASE_HEIGHT * scale)) / 2;
  }

  widgetWindow = new BrowserWindow({
    width: Math.round(WIDGET_BASE_WIDTH * scale),
    height: Math.round(WIDGET_BASE_HEIGHT * scale),
    x: x,
    y: y,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true, 
    hasShadow: false, 
    skipTaskbar: true, 
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  widgetWindow.setAspectRatio(WIDGET_BASE_WIDTH / WIDGET_BASE_HEIGHT);
  widgetWindow.setMinimumSize(Math.round(WIDGET_BASE_WIDTH * WIDGET_MIN_SCALE), Math.round(WIDGET_BASE_HEIGHT * WIDGET_MIN_SCALE));
  widgetWindow.setMaximumSize(Math.round(WIDGET_BASE_WIDTH * WIDGET_MAX_SCALE), Math.round(WIDGET_BASE_HEIGHT * WIDGET_MAX_SCALE));

  widgetWindow.loadURL('http://localhost:19001/widget.html');

  widgetWindow.webContents.on('did-finish-load', () => {
    monitorServer.broadcastConfig(currentConfig);
  });

  const { Menu, MenuItem } = require('electron');
  const contextMenu = new Menu();
  contextMenu.append(new MenuItem({
    label: `打开 ${getAppDisplayName()}`,
    click: () => createControlWindow()
  }));
  contextMenu.append(new MenuItem({ type: 'separator' }));
  contextMenu.append(new MenuItem({
    label: '退出应用',
    click: () => { app.quit(); }
  }));

  widgetWindow.webContents.on('context-menu', () => {
    contextMenu.popup(widgetWindow);
  });

  widgetWindow.on('resize', () => {
    if (!widgetWindow) return;
    const [width, height] = widgetWindow.getSize();
    const currentScale = width / WIDGET_BASE_WIDTH;

    try {
      let config = {};
      if (fs.existsSync(CONFIG_FILE)) {
        config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      }
      config.scale = parseFloat(currentScale.toFixed(2));
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
      monitorServer.broadcastConfig(config);
    } catch (err) {
      console.error('[Electron] Failed to update scale on window resize:', err.message);
    }
  });

  let saveTimeout = null;
  widgetWindow.on('move', () => {
    if (!widgetWindow) return;
    const [currX, currY] = widgetWindow.getPosition();
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      savePosition(currX, currY);
    }, 500);
  });

  widgetWindow.on('closed', () => {
    widgetWindow = null;
  });
}

monitorServer.onCodexDetected = () => {
  if (widgetWindow) {
    if (!widgetWindow.isVisible()) {
      widgetWindow.showInactive();
    }
  } else {
    createWidgetWindow();
  }
};

monitorServer.onQuitRequested = () => {
  app.quit();
};

monitorServer.onConfigUpdated = (newConfig) => {
  if (controlWindow) {
    controlWindow.setTitle(getAppDisplayName(newConfig));
  }

  if (widgetWindow) {
    const scale = Math.max(WIDGET_MIN_SCALE, Math.min(WIDGET_MAX_SCALE, parseFloat(newConfig.scale) || 1.0));
    const [currWidth, currHeight] = widgetWindow.getSize();
    const newWidth = Math.round(WIDGET_BASE_WIDTH * scale);
    const newHeight = Math.round(WIDGET_BASE_HEIGHT * scale);
    
    if (currWidth !== newWidth || currHeight !== newHeight) {
      const [x, y] = widgetWindow.getPosition();
      const newX = x + Math.round((currWidth - newWidth) / 2);
      const newY = y + Math.round((currHeight - newHeight) / 2);
      widgetWindow.setBounds({
        x: newX,
        y: newY,
        width: newWidth,
        height: newHeight
      }, true);
    }
  }
};

app.whenReady().then(() => {
  createControlWindow();
  createWidgetWindow();
  if (controlWindow) controlWindow.focus();
  setTimeout(() => {
    if (controlWindow) {
      controlWindow.show();
      controlWindow.focus();
    }
  }, 500);
  app.on('activate', () => {
    createControlWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
