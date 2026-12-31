#!/usr/bin/env bash
set -euo pipefail
# Production deploy (PM2 on the host). Install as the CI key's forced command;
# never eval the SSH command. The release bundle arrives on stdin.
if [[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  release_sha="${BASH_REMATCH[1]}"
else
  echo "Only a SHA-addressed deployment is permitted" >&2; exit 1
fi
export PATH="$PATH:/root/.bun/bin"
root=/var/www/eventis-releases
settings=/var/www/eventis-api/.env
backups=/root/eventis-backups
mkdir -p "$root" "$backups"
chmod 700 "$backups"
exec 9>"$root/deploy.lock"
flock -n 9 || { echo "Another deployment is running" >&2; exit 1; }
umask 077

release="$root/$release_sha"
mkdir -p "$release"
cat > "$release/source.tar.gz"
# Reject absolute paths, traversal and links before extracting a CI artifact.
python3 - "$release/source.tar.gz" "$release" <<'PYTHON'
import sys,tarfile
from pathlib import PurePosixPath
with tarfile.open(sys.argv[1]) as archive:
 for item in archive.getmembers():
  path=PurePosixPath(item.name)
  if path.is_absolute() or '..' in path.parts or item.issym() or item.islnk():
   raise RuntimeError('Unsafe release archive')
 archive.extractall(sys.argv[2],filter='data')
PYTHON

app="$release/app"
cd "$app"
bun install
# The app gets its settings from Prisma, which only loads a .env that was
# there when the client was generated, so link it before building.
ln -sfn "$settings" "$app/.env"
bun run build

database_url=$(grep -E '^DATABASE_URL=' "$settings" | cut -d= -f2- | tr -d "\"'")
pg_dump -Fc "${database_url%%\?*}" > "$backups/$release_sha.dump"
node node_modules/prisma/build/index.js migrate deploy

previous=$(pm2 jlist | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8").replace(/^[^\[]*/,"")).find(p=>p.name==="eventis-api").pm2_env.pm_cwd')
# The worker is restarted only where someone has already chosen to run it.
worker=no
if pm2 describe eventis-worker >/dev/null 2>&1; then worker=yes; fi

start() { # $1 = application directory
  pm2 delete eventis-api >/dev/null 2>&1 || true
  pm2 start dist/main.js --name eventis-api --cwd "$1" >/dev/null
  if [ "$worker" = yes ]; then
    pm2 delete eventis-worker >/dev/null 2>&1 || true
    pm2 start dist/worker.js --name eventis-worker --cwd "$1" >/dev/null
  fi
}

port=$(grep -E '^PORT=' "$settings" | cut -d= -f2- | tr -d "\"'" || true)
start "$app"
for _ in $(seq 1 30); do
  sleep 2
  if curl -fsS "http://127.0.0.1:${port:-3000}/readyz" >/dev/null; then
    pm2 save >/dev/null
    printf '%s\n' "$release_sha" > "$root/current-release"
    # Keep the five newest releases.
    ls -1dt "$root"/*/ | tail -n +6 | xargs -r rm -rf
    echo "Deployment healthy: $release_sha"; exit 0
  fi
done
# Restore the previous application; database migrations are never rolled back.
start "$previous"
pm2 save >/dev/null
echo "Deployment failed; restored the application in $previous" >&2
exit 1
