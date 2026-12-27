import { $ } from "bun";

export function fail(message: string): never {
  throw new Error(message);
}

const SNAPSHOT_SNIPPET = [
  '[ -f "/v/$1" ] || { echo "fleet: missing /v/$1" >&2; exit 1; }',
  'd=$(dirname "/.fleet/$1")',
  'mkdir -p "$d"',
  'sqlite3 "/v/$1" ".backup /.fleet/$1" && chmod 0644 "/.fleet/$1"',
].join("\n");

export async function sqlite_snapshot(args: {
  volume: string;
  db: string;
  scratch: string;
  image: string;
}): Promise<string> {
  const { volume, db, scratch, image } = args;
  // source stays read-write: sqlite coordinates the WAL -shm beside the db
  const snap =
    await $`docker run --rm -v ${volume}:/v -v ${scratch}:/.fleet --entrypoint sh ${image} -c ${SNAPSHOT_SNIPPET} sh ${db}`
      .quiet()
      .nothrow();
  if (snap.exitCode !== 0) fail(`sqlite snapshot ${volume}/${db}`);
  return `/.fleet/${db}`;
}

// DuckDB lets nobody else open a database that is in use, so no tool can take an
// online copy the way sqlite's .backup does. Instead the containers on the volume
// are paused while the files are copied: the database and its .wal are then from
// the same instant, as after a crash, which DuckDB recovers from. The copy is
// opened once they run again, which merges the .wal into it and proves it reads.
//
// Runs as `sh -c <this> sh <volume> <scratch> <copy image> <duckdb image> <db>...`
// and leaves each db at /.fleet/<db> of the scratch volume. A paused service must
// never stay so: the trap resumes it on any exit, the watchdog if this shell is
// killed, and the next run if both are gone.
export const DUCKDB_SNAPSHOT = `
set -eu
vol=$1 scratch=$2 copier=$3 duckdb=$4
shift 4
paused=$(docker ps -q --filter "volume=$vol" --filter status=paused)
if [ -n "$paused" ]; then
  echo "fleet: resuming containers left paused on $vol" >&2
  docker unpause $paused >/dev/null
fi
ids=$(docker ps -q --filter "volume=$vol")
helper= watchdog=
cleanup() {
  [ -z "$ids" ] || docker unpause $ids >/dev/null 2>&1 || true
  [ -z "$watchdog" ] || kill "$watchdog" 2>/dev/null || true
  [ -z "$helper" ] || docker rm -f "$helper" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# started first, so that the pause lasts only as long as the copy
helper=$(docker run -d --rm -v "$vol:/v:ro" -v "$scratch:/.fleet" --entrypoint sleep "$copier" 600)
if [ -n "$ids" ]; then
  (sleep 90; docker unpause $ids) </dev/null >/dev/null 2>&1 &
  watchdog=$!
  docker pause $ids >/dev/null
fi
docker exec "$helper" timeout 60 sh -c '
  set -e
  for p; do
    [ -f "/v/$p" ] || { echo "fleet: missing /v/$p" >&2; exit 1; }
    mkdir -p "$(dirname "/.fleet/$p")"
    cp "/v/$p" "/.fleet/$p"
    [ ! -e "/v/$p.wal" ] || cp "/v/$p.wal" "/.fleet/$p.wal"
  done' sh "$@"
if [ -n "$ids" ]; then
  docker unpause $ids >/dev/null
  ids=
fi
for p; do
  docker run --rm -v "$scratch:/.fleet" --entrypoint /duckdb "$duckdb" -bail "/.fleet/$p" -c CHECKPOINT >/dev/null
  docker exec "$helper" sh -c '
    [ ! -e "/.fleet/$1.wal" ] || { echo "fleet: $1 still has a .wal" >&2; exit 1; }
    chmod 0644 "/.fleet/$1"' sh "$p"
done
`;

export async function duckdb_snapshot(args: {
  volume: string;
  dbs: string[];
  scratch: string;
  copyImage: string;
  image: string;
}): Promise<string[]> {
  const { volume, dbs, scratch, copyImage, image } = args;
  const snap =
    await $`sh -c ${DUCKDB_SNAPSHOT} sh ${volume} ${scratch} ${copyImage} ${image} ${dbs}`.nothrow();
  if (snap.exitCode !== 0) fail(`duckdb snapshot ${volume}: ${dbs.join(", ")}`);
  return dbs.map((db) => `/.fleet/${db}`);
}

export async function restic(args: {
  hostname: string;
  image: string;
  env: Record<string, string>;
  mounts?: string[];
  workdir?: string;
  args: string[];
}): Promise<void> {
  const { hostname, image, env, mounts = [], workdir, args: resticArgs } = args;
  const dockerMounts = mounts.flatMap((mount) => ["-v", mount]);
  const envFlags = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const workdirArgs = workdir ? ["--workdir", workdir] : [];
  const result =
    await $`docker run --rm --hostname ${hostname} ${workdirArgs} ${dockerMounts} ${envFlags} ${image} ${resticArgs}`.nothrow();
  if (result.exitCode !== 0) fail(`restic ${resticArgs[0] ?? "command"}`);
}
