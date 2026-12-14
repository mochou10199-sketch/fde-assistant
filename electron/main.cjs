/* eslint-disable @typescript-eslint/no-require-imports */
const { app, BrowserWindow, dialog, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const { createServer } = require("node:net");
const { get } = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const SERVER_HOST = "127.0.0.1";
const SERVER_START_TIMEOUT_MS = 45_000;
const SERVER_STOP_TIMEOUT_MS = 3_000;

let serverProcess = null;
let serverPort = null;
let mainWindow = null;
let logStream = null;
let isQuitting = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

if (!hasSingleInstanceLock) process.exit(0);

function projectRoot() {
  return app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "..");
}

function logLine(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  if (process.env.NODE_ENV !== "production") process.stdout.write(line);
  logStream?.write(line);
}

function initializeLogging() {
  try {
    const logDirectory = app.getPath("logs");
    fs.mkdirSync(logDirectory, { recursive: true });
    logStream = fs.createWriteStream(path.join(logDirectory, "fde-assistant.log"), { flags: "a" });
  } catch (error) {
    logLine(`无法创建桌面端日志文件：${error instanceof Error ? error.message : String(error)}`);
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, SERVER_HOST, () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function isServerReady(port) {
  return new Promise((resolve) => {
    const request = get({ hostname: SERVER_HOST, port, path: "/", timeout: 1_500 }, (response) => {
      response.resume();
      resolve((response.statusCode ?? 500) < 500);
    });
    request.once("error", () => resolve(false));
    request.once("timeout", () => {
      request.destroy();
      resolve(false);
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForServer(port, child) {
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  let childError = null;
  const onError = (error) => { childError = error; };
  child.once("error", onError);
  try {
    while (Date.now() < deadline) {
      if (childError) throw childError;
      if (child.exitCode !== null) throw new Error(`本地服务提前退出，退出码：${child.exitCode}`);
      if (await isServerReady(port)) return;
      await delay(250);
    }
    throw new Error("本地服务启动超时，请查看桌面端日志。");
  } finally {
    child.removeListener("error", onError);
  }
}

function spawnServer(port) {
  const root = projectRoot();
  const startScript = path.join(root, "scripts", "start-secure.mjs");
  if (!fs.existsSync(startScript)) throw new Error(`找不到本地服务启动脚本：${startScript}`);

  // Use Electron's embedded Node runtime for the packaged application, so
  // end users do not need to install Node.js separately.
  const environment = {
    ...process.env,
    NODE_ENV: "production",
    FDE_RUNTIME: "local",
    FDE_AUTH_REQUIRED: "false",
    FDE_TRUSTED_PROXY: "true",
    PORT: String(port),
    ELECTRON_RUN_AS_NODE: "1",
  };
  const child = spawn(
    process.execPath,
    [startScript, "--port", String(port), "--hostname", SERVER_HOST],
    {
      cwd: root,
      env: environment,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  child.stdout?.on("data", (chunk) => logLine(`[服务] ${String(chunk).trimEnd()}`));
  child.stderr?.on("data", (chunk) => logLine(`[服务错误] ${String(chunk).trimEnd()}`));
  child.once("exit", (code, signal) => logLine(`[服务] 已退出 code=${code ?? "-"} signal=${signal ?? "-"}`));
  return child;
}

async function startServer() {
  serverPort = await findFreePort();
  serverProcess = spawnServer(serverPort);
  try {
    await waitForServer(serverPort, serverProcess);
    logLine(`桌面端本地服务已启动：http://${SERVER_HOST}:${serverPort}`);
  } catch (error) {
    await stopServer();
    throw error;
  }
}

async function stopServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.exitCode !== null) return;

  if (process.platform === "win32" && child.pid) {
    spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "taskkill", "/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }

  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    delay(SERVER_STOP_TIMEOUT_MS),
  ]);
  if (child.exitCode === null) {
    try { child.kill("SIGKILL"); } catch { /* The process may have exited during the timeout. */ }
  }
}

function createMainWindow() {
  const serverOrigin = `http://${SERVER_HOST}:${serverPort}`;
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1080,
    minHeight: 720,
    show: false,
    backgroundColor: "#f7f8fa",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== serverOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") void shell.openExternal(url);
    } catch {
      // Ignore malformed external URLs.
    }
    return { action: "deny" };
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  void window.loadURL(serverOrigin).catch((error) => {
    logLine(`桌面页面加载失败：${error instanceof Error ? error.message : String(error)}`);
  });
  mainWindow = window;
}

app.on("before-quit", (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  void stopServer().finally(() => app.exit(0));
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!mainWindow && serverPort) createMainWindow();
});

app.whenReady().then(async () => {
  initializeLogging();
  await startServer();
  createMainWindow();
}).catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  logLine(`桌面端启动失败：${message}`);
  dialog.showErrorBox("FDE助手启动失败", `${message}\n\n详细日志：${app.getPath("logs")}`);
  app.quit();
});
