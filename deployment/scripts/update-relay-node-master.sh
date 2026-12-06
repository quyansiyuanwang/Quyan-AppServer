#!/usr/bin/env bash
# Update the existing systemd-managed standalone Relay, not the primary server.
set -euo pipefail
umask 077

readonly repository=quyansiyuanwang/Quyan-AppServer
readonly service=appserver-relay.service
readonly env_file=/etc/appserver/.env
readonly ops_dir="$HOME/appserver-relay-node-ops"
readonly health_url=http://127.0.0.1:10001/relay/proxy/v1/models

log() { printf '[relay-update] %s\n' "$*"; }
fail() { printf '[relay-update] ERROR: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'EOF'
Usage: update-relay-node-master.sh [--prepare-only]

Run as the appserver-relay.service user after the primary has deployed master.
Build and preflight master before restarting the Relay. Keep the previous release
and restore it on activation failure. The restart requires interactive sudo.
--prepare-only builds and checks the release without requesting sudo or restarting.
EOF
}

prepare_only=false
case "${1:-}" in
  '') ;;
  --prepare-only) prepare_only=true ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
(( $# <= 1 )) || fail 'Too many arguments.'

service_user=$(systemctl show "$service" -p User --value)
service_group=$(systemctl show "$service" -p Group --value)
working_dir=$(systemctl show "$service" -p WorkingDirectory --value)
[[ -n "$service_user" && "$EUID" != 0 && "$(id -un)" == "$service_user" ]] || fail "Run as the $service service user, not root."
[[ -n "$service_group" && -r "$env_file" && -d "$ops_dir" ]] || fail 'The provisioned Relay service group, configuration file or ops directory is missing.'
release_alias=${working_dir%/apps/backend}
[[ "$working_dir" == "$release_alias/apps/backend" && "$(dirname "$release_alias")" == "$HOME" && "$(basename "$release_alias")" == appserver-relay-node-release-* && -d "$working_dir" ]] || fail 'Unexpected service working directory; refusing to switch releases.'

export PATH="$ops_dir/bin:/usr/local/bin:/usr/bin:/bin"
export COREPACK_ENABLE_NETWORK=0 COREPACK_DEFAULT_TO_LATEST=0
for command in git curl jq tar gzip node pnpm bun flock sg sudo; do
  command -v "$command" >/dev/null || fail "Required command missing: $command"
done
exec 9>"$ops_dir/update-master.lock"
flock -n 9 || fail 'Another Relay update is in progress.'

# Use the same minimal service configuration without feeding .env to build commands.
service_env=(env -i "HOME=$HOME" "PATH=$PATH" "PM2_HOME=$ops_dir/pm2" "ENV_FILE_PATH=$env_file"
  COREPACK_ENABLE_NETWORK=0 COREPACK_DEFAULT_TO_LATEST=0)

github_get() {
  curl --fail --silent --show-error --retry 2 --connect-timeout 8 --max-time 120 "$@"
}

master_sha() {
  local sha
  sha=$(github_get -H 'Cache-Control: no-cache' "https://api.github.com/repos/$repository/commits/master" | jq -er '.sha') || return 1
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  printf '%s\n' "$sha"
}

preflight() (
  cd "$1/apps/backend"
  [[ "$("${service_env[@]}" node -e 'const fs = require("node:fs"); const cfg = require("dotenv").parse(fs.readFileSync(process.env.ENV_FILE_PATH)); process.stdout.write(cfg.APPSERVER_NODE_ROLE === "relay" ? "relay" : "invalid");')" == relay ]] || fail 'The production config must explicitly select the relay role.'
  # NFS permission checks must use the same primary group as the service.
  if [[ "$(id -gn)" == "$service_group" ]]; then
    "${service_env[@]}" bash scripts/deploy-bun-pm2.sh --check-only
  else
    "${service_env[@]}" sg "$service_group" -c 'exec bash scripts/deploy-bun-pm2.sh --check-only'
  fi
)

health_check() {
  systemctl is-active --quiet "$service" &&
    [[ "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' "$health_url")" == 401 ]]
}

switch_pending=false
staging=
previous=$(readlink -f -- "$release_alias")
# On first use, preserve the real directory before placing the release symlink.
if [[ ! -L "$release_alias" ]]; then
  previous="$release_alias.previous.$(date -u +%Y%m%dT%H%M%SZ).$$"
fi
link_tmp="$release_alias.next.$$"

point_at() {
  ln -s -- "$1" "$link_tmp" && mv -Tf -- "$link_tmp" "$release_alias"
}

on_exit() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [[ "$switch_pending" == true ]]; then
    log 'Activation failed; attempting to restore the previous release.'
    if sudo -n systemctl stop "$service"; then
      if [[ -L "$link_tmp" ]]; then rm -- "$link_tmp"; fi
      if { [[ -d "$previous" ]] && point_at "$previous"; } || [[ -d "$release_alias" && ! -L "$release_alias" && ! -e "$previous" ]]; then
        if sudo -n systemctl start "$service" && health_check; then
          log 'Previous release restored and responding.'
          exit "$status"
        fi
      fi
    fi
    printf '[relay-update] Rollback did not complete. Inspect %s; previous release: %s\n' "$service" "$previous" >&2
  fi
  if [[ -n "$staging" ]]; then log "Unfinished build retained for inspection: $staging"; fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

sha=$(master_sha) || fail 'Cannot resolve GitHub master.'
release="$HOME/appserver-relay-node-release-master-$sha"
marker="$release/.relay-master-sha"
log "Target master: $sha"
if [[ -e "$release" || -L "$release" ]]; then
  [[ -d "$release" && ! -L "$release" && -f "$marker" && "$(<"$marker")" == "$sha" && -s "$release/apps/backend/dist/index.cjs" ]] || fail "Incomplete or unexpected release directory: $release (inspect and move it aside before retrying)."
  log 'Reusing the previously built release.'
else
  staging=$(mktemp -d "$HOME/.appserver-relay-build.XXXXXXXX")
  mkdir -- "$staging/source"
  log 'Downloading the GitHub commit archive.'
  github_get --output "$staging/source.tar.gz" "https://codeload.github.com/$repository/tar.gz/$sha"
  gzip -d -- "$staging/source.tar.gz"
  [[ "$(git get-tar-commit-id < "$staging/source.tar")" == "$sha" ]] || fail 'The source archive does not match the expected commit.'
  tar --extract --file "$staging/source.tar" --directory "$staging/source" --strip-components=1 --no-same-owner --no-same-permissions
  rm -- "$staging/source.tar"
  (
    cd "$staging/source"
    export PRISMA_SKIP_POSTINSTALL_GENERATE=1
    pnpm install --frozen-lockfile --prod=false
    pnpm --filter @quyan/backend run db:generate
    pnpm --filter @quyan/backend run openapi:generate
    # The current esbuild config resolves Swagger UI directly; pnpm installs it
    # transitively via swagger-ui-express. Expose the locked hoist only to the build.
    APPSERVER_BUILD_COMMIT_SHA="$sha" NODE_PATH="$PWD/node_modules/.pnpm/node_modules" pnpm --filter @quyan/backend run build:prod
  )
  [[ -s "$staging/source/apps/backend/dist/index.cjs" ]] || fail 'The backend bundle is missing.'
  printf '%s\n' "$sha" > "$staging/source/.relay-master-sha"
  mv -T -- "$staging/source" "$release"
  rmdir -- "$staging"
  staging=''
fi

log 'Checking production configuration, MySQL, Redis, NFSv4 and migration status.'
preflight "$release"
if [[ "$prepare_only" == true ]]; then
  log "Prepared $sha; service unchanged."
  exit 0
fi
if [[ "$(readlink -f -- "$release_alias")" == "$release" ]]; then
  health_check || fail 'The target is installed, but the service is not healthy; inspect systemd before restarting.'
  log 'Already running the requested release; no restart needed.'
  exit 0
fi

health_check || fail 'The existing service is not healthy; refusing to switch.'
sudo -v
[[ "$(master_sha)" == "$sha" ]] || fail 'master changed or is unreachable; rerun the updater.'
switch_pending=true
log 'Restarting the systemd-managed Relay; active requests may be interrupted.'
sudo -n systemctl stop "$service"
if [[ ! -L "$release_alias" ]]; then mv -T -- "$release_alias" "$previous"; fi
point_at "$release"
sudo -n systemctl start "$service"
health_check || fail 'The new instance did not return the expected unauthenticated 401.'
switch_pending=false
log "Updated to $sha. Previous release retained at: $previous"
