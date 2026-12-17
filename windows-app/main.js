// RemoteView cho Windows - tien trinh chinh (Electron)
'use strict';

const { app, BrowserWindow, ipcMain, dialog, desktopCapturer, screen, powerSaveBlocker, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const input = require('./input-win');

let win = null;
let blockerId = null;

const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8')); } catch { return {}; }
}
function writeConfig(patch) {
  const cfg = { ...readConfig(), ...patch };
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(cfg, null, 2));
  return cfg;
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 600,
    minWidth: 780,
    minHeight: 560,
    title: 'RemoteView',
    backgroundColor: '#0b1118',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // van gui hinh khi cua so bi thu nho
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());

// ---------- IPC ----------
ipcMain.handle('config:get', () => ({
  ...readConfig(),
  inputAvailable: input.isAvailable(),
  openAtLogin: app.getLoginItemSettings().openAtLogin,
  computerName: process.env.COMPUTERNAME || require('os').hostname(),
}));
ipcMain.handle('config:set', (_e, patch) => writeConfig(patch));

ipcMain.handle('login-item:set', (_e, on) => {
  app.setLoginItemSettings({ openAtLogin: !!on });
  return app.getLoginItemSettings().openAtLogin;
});

// Lay ID nguon man hinh chinh de chia se
ipcMain.handle('screen:source', async () => {
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(primary.id)) || sources[0];
  const { width, height } = primary.size;
  const sf = primary.scaleFactor || 1;
  return { id: src && src.id, width: Math.round(width * sf), height: Math.round(height * sf) };
});

// Hoi nguoi dung co cho phep ket noi khong (tu choi sau 30 giay)
ipcMain.handle('session:confirm', async (_e, info) => {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.flashFrame(true);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Yêu cầu điều khiển',
      message: `"${info.from}" muốn điều khiển máy tính này`,
      detail: `Địa chỉ: ${info.ip || 'không rõ'}\n\nChỉ chấp nhận nếu bạn biết người này. Họ sẽ thấy màn hình và dùng được chuột, bàn phím của bạn.\nTự động từ chối sau 30 giây.`,
      buttons: ['Chấp nhận', 'Từ chối'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal: ctrl.signal,
    });
    return r.response === 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    win.flashFrame(false);
  }
});

ipcMain.on('session:active', (_e, active) => {
  if (active && blockerId === null) blockerId = powerSaveBlocker.start('prevent-display-sleep');
  if (!active) {
    input.releaseAll();
    if (blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
  }
});

// Lenh chuot/ban phim tu may dieu khien
ipcMain.on('input', (_e, msg) => {
  try { input.handle(msg); } catch (err) { console.error('input error', err); }
});

// Mo cua so dieu khien may khac (dung chung trang web cua may chu)
ipcMain.handle('viewer:open', (_e, { server, id, pw, name }) => {
  const url = new URL(server);
  url.searchParams.set('id', id);
  url.searchParams.set('pw', pw);
  if (name) url.searchParams.set('name', name);
  const v = new BrowserWindow({
    width: 1280,
    height: 800,
    title: `RemoteView - ${id}`,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  v.loadURL(url.toString());
  v.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
});
