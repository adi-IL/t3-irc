#!/usr/bin/env bash
set -euo pipefail

DEFAULT_REPO="https://github.com/adi-IL/t3-irc.git"
REPO_URL="${T3_IRC_REPO:-$DEFAULT_REPO}"
REF="${T3_IRC_REF:-}"
HOST="${T3_IRC_HOST:-127.0.0.1}"
PORT="${T3_IRC_PORT:-4100}"
SKIP_TESTS="${T3_IRC_SKIP_TESTS:-0}"
SKIP_SMOKE="${T3_IRC_SKIP_SMOKE:-0}"
INSTALL_DIR="${T3_IRC_DIR:-}"
TMP_DIR=""

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'USAGE'
Usage: install.sh [options]

Clone (or reuse) t3-IRC, install broker dependencies, run tests and an HTTP MCP
smoke test, and print copy-paste start and MCP config snippets.

Options:
  --dir <path>    Install directory (default: current checkout if run inside
                  t3-irc, otherwise $HOME/.local/share/t3-irc)
  --repo <url>    Git repository URL to clone (default: adi-IL/t3-irc)
  --ref <ref>     Git branch or tag to clone
  --host <host>   Broker bind host for printed config (default: 127.0.0.1)
  --port <port>   Broker port for printed config, 1-65535 (default: 4100)
  --skip-tests    Skip npm test
  --skip-smoke    Skip npm run smoke
  -h, --help      Show this help message

Environment equivalents:
  T3_IRC_DIR, T3_IRC_REPO, T3_IRC_REF, T3_IRC_HOST, T3_IRC_PORT,
  T3_IRC_SKIP_TESTS=1, T3_IRC_SKIP_SMOKE=1
USAGE
}

die() {
  echo "error: $*" >&2
  exit 1
}

require_arg() {
  if [[ $# -lt 2 || -z "$2" ]]; then
    echo "error: $1 requires a value" >&2
    exit 2
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      require_arg "$@"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --repo)
      require_arg "$@"
      REPO_URL="$2"
      shift 2
      ;;
    --ref)
      require_arg "$@"
      REF="$2"
      shift 2
      ;;
    --host)
      require_arg "$@"
      HOST="$2"
      shift 2
      ;;
    --port)
      require_arg "$@"
      PORT="$2"
      shift 2
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --skip-smoke)
      SKIP_SMOKE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      echo "Run with --help for usage." >&2
      exit 2
      ;;
  esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  die "invalid port '$PORT' (expected integer 1-65535)"
fi

is_t3_irc_dir() {
  local dir="$1"
  [[ -f "$dir/broker/package.json" ]] || return 1
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const pkg = JSON.parse(readFileSync(process.argv[1], "utf8"));
    process.exit(pkg.name === "t3-irc-broker" ? 0 : 1);
  ' "$dir/broker/package.json" >/dev/null 2>&1
}

check_node() {
  command -v node >/dev/null 2>&1 || die "node is required (Node.js 22.19 or newer with node:sqlite)"
  local raw_version clean_version major minor
  raw_version="$(node --version 2>/dev/null || true)"
  clean_version="${raw_version#v}"
  IFS=. read -r major minor _ <<<"$clean_version"
  if ! [[ "${major:-}" =~ ^[0-9]+$ && "${minor:-}" =~ ^[0-9]+$ ]]; then
    die "could not parse Node.js version: '$raw_version'"
  fi
  if (( major < 22 || (major == 22 && minor < 19) )); then
    die "Node.js 22.19 or newer is required (found ${raw_version})"
  fi
  node --input-type=module -e 'import("node:sqlite").then(() => process.exit(0), () => process.exit(1))' >/dev/null 2>&1 \
    || die "this Node.js build (${raw_version}) lacks built-in node:sqlite"
  command -v npm >/dev/null 2>&1 || die "npm is required"
}

check_node

# Resolve default install directory safely even when piped via `curl ... | bash`.
if [[ -z "$INSTALL_DIR" ]]; then
  source_path="${BASH_SOURCE[0]:-}"
  if [[ -n "$source_path" && -f "$source_path" ]]; then
    script_dir="$(cd "$(dirname "$source_path")" && pwd)"
    candidate_root="$(cd "$script_dir/.." && pwd)"
    if is_t3_irc_dir "$candidate_root"; then
      INSTALL_DIR="$candidate_root"
    fi
  fi
fi

if [[ -z "$INSTALL_DIR" ]]; then
  INSTALL_DIR="${HOME}/.local/share/t3-irc"
fi

if [[ -e "$INSTALL_DIR" ]]; then
  if is_t3_irc_dir "$INSTALL_DIR"; then
    echo "Using existing t3-IRC checkout: $INSTALL_DIR"
  elif [[ -d "$INSTALL_DIR" ]] && [[ -z "$(ls -A "$INSTALL_DIR")" ]]; then
    command -v git >/dev/null 2>&1 || die "git is required to clone $REPO_URL"
    echo "Cloning $REPO_URL into $INSTALL_DIR"
    if [[ -n "$REF" ]]; then
      git clone --branch "$REF" "$REPO_URL" "$INSTALL_DIR"
    else
      git clone "$REPO_URL" "$INSTALL_DIR"
    fi
  else
    die "$INSTALL_DIR exists and is not an empty directory or a t3-IRC checkout"
  fi
else
  command -v git >/dev/null 2>&1 || die "git is required to clone $REPO_URL"
  mkdir -p "$(dirname "$INSTALL_DIR")"
  echo "Cloning $REPO_URL into $INSTALL_DIR"
  if [[ -n "$REF" ]]; then
    git clone --branch "$REF" "$REPO_URL" "$INSTALL_DIR"
  else
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi
fi

INSTALL_DIR="$(cd "$INSTALL_DIR" && pwd)"
BROKER_DIR="$INSTALL_DIR/broker"
is_t3_irc_dir "$INSTALL_DIR" || die "$INSTALL_DIR does not look like a t3-IRC repository"

echo "Installing dependencies in $BROKER_DIR"
if [[ -f "$BROKER_DIR/package-lock.json" ]]; then
  (cd "$BROKER_DIR" && npm ci)
else
  (cd "$BROKER_DIR" && npm install)
fi

if [[ "$SKIP_TESTS" != "1" ]]; then
  echo "Running broker tests"
  (cd "$BROKER_DIR" && npm test)
else
  echo "Skipping broker tests (--skip-tests)"
fi

if [[ "$SKIP_SMOKE" != "1" ]]; then
  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/t3-irc-install-XXXXXX")"
  SMOKE_PORT="$(node --input-type=module -e '
    import { createServer } from "node:net";
    const s = createServer();
    s.listen(0, process.argv[1], () => {
      console.log(s.address().port);
      s.close();
    });
  ' "$HOST")"
  echo "Running HTTP MCP smoke test on http://${HOST}:${SMOKE_PORT}/mcp"
  (
    cd "$BROKER_DIR" && \
    BROKER_HOST="$HOST" \
    BROKER_PORT="$SMOKE_PORT" \
    BROKER_DB_PATH="$TMP_DIR/smoke.db" \
    npm run smoke
  )
else
  echo "Skipping HTTP MCP smoke test (--skip-smoke)"
fi

MCP_URL="http://${HOST}:${PORT}/mcp"
DETECTED_T3_URL=""
if command -v t3 >/dev/null 2>&1; then
  DETECTED_T3_URL="$(t3 mcp url 2>/dev/null || true)"
fi

if [[ -n "$DETECTED_T3_URL" ]]; then
  T3_URL_DISPLAY="$DETECTED_T3_URL"
else
  T3_URL_DISPLAY='$(t3 mcp url)'
fi

cat <<EOF

t3-IRC installed at: $INSTALL_DIR
Note: this script did not modify ~/.t3/userdata/settings.json or read any tokens.

1. Start the broker over Streamable HTTP (recommended so all threads share state):

   cd "$BROKER_DIR" && \\
     T3_MCP_URL="$T3_URL_DISPLAY" \\
     T3_TOKEN_FILE="/path/to/your/t3-token" \\
     BROKER_HOST="$HOST" \\
     BROKER_PORT="$PORT" \\
     npm start

   Quick local fallback (no token; ignores steer/queue delivery mode):

   cd "$BROKER_DIR" && \\
     T3_CLI_FALLBACK=1 \\
     BROKER_HOST="$HOST" \\
     BROKER_PORT="$PORT" \\
     npm start

2. Register t3-irc in T3 Code (Settings -> Tools, t3_mcp_server_update, or ~/.t3/userdata/settings.json):

   {
     "mcpServers": {
       "t3-irc": {
         "url": "$MCP_URL"
       }
     }
   }

3. Pi manual MCP config (T3 Code does not auto-inject MCP servers into Pi yet):
   Put the same mcpServers block in ~/.pi/agent/mcp.json (or .pi/mcp.json in a trusted project).
   For oh-my-pi, put it in ~/.omp/agent/mcp.json with "type": "http".
EOF
