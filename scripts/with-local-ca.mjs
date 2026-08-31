import { existsSync } from "node:fs";
import { spawn } from "node:child_process";

// Node does not always import the operating system's CA bundle on local
// desktops. Prefer an explicitly configured bundle, then common OS bundles,
// while keeping normal certificate verification enabled.
function findCaBundle() {
  const configured = process.env.NODE_EXTRA_CA_CERTS || process.env.SSL_CERT_FILE;
  if (configured && existsSync(configured)) return configured;

  const candidates = [
    "/etc/ssl/cert.pem",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
  ];
  return candidates.find((path) => existsSync(path)) || "";
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: node scripts/with-local-ca.mjs <command> [...args]");
  process.exit(64);
}

const environment = { ...process.env };
if (!environment.NODE_EXTRA_CA_CERTS) {
  const caBundle = findCaBundle();
  if (caBundle) environment.NODE_EXTRA_CA_CERTS = caBundle;
}

const child = spawn(command, args, { env: environment, stdio: "inherit" });
child.on("error", (error) => {
  console.error(`无法启动 ${command}：${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
