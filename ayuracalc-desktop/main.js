const { app, BrowserWindow, session } = require('electron');
const path = require('path');

app.setName('AyuraCalc');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420,
    height: 760,
    minWidth: 340,
    minHeight: 560,
    title: 'AyuraCalc',
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  mainWindow.setContentProtection(true);

  const lockVault = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.executeJavaScript(
        'if (window.VaultApp && typeof window.VaultApp.exitToCalculator === "function") { window.VaultApp.exitToCalculator(); }'
      ).catch(() => {});
    }
  };

  mainWindow.on('minimize', lockVault);
  mainWindow.on('hide', lockVault);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'vault', 'index.html'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      const allowed = ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write'];
      callback(allowed.includes(permission));
    });

    createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}