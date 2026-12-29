#!/bin/bash
# AWS Emulator の起動・停止と、エミュレーター向けの環境変数でのコマンド実行。
# macOS 標準の bash 3.2 で動く書き方に限定している。
set -euo pipefail

IMAGE=aws-emulator
PORT=9297
REGION=us-east-1
CONTAINER="aws-emulator-${PORT}"
ENDPOINT="https://127.0.0.1:${PORT}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
STATE_DIR="${HOME}/.aws/emulator/${PORT}"

usage() {
  cat <<USAGE
使い方: $(basename "$0") <サブコマンド>
  build           Docker イメージを作る（最新の LTS 版を取得し直す）
  start           エミュレーターを起動し、応答するまで待つ
  status          起動しているか確認する
  logs [オプション]  コンテナのログを表示する（例: logs -f）
  stop            停止する（データはすべて消える）
  run <コマンド>    接続先をエミュレーターに向けてコマンドを実行する
USAGE
}

die() {
  echo "エラー: $*" >&2
  exit 1
}

# 証明書は起動のたびに変わる。今の ca.pem で検証できることも合わせて確認している
is_healthy() {
  [ -f "${STATE_DIR}/ca.pem" ] || return 1
  [ "$(curl -fsS --noproxy '*' --max-time 3 --cacert "${STATE_DIR}/ca.pem" \
    "${ENDPOINT}/__admin/health" 2>/dev/null)" = "ok" ]
}

is_container_running() {
  [ -n "$(docker ps -q --filter "name=^/${CONTAINER}\$")" ]
}

cmd_build() {
  # --no-cache: Dockerfile の URL が latest なので、キャッシュが残ると古い版のままになる
  docker build --no-cache -t "$IMAGE" "$SCRIPT_DIR"
  docker run --rm "$IMAGE" --version
}

cmd_start() {
  docker info >/dev/null 2>&1 || die "Docker に接続できません。Docker Desktop を起動してください"
  if is_container_running; then
    is_healthy || die "コンテナ ${CONTAINER} は動いていますが応答しません。logs を確認してください"
    echo "すでに起動しています: ${ENDPOINT}"
    return 0
  fi
  docker image inspect "$IMAGE" >/dev/null 2>&1 || die "イメージがありません。先に build を実行してください"

  mkdir -p "${HOME}/.aws/emulator"
  # 127.0.0.1: を省くとネットワークに公開されるので、必ず付ける
  docker run -d --rm --name "$CONTAINER" --memory=2g --memory-swap=2g \
    -p "127.0.0.1:${PORT}:${PORT}" -e HOME="$HOME" -e EMULATOR_TELEMETRY=off \
    -v "${HOME}/.aws/emulator:${HOME}/.aws/emulator" "$IMAGE" -p "$PORT" >/dev/null

  local i=0
  while [ "$i" -lt 60 ]; do
    if is_healthy; then
      echo "起動しました: ${ENDPOINT}"
      return 0
    fi
    is_container_running || die "コンテナが起動直後に終了しました"
    sleep 1
    i=$((i + 1))
  done
  docker logs --tail 30 "$CONTAINER" >&2 || true
  die "60 秒待っても応答がありません（コンテナは残っています。stop で停止できます）"
}

cmd_status() {
  if is_healthy; then
    echo "起動中: ${ENDPOINT}"
  else
    echo "停止中（または応答なし）: ${ENDPOINT}"
    return 1
  fi
}

cmd_stop() {
  if is_container_running; then
    docker stop "$CONTAINER" >/dev/null
    echo "停止しました"
  else
    echo "起動していません"
  fi
}

cmd_run() {
  [ "$#" -gt 0 ] || die "実行するコマンドを指定してください（例: run aws sts get-caller-identity）"
  is_healthy || die "エミュレーターが応答しません。先に $0 start を実行してください"

  # 実 AWS の認証情報と、AWS_ENDPOINT_URL より優先されるサービス別の接続先を外す
  unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_IGNORE_CONFIGURED_ENDPOINT_URLS
  local name
  for name in ${!AWS_ENDPOINT_URL_@}; do
    unset "$name"
  done

  export AWS_ENDPOINT_URL="$ENDPOINT"
  export AWS_SHARED_CREDENTIALS_FILE="${STATE_DIR}/emulator_credentials"
  export AWS_CONFIG_FILE="${STATE_DIR}/config"
  export AWS_CA_BUNDLE="${STATE_DIR}/ca.pem"
  export NODE_EXTRA_CA_CERTS="${STATE_DIR}/ca.pem" # Node.js は AWS_CA_BUNDLE を見ない
  export AWS_EC2_METADATA_DISABLED=true
  export AWS_DISABLE_HOST_PREFIX_INJECTION=true
  export AWS_REGION="$REGION"
  export AWS_DEFAULT_REGION="$REGION"
  exec "$@"
}

sub="${1:-}"
[ "$#" -eq 0 ] || shift
case "$sub" in
  build) cmd_build ;;
  start) cmd_start ;;
  status) cmd_status ;;
  logs) docker logs "$@" "$CONTAINER" ;;
  stop) cmd_stop ;;
  run) cmd_run "$@" ;;
  *)
    usage >&2
    exit 1
    ;;
esac
