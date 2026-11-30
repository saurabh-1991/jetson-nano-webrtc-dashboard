#!/usr/bin/env bash
# Send the dashboard code on this laptop to the Jetson and restart the app.
# Service steps: Doc/service-engineer-handbook.md
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_USER="saurabh"
REMOTE_HOST=""
REMOTE_PORT="22"
REMOTE_PROJECT_DIR="/home/saurabh/POC_Project_1"
REMOTE_DIR_WAS_SET="false"
REMOTE_TMP_DIR="/tmp/poc_field_deploy"
AUTO_DETECT_RUNTIME_DIR="true"
ACTION="deploy"
ASSUME_YES="false"
NEW_BOARD="false"
SKIP_FRONTEND_BUILD="false"

usage() {
  cat <<'EOF'
Usage: ./scripts/deploy_to_jetson.sh --host <jetson_ip> [action]

This sends the code in this laptop folder to the Jetson. It does not use
git on the Jetson. The Jetson often has no internet, and the running app
reads one specific folder, not every copy of the project.

Actions (pick one):
  (default)                 Build the page, copy code, restart the app, check it
  --status                  Show whether the app is running. Changes nothing.
  --stop                    Stop the page and backend. Does not delete them.
  --start                   Start them again if they were only stopped.
  --rollback                Put back the copy saved by the last deploy.
  --logs                    Show the last backend and page log lines.

Options:
  --host <ip>               Jetson IP (required)
  --user <name>             SSH user (default: saurabh)
  --port <port>             SSH port (default: 22)
  --remote-dir <path>       Fallback folder if the live folder cannot be detected
  --no-auto-detect          Do not read the live folder from Docker
  --new-board               Accept a new SSH fingerprint after a board swap
  --yes                     Continue even if an experiment is still recording
  --skip-frontend-build     Reuse frontend/dist already on this laptop
  --help                    Show this help

Examples:
  ./scripts/deploy_to_jetson.sh --host 192.168.0.211 --status
  ./scripts/deploy_to_jetson.sh --host 192.168.0.211 --stop
  ./scripts/deploy_to_jetson.sh --host 192.168.0.211 --yes
  ./scripts/deploy_to_jetson.sh --host 192.168.0.211 --start
  ./scripts/deploy_to_jetson.sh --host 192.168.0.211 --rollback
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      REMOTE_HOST="${2:-}"
      shift 2
      ;;
    --user)
      REMOTE_USER="${2:-}"
      shift 2
      ;;
    --port)
      REMOTE_PORT="${2:-}"
      shift 2
      ;;
    --remote-dir)
      REMOTE_PROJECT_DIR="${2:-}"
      REMOTE_DIR_WAS_SET="true"
      shift 2
      ;;
    --no-auto-detect)
      AUTO_DETECT_RUNTIME_DIR="false"
      shift
      ;;
    --new-board)
      NEW_BOARD="true"
      shift
      ;;
    --yes)
      ASSUME_YES="true"
      shift
      ;;
    --skip-frontend-build)
      SKIP_FRONTEND_BUILD="true"
      shift
      ;;
    --status)
      ACTION="status"
      shift
      ;;
    --stop)
      ACTION="stop"
      shift
      ;;
    --start)
      ACTION="start"
      shift
      ;;
    --rollback)
      ACTION="rollback"
      shift
      ;;
    --logs)
      ACTION="logs"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "[deploy] Unknown argument: $1"
      usage
      exit 1
      ;;
  esac
done

if [[ -z "${REMOTE_HOST}" ]]; then
  echo "[deploy] The Jetson IP is missing. Example: --host 192.168.0.211"
  usage
  exit 1
fi

case "${REMOTE_PROJECT_DIR}" in
  *\'*)
    echo "[deploy] The remote folder path contains a single quote. Choose another path."
    exit 1
    ;;
esac

SSH_TARGET="${REMOTE_USER}@${REMOTE_HOST}"
SSH_OPTS=(-p "${REMOTE_PORT}" -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15)
SCP_OPTS=(-P "${REMOTE_PORT}" -o BatchMode=yes -o ConnectTimeout=10)

if [[ "${NEW_BOARD}" == "true" ]]; then
  echo "[deploy] Forgetting the old SSH fingerprint for ${REMOTE_HOST}."
  echo "[deploy] Do this only when you know this IP is the Jetson in front of you."
  ssh-keygen -R "${REMOTE_HOST}" >/dev/null 2>&1 || true
  ssh-keygen -R "[${REMOTE_HOST}]:${REMOTE_PORT}" >/dev/null 2>&1 || true
  SSH_OPTS+=(-o StrictHostKeyChecking=accept-new)
  SCP_OPTS+=(-o StrictHostKeyChecking=accept-new)
else
  SSH_OPTS+=(-o StrictHostKeyChecking=yes)
  SCP_OPTS+=(-o StrictHostKeyChecking=yes)
fi

explain_ssh_failure() {
  local output="$1"
  if printf '%s\n' "${output}" | grep -q "REMOTE HOST IDENTIFICATION HAS CHANGED"; then
    echo "[deploy] This IP used to be a different Jetson. The laptop refused the connection on purpose."
    echo "[deploy] If the board was replaced, run the same command again and add --new-board."
    return
  fi
  if printf '%s\n' "${output}" | grep -q "Host key verification failed"; then
    echo "[deploy] The laptop does not trust this Jetson's fingerprint yet."
    echo "[deploy] If this is a new board, run the same command again and add --new-board."
    return
  fi
  if printf '%s\n' "${output}" | grep -q "Permission denied"; then
    echo "[deploy] The Jetson is reachable, but it refused the login for user '${REMOTE_USER}'."
    echo "[deploy] This laptop's SSH key is not installed on that board."
    echo "[deploy] Do not keep retrying. Ask the person who prepared the board to add this laptop's key."
    return
  fi
  if printf '%s\n' "${output}" | grep -Eq "Connection refused|Connection timed out|No route to host|Operation timed out"; then
    echo "[deploy] The laptop cannot open SSH to ${REMOTE_HOST} port ${REMOTE_PORT}."
    echo "[deploy] Check the IP, the cable, and that the Jetson is powered on."
    return
  fi
  echo "[deploy] SSH failed. The message from SSH is above."
}

require_ssh() {
  local output
  set +e
  output="$(ssh "${SSH_OPTS[@]}" "${SSH_TARGET}" "echo ssh_ok" 2>&1)"
  local code=$?
  set -e
  if [[ ${code} -ne 0 ]]; then
    printf '%s\n' "${output}"
    explain_ssh_failure "${output}"
    exit 1
  fi
}

detect_runtime_dir() {
  if [[ "${AUTO_DETECT_RUNTIME_DIR}" != "true" ]]; then
    return
  fi
  local detected
  detected="$(ssh "${SSH_OPTS[@]}" "${SSH_TARGET}" "python3 - <<'PY'
import json
import subprocess
try:
    out = subprocess.check_output(
        ['docker', 'inspect', 'jetson-nano-backend', '--format', '{{json .Mounts}}'],
        stderr=subprocess.DEVNULL,
    ).decode().strip()
    mounts = json.loads(out) if out else []
    for mount in mounts:
        if mount.get('Destination') == '/app' and mount.get('Type') == 'bind':
            source = str(mount.get('Source') or '')
            if source.endswith('/backend'):
                print(source[:-len('/backend')])
            else:
                print(source)
            raise SystemExit(0)
except Exception:
    pass
PY" 2>/dev/null || true)"
  detected="$(printf '%s\n' "${detected}" | tr -d '\r' | awk 'NF{print; exit}')"
  if [[ -n "${detected}" ]]; then
    if [[ "${detected}" != "${REMOTE_PROJECT_DIR}" ]]; then
      echo "[deploy] The running app reads this folder:"
      echo "[deploy]   ${detected}"
      echo "[deploy] Files will go there. A copy in another folder would not change the running app."
    fi
    REMOTE_PROJECT_DIR="${detected}"
    return
  fi
  if [[ "${ACTION}" == "deploy" || "${ACTION}" == "rollback" ]]; then
    if [[ "${REMOTE_DIR_WAS_SET}" == "true" ]]; then
      echo "[deploy] Could not read the live folder from Docker. Using the folder you passed:"
      echo "[deploy]   ${REMOTE_PROJECT_DIR}"
      return
    fi
    echo "[deploy] Could not find the backend container, so the live code folder is unknown."
    echo "[deploy] Refusing to guess /home/saurabh/POC_Project_1. That guess has updated the wrong copy before."
    echo "[deploy] Run --status. If the container is missing, use the recovery command in the handbook."
    echo "[deploy] If you already know the real folder, pass --remote-dir with that full path."
    exit 1
  fi
}

print_local_branch() {
  if ! command -v git >/dev/null 2>&1 || ! git -C "${PROJECT_DIR}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "[deploy] This folder is not a git checkout. The files here will be sent as they are."
    return
  fi
  local branch dirty
  branch="$(git -C "${PROJECT_DIR}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
  echo "[deploy] Laptop branch: ${branch}"
  dirty="$(git -C "${PROJECT_DIR}" status --short || true)"
  if [[ -n "${dirty}" ]]; then
    echo "[deploy] These local edits are included. They do not need a commit first:"
    printf '%s\n' "${dirty}" | head -n 40 || true
  else
    echo "[deploy] Working tree is clean. The committed files on this branch will be sent."
  fi
}

build_frontend() {
  if [[ "${SKIP_FRONTEND_BUILD}" == "true" ]]; then
    if [[ ! -d "${PROJECT_DIR}/frontend/dist" ]]; then
      echo "[deploy] frontend/dist is missing, so --skip-frontend-build cannot be used."
      exit 1
    fi
    echo "[deploy] Reusing the existing frontend/dist build."
    return
  fi
  if ! command -v npm >/dev/null 2>&1; then
    echo "[deploy] npm is not installed on this laptop, so the page cannot be built."
    exit 1
  fi
  if [[ ! -d "${PROJECT_DIR}/frontend/node_modules" ]]; then
    echo "[deploy] frontend/node_modules is missing. From the frontend folder run: npm install"
    echo "[deploy] That step needs internet once. After it succeeds, run this deploy again."
    exit 1
  fi
  echo "[deploy] Building the dashboard page from the current files..."
  (cd "${PROJECT_DIR}/frontend" && npm run build)
}

warn_if_recording() {
  local body
  body="$(curl -s --connect-timeout 3 --max-time 8 "http://${REMOTE_HOST}/api/experiments/active" || true)"
  if printf '%s' "${body}" | grep -Eq '"active"[[:space:]]*:[[:space:]]*true'; then
    echo "[deploy] An experiment is still recording on this Jetson."
    echo "[deploy] Restarting the backend ends that run and closes the video file."
    if [[ "${ASSUME_YES}" != "true" ]]; then
      echo "[deploy] Stop the run from the dashboard, or run this command again with --yes."
      exit 1
    fi
    echo "[deploy] Continuing because --yes was given."
  fi
}

run_remote() {
  ssh "${SSH_OPTS[@]}" "${SSH_TARGET}" \
    "ACTION='${ACTION}' REMOTE_PROJECT_DIR='${REMOTE_PROJECT_DIR}' REMOTE_TMP_DIR='${REMOTE_TMP_DIR}' bash -s" <<'EOF'
set -euo pipefail

say() { printf '%s\n' "[jetson] $*"; }

docker_ok() {
  if docker info >/dev/null 2>&1; then
    return 0
  fi
  say "Docker did not accept commands for this user."
  say "On the Jetson, an administrator should run: sudo usermod -aG docker ${USER}"
  say "Then log out and back in. Do not prefix these updates with sudo docker rm."
  exit 1
}

container_exists() {
  docker ps -a --format '{{.Names}}' | awk -v name="$1" '$0==name{found=1} END{exit found?0:1}'
}

container_running() {
  docker ps --format '{{.Names}}' | awk -v name="$1" '$0==name{found=1} END{exit found?0:1}'
}

print_status() {
  say "Project folder: ${REMOTE_PROJECT_DIR}"
  if [[ -f "${REMOTE_PROJECT_DIR}/docker-compose.yml" ]]; then
    say "docker-compose.yml: present"
  else
    say "docker-compose.yml: NOT in that folder"
  fi
  echo "[jetson] Containers:"
  docker ps -a --filter name=jetson-nano-backend --filter name=jetson-nano-frontend \
    --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  if [[ -d "${REMOTE_PROJECT_DIR}/.field_deploy_backup/backend_app" ]]; then
    say "A rollback copy of the backend is saved."
  else
    say "No rollback copy is saved yet."
  fi
}

stop_app() {
  local stopped="false"
  if container_exists jetson-nano-frontend; then
    say "Stopping the page container. The container is kept."
    docker stop jetson-nano-frontend >/dev/null
    stopped="true"
  else
    say "Page container jetson-nano-frontend is not installed."
  fi
  if container_exists jetson-nano-backend; then
    say "Stopping the backend container. The container is kept."
    docker stop jetson-nano-backend >/dev/null
    stopped="true"
  else
    say "Backend container jetson-nano-backend is not installed."
  fi
  if [[ "${stopped}" != "true" ]]; then
    say "Nothing was stopped. Recreate is a separate recovery, not this command."
    exit 1
  fi
  say "Stopped. The browser page will not open until you start the app again."
}

start_app() {
  local missing="false"
  if container_exists jetson-nano-backend; then
    say "Starting the backend."
    docker start jetson-nano-backend >/dev/null
  else
    say "Backend container is missing, so it cannot be started."
    missing="true"
  fi
  if container_exists jetson-nano-frontend; then
    say "Starting the page."
    docker start jetson-nano-frontend >/dev/null
  else
    say "Page container is missing, so it cannot be started."
    missing="true"
  fi
  if [[ "${missing}" == "true" ]]; then
    say "Do not run systemctl stop or docker rm."
    say "Recovery, on the Jetson, from the project folder printed above:"
    say "  ./scripts/run_backend_with_nvidia_runtime.sh"
    say "That recovery removes and recreates the backend. Use it only when the container is missing."
    exit 1
  fi
}

save_rollback() {
  local backup="${REMOTE_PROJECT_DIR}/.field_deploy_backup"
  rm -rf "${backup}"
  mkdir -p "${backup}"
  if [[ -d "${REMOTE_PROJECT_DIR}/backend/app" ]]; then
    mkdir -p "${backup}/backend_app"
    cp -a "${REMOTE_PROJECT_DIR}/backend/app/." "${backup}/backend_app/"
    say "Saved the current backend for rollback."
  else
    say "No current backend/app folder was found to save."
  fi
  if container_exists jetson-nano-frontend; then
    mkdir -p "${backup}/frontend_html"
    docker cp jetson-nano-frontend:/usr/share/nginx/html/. "${backup}/frontend_html/"
    say "Saved the current page files for rollback."
  else
    say "Page container is missing, so the current page was not saved."
  fi
}

apply_artifacts() {
  if [[ ! -d "${REMOTE_PROJECT_DIR}" ]]; then
    say "Project folder does not exist: ${REMOTE_PROJECT_DIR}"
    exit 1
  fi
  if [[ ! -f "${REMOTE_TMP_DIR}/backend_app.tgz" || ! -f "${REMOTE_TMP_DIR}/frontend_dist.tgz" ]]; then
    say "The uploaded files are missing in ${REMOTE_TMP_DIR}"
    exit 1
  fi
  if ! container_exists jetson-nano-backend || ! container_exists jetson-nano-frontend; then
    say "One of the app containers is missing. Files were not changed."
    say "Run --status. If a container is missing, use the recovery command in the handbook."
    exit 1
  fi
  save_rollback
  say "Stopping the running app before replacing files."
  docker stop jetson-nano-frontend >/dev/null || true
  docker stop jetson-nano-backend >/dev/null || true
  say "Replacing backend code."
  tar -xzf "${REMOTE_TMP_DIR}/backend_app.tgz" -C "${REMOTE_PROJECT_DIR}"
  rm -rf "${REMOTE_TMP_DIR}/frontend_dist_unpack"
  mkdir -p "${REMOTE_TMP_DIR}/frontend_dist_unpack"
  tar -xzf "${REMOTE_TMP_DIR}/frontend_dist.tgz" -C "${REMOTE_TMP_DIR}/frontend_dist_unpack"
  say "Replacing page files inside the page container."
  docker cp "${REMOTE_TMP_DIR}/frontend_dist_unpack/dist/." jetson-nano-frontend:/usr/share/nginx/html/
  say "Starting backend, then the page."
  docker start jetson-nano-backend >/dev/null
  docker start jetson-nano-frontend >/dev/null
  rm -rf "${REMOTE_TMP_DIR}"
  say "Files are in place and both containers were started."
}

restore_rollback() {
  local backup="${REMOTE_PROJECT_DIR}/.field_deploy_backup"
  if [[ ! -d "${backup}/backend_app" ]]; then
    say "There is no saved backend to restore."
    exit 1
  fi
  if ! container_exists jetson-nano-backend || ! container_exists jetson-nano-frontend; then
    say "A container is missing. Rollback was not applied."
    exit 1
  fi
  say "Stopping the app and restoring the previous files."
  docker stop jetson-nano-frontend >/dev/null || true
  docker stop jetson-nano-backend >/dev/null || true
  rm -rf "${REMOTE_PROJECT_DIR}/backend/app"
  mkdir -p "${REMOTE_PROJECT_DIR}/backend/app"
  cp -a "${backup}/backend_app/." "${REMOTE_PROJECT_DIR}/backend/app/"
  if [[ -d "${backup}/frontend_html" ]]; then
    docker cp "${backup}/frontend_html/." jetson-nano-frontend:/usr/share/nginx/html/
  else
    say "No saved page files. Backend was restored. The page was left as it is."
  fi
  docker start jetson-nano-backend >/dev/null
  docker start jetson-nano-frontend >/dev/null
  say "Previous version restored and started."
}

show_logs() {
  say "----- backend (last 80 lines) -----"
  if container_exists jetson-nano-backend; then
    docker logs --tail 80 jetson-nano-backend || true
  else
    say "Backend container does not exist."
  fi
  say "----- page (last 40 lines) -----"
  if container_exists jetson-nano-frontend; then
    docker logs --tail 40 jetson-nano-frontend || true
  else
    say "Page container does not exist."
  fi
}

docker_ok

case "${ACTION}" in
  status)
    print_status
    ;;
  stop)
    stop_app
    ;;
  start)
    start_app
    ;;
  deploy)
    apply_artifacts
    ;;
  rollback)
    restore_rollback
    ;;
  logs)
    show_logs
    ;;
  *)
    say "Unknown action: ${ACTION}"
    exit 1
    ;;
esac
EOF
}

wait_for_http() {
  local url="$1"
  local label="$2"
  local code=""
  local attempt
  for attempt in 1 2 3 4 5 6 7 8; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 3 --max-time 8 "${url}" || true)"
    if [[ "${code}" == "200" ]]; then
      echo "[deploy] ${label}: ok (${url})"
      return 0
    fi
    sleep 3
  done
  echo "[deploy] ${label}: failed, last HTTP status '${code:-none}' (${url})"
  return 1
}

echo "[deploy] Target: ${SSH_TARGET} port ${REMOTE_PORT}"
echo "[deploy] Action: ${ACTION}"
require_ssh
detect_runtime_dir

if [[ "${ACTION}" == "deploy" ]]; then
  print_local_branch
  warn_if_recording
  build_frontend
  if [[ ! -d "${PROJECT_DIR}/backend/app" ]]; then
    echo "[deploy] backend/app was not found in ${PROJECT_DIR}"
    exit 1
  fi
  LOCAL_TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/poc_deploy.XXXXXX")"
  cleanup() { rm -rf "${LOCAL_TMP_DIR}"; }
  trap cleanup EXIT
  echo "[deploy] Packing backend/app and the built page."
  COPYFILE_DISABLE=1 tar -czf "${LOCAL_TMP_DIR}/backend_app.tgz" -C "${PROJECT_DIR}" backend/app
  COPYFILE_DISABLE=1 tar -czf "${LOCAL_TMP_DIR}/frontend_dist.tgz" -C "${PROJECT_DIR}/frontend" dist
  echo "[deploy] Uploading to ${SSH_TARGET}"
  ssh "${SSH_OPTS[@]}" "${SSH_TARGET}" "mkdir -p '${REMOTE_TMP_DIR}'"
  scp "${SCP_OPTS[@]}" "${LOCAL_TMP_DIR}/backend_app.tgz" "${SSH_TARGET}:${REMOTE_TMP_DIR}/backend_app.tgz"
  scp "${SCP_OPTS[@]}" "${LOCAL_TMP_DIR}/frontend_dist.tgz" "${SSH_TARGET}:${REMOTE_TMP_DIR}/frontend_dist.tgz"
fi

run_remote

if [[ "${ACTION}" == "logs" ]]; then
  exit 0
fi

if [[ "${ACTION}" == "status" ]]; then
  page_code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 3 --max-time 8 "http://${REMOTE_HOST}/" || true)"
  api_code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 3 --max-time 8 "http://${REMOTE_HOST}/api/experiments/active" || true)"
  echo "[deploy] From this laptop, page HTTP ${page_code:-none}, backend HTTP ${api_code:-none}."
  echo "[deploy] Open http://${REMOTE_HOST}/ when both say 200."
  exit 0
fi

if [[ "${ACTION}" == "stop" ]]; then
  sleep 2
  page_code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 3 --max-time 8 "http://${REMOTE_HOST}/" || true)"
  if [[ "${page_code}" == "200" ]]; then
    echo "[deploy] The page still answers. Stop did not finish cleanly. Run --logs."
    exit 1
  fi
  echo "[deploy] Stopped. http://${REMOTE_HOST}/ no longer answers. The containers were not deleted."
  exit 0
fi

page_ok="false"
api_ok="false"
if wait_for_http "http://${REMOTE_HOST}/" "Dashboard page"; then
  page_ok="true"
fi
if wait_for_http "http://${REMOTE_HOST}/api/experiments/active" "Backend through the page"; then
  api_ok="true"
fi

if [[ "${page_ok}" != "true" || "${api_ok}" != "true" ]]; then
  echo "[deploy] The containers were started, but the dashboard is not answering yet."
  echo "[deploy] Collecting logs."
  ACTION="logs"
  run_remote || true
  exit 1
fi

echo "[deploy] SUCCESS"
echo "[deploy] Open: http://${REMOTE_HOST}/"
echo "[deploy] Code folder on the Jetson: ${REMOTE_PROJECT_DIR}"
