#!/bin/bash
# LocalStack の起動・停止と、LocalStack 向けの環境変数でのコマンド実行。
# AWS Emulator 用（test/aws-emulator）とは独立している。
# macOS 標準の bash 3.2 で動く書き方に限定している。
set -euo pipefail

# 結果を比べられるように版を固定する。上げるときはテスト仕様書の実施記録も更新する
VERSION="${LOCALSTACK_VERSION:-2026.12.2}"
IMAGE="localstack/localstack:${VERSION}"
PORT=4566
REGION=us-east-1
CONTAINER="localstack-${PORT}"
ENDPOINT="http://127.0.0.1:${PORT}"
STATE_DIR="${HOME}/.aws/localstack"
# テストで使うサービス。health でこれらが使える状態かを確かめる
SERVICES="sqs,dynamodb,scheduler,iam,sts"

usage() {
  cat <<USAGE
使い方: $(basename "$0") <サブコマンド>
  pull            Docker イメージを取得する（${IMAGE}）
  start           LocalStack を起動し、応答するまで待つ（LOCALSTACK_AUTH_TOKEN が必要）
  status          起動しているか確認する
  logs [オプション]  コンテナのログを表示する（例: logs -f）
  stop            停止する（データはすべて消える）
  run <コマンド>    接続先を LocalStack に向けてコマンドを実行する
USAGE
}

die() {
  echo "エラー: $*" >&2
  exit 1
}

is_healthy() {
  local body
  body="$(curl -fsS --noproxy '*' --max-time 3 "${ENDPOINT}/_localstack/health" 2>/dev/null)" || return 1
  # 使うサービスがすべて available か running になっていること
  local service
  for service in $(echo "$SERVICES" | tr ',' ' '); do
    echo "$body" | grep -Eq "\"${service}\": *\"(available|running)\"" || return 1
  done
}

is_container_running() {
  [ -n "$(docker ps -q --filter "name=^/${CONTAINER}\$")" ]
}

write_profile() {
  # LocalStack は認証情報の中身を検証しない。実 AWS の鍵と混ざらないよう専用のファイルにする
  mkdir -p "$STATE_DIR"
  cat >"${STATE_DIR}/credentials" <<EOF
[default]
aws_access_key_id = test
aws_secret_access_key = test
EOF
  cat >"${STATE_DIR}/config" <<EOF
[default]
region = ${REGION}
EOF
}

cmd_pull() {
  docker pull "$IMAGE"
}

cmd_start() {
  docker info >/dev/null 2>&1 || die "Docker に接続できません。Docker Desktop を起動してください"
  if is_container_running; then
    is_healthy || die "コンテナ ${CONTAINER} は動いていますが応答しません。logs を確認してください"
    echo "すでに起動しています: ${ENDPOINT}"
    return 0
  fi
  [ -n "${LOCALSTACK_AUTH_TOKEN:-}" ] ||
    die "LOCALSTACK_AUTH_TOKEN が設定されていません。https://app.localstack.cloud で取得し、export してから実行してください"
  docker image inspect "$IMAGE" >/dev/null 2>&1 || die "イメージがありません。先に pull を実行してください"

  # 127.0.0.1: を省くとネットワークに公開されるので、必ず付ける
  # トークンは -e 名前だけで渡し、値がコマンドラインや ps に出ないようにする
  # Lambda はテストで動かさないので、Docker ソケットはマウントしない
  docker run -d --rm --name "$CONTAINER" --memory=2g --memory-swap=2g \
    -p "127.0.0.1:${PORT}:${PORT}" \
    -e LOCALSTACK_AUTH_TOKEN -e DISABLE_EVENTS=1 -e SERVICES="$SERVICES" \
    "$IMAGE" >/dev/null

  local i=0
  while [ "$i" -lt 90 ]; do
    if is_healthy; then
      echo "起動しました: ${ENDPOINT}（${IMAGE}）"
      return 0
    fi
    if ! is_container_running; then
      die "コンテナが起動直後に終了しました。トークンが正しいか確認してください"
    fi
    sleep 1
    i=$((i + 1))
  done
  docker logs --tail 30 "$CONTAINER" >&2 || true
  die "90 秒待っても応答がありません（コンテナは残っています。stop で停止できます）"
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
  [ "$#" -gt 0 ] || die "実行するコマンドを指定してください（例: run aws sqs list-queues）"
  is_healthy || die "LocalStack が応答しません。先に $0 start を実行してください"
  write_profile

  # 実 AWS の認証情報と、AWS_ENDPOINT_URL より優先されるサービス別の接続先を外す
  unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_IGNORE_CONFIGURED_ENDPOINT_URLS
  unset AWS_CA_BUNDLE NODE_EXTRA_CA_CERTS LOCALSTACK_AUTH_TOKEN
  local name
  for name in ${!AWS_ENDPOINT_URL_@}; do
    unset "$name"
  done

  export AWS_ENDPOINT_URL="$ENDPOINT"
  export AWS_SHARED_CREDENTIALS_FILE="${STATE_DIR}/credentials"
  export AWS_CONFIG_FILE="${STATE_DIR}/config"
  export AWS_EC2_METADATA_DISABLED=true
  export AWS_DISABLE_HOST_PREFIX_INJECTION=true
  export AWS_REGION="$REGION"
  export AWS_DEFAULT_REGION="$REGION"
  exec "$@"
}

sub="${1:-}"
[ "$#" -eq 0 ] || shift
case "$sub" in
  pull) cmd_pull ;;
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
