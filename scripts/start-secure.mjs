import { spawn } from "node:child_process";
import { createServer, request as requestHttp } from "node:http";
import { createServer as createTcpServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vinextCli = path.join(projectRoot, "node_modules", "vinext", "dist", "cli.js");
const args = process.argv.slice(2);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "X-Permitted-Cross-Domain-Policies": "none",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function readOption(optionNames, fallback) {
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    for (const optionName of optionNames) {
      if (value === optionName) return args[index + 1] ?? fallback;
      if (value.startsWith(`${optionName}=`)) return value.slice(optionName.length + 1) || fallback;
    }
  }
  return fallback;
}

function removeOptions(optionNames) {
  const childArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (optionNames.some((optionName) => value === optionName)) {
      index += 1;
      continue;
    }
    if (optionNames.some((optionName) => value.startsWith(`${optionName}=`))) continue;
    childArgs.push(value);
  }
  return childArgs;
}

function parsePort(value, fallback) {
  const port = Number.parseInt(String(value), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback;
  return port;
}

function isLoopbackAddress(address) {
  const normalized = String(address ?? "").replace(/^::ffff:/, "");
  return normalized === "127.0.0.1" || normalized === "::1";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createTcpServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function setSecurityHeaders(response, request) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
  if (request.headers["x-forwarded-proto"] === "https") {
    response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function withSecurityHeaders(headers, request) {
  const merged = { ...headers };
  for (const name of Object.keys(SECURITY_HEADERS)) {
    for (const existingName of Object.keys(merged)) {
      if (existingName.toLowerCase() === name.toLowerCase()) delete merged[existingName];
    }
    merged[name] = SECURITY_HEADERS[name];
  }
  if (request.headers["x-forwarded-proto"] === "https") merged["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  return merged;
}

async function waitForUpstream(port, child) {
  const deadline = Date.now() + 30_000;
  let childExit = null;
  child.once("exit", (code, signal) => {
    childExit = { code, signal };
  });
  while (Date.now() < deadline) {
    if (childExit) throw new Error(`vinext start exited before becoming ready (${childExit.code ?? childExit.signal ?? "unknown"})`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { redirect: "error" });
      if (response.ok) return;
    } catch {
      // The production server may still be loading its bundled entry point.
    }
    await wait(200);
  }
  throw new Error("vinext start did not become ready within 30 seconds");
}

const externalPort = parsePort(readOption(["--port", "-p"], process.env.PORT ?? "3000"), 3000);
const externalHost = readOption(["--hostname", "-H"], "127.0.0.1");
const upstreamPort = await freePort();
const childArgs = [
  vinextCli,
  "start",
  ...removeOptions(["--port", "-p", "--hostname", "-H"]),
  "--port",
  String(upstreamPort),
  "--hostname",
  "127.0.0.1",
];
const child = spawn(process.execPath, childArgs, {
  cwd: projectRoot,
  env: { ...process.env, PORT: String(upstreamPort), FDE_TRUSTED_PROXY: "true" },
  stdio: "inherit",
});

let shuttingDown = false;
let proxyServer;
function stop(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  proxyServer?.close();
  if (!child.killed) child.kill("SIGTERM");
  setTimeout(() => {
    if (!child.killed) child.kill("SIGKILL");
    process.exit(exitCode);
  }, 2_000).unref();
}

child.once("error", (error) => {
  console.error(`[fde] Unable to start vinext: ${error.message}`);
  stop(1);
});
child.once("exit", (code, signal) => {
  if (!shuttingDown) {
    proxyServer?.close();
    process.exit(code ?? (signal ? 1 : 0));
  }
});
process.once("SIGINT", () => stop(130));
process.once("SIGTERM", () => stop(143));

try {
  await waitForUpstream(upstreamPort, child);
} catch (error) {
  console.error(`[fde] ${error instanceof Error ? error.message : "vinext start failed"}`);
  stop(1);
  await new Promise(() => {});
}

proxyServer = createServer((request, response) => {
  setSecurityHeaders(response, request);
  const localClient = isLoopbackAddress(request.socket.remoteAddress);
  const forwardedHeaders = {
    ...request.headers,
    host: `127.0.0.1:${upstreamPort}`,
    // vinext reconstructs Request.url from Host. Preserve the client-facing
    // host in a proxy-private header so production security checks do not
    // mistake every forwarded request for localhost.
    "x-fde-original-host": request.headers.host ?? "",
    // Host is client-controlled, so local mode also requires proof that the
    // TCP peer connected through the loopback interface. This prevents a
    // public listener from accepting `Host: localhost` as local access.
    "x-fde-local-client": localClient ? "true" : "false",
  };
  [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ].forEach((headerName) => { delete forwardedHeaders[headerName]; });
  if (!localClient) {
    // This Node entry point is not an identity gateway. Do not forward
    // client-supplied ChatGPT identity headers from a public listener, where
    // they would otherwise be indistinguishable from dispatcher headers.
    [
      "oai-authenticated-user-id",
      "oai-authenticated-user-email",
      "oai-authenticated-user-full-name",
      "oai-authenticated-user-full-name-encoding",
    ].forEach((headerName) => { delete forwardedHeaders[headerName]; });
  }
  const upstream = requestHttp({
    hostname: "127.0.0.1",
    port: upstreamPort,
    method: request.method,
    path: request.url,
    headers: forwardedHeaders,
  }, (upstreamResponse) => {
    const responseHeaders = withSecurityHeaders(upstreamResponse.headers, request);
    response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders);
    upstreamResponse.pipe(response);
  });
  upstream.once("error", (error) => {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    setSecurityHeaders(response, request);
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Bad Gateway");
  });
  request.once("aborted", () => upstream.destroy());
  request.pipe(upstream);
});

proxyServer.once("error", (error) => {
  console.error(`[fde] Secure server failed: ${error.message}`);
  stop(1);
});
proxyServer.listen(externalPort, externalHost, () => {
  console.log(`[fde] Secure production server running at http://${externalHost}:${externalPort}`);
});
