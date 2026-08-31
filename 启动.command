#!/bin/zsh
set -e

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js，请先安装 Node.js 22 或更高版本。"
  read -r
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "首次启动，正在安装依赖……"
  npm ci
fi

npm run dev &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

ready=0
for _ in {1..30}; do
  if curl -fsS http://localhost:3000/ >/dev/null 2>&1; then
    ready=1
    open http://localhost:3000/
    break
  fi
  sleep 1
done

if (( ready == 0 )); then
  echo "项目服务未能在 30 秒内启动，请检查终端中的错误信息。"
  exit 1
fi

wait "$SERVER_PID"
