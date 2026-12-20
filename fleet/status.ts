// Fleet-wide deployment status: manifest services against their declared scope,
// then unmanaged projects, then per-host disk usage and pending reboots. A
// running container whose registry tag has moved gets `NEW`. collectStatus
// returns the report as data; printStatus is the terminal's rendering of it
// (the dashboard renders the same JSON its own way).
import { $ } from "bun";
import { join } from "node:path";
import { parse } from "yaml";
import { existsSync } from "node:fs";
import {
  TMP_DIR,
  allHosts,
  dumpEntries,
  hasBackup,
  hostsFor,
  service,
  serviceDir,
  serviceNames,
} from "./inv";
import { execSpec } from "./remote";

type Box = {
  project: string;
  service: string; // compose service label; "" for a container with none
  state: string;
  healthy: boolean;
  img: string; // id of the image the container is actually running
  ref: string; // image ref the container was created with
  outdated: boolean;
};

export type Container = {
  service: string;
  state: string;
  healthy: boolean;
  outdated: boolean;
  ref: string;
};

// One service on one host. state: up / partial / stopped by its containers,
// none when it has no container there, unreachable when the host did not
// answer. warn: the cell contradicts the manifest — anything but in scope and
// fully up, or out of scope and absent.
export type Cell = {
  state: "unreachable" | "none" | "up" | "partial" | "stopped";
  inScope: boolean;
  healthy: boolean; // up, and every running container reports healthy
  outdated: boolean; // a running container's image is behind its registry tag
  orphans: number; // containers whose compose service left the rendered file
  warn: boolean;
  containers: Container[];
};

export type Disk = { pct: number; used: number; avail: number }; // 1K blocks
export type ProjectCount = { up: number; all: number; outdated: number };

export type StatusReport = {
  ok: boolean; // false when a host is unreachable
  at: string;
  hosts: string[];
  unreachable: string[];
  services: {
    name: string;
    scope: string[];
    cells: Record<string, Cell>;
    // What the manifest offers beyond deploys, so a UI shows only what applies.
    prepare: boolean; // has a prepare.ts
    dumps: boolean; // declares backup.dumps
    backupVolumes: string[]; // volumes with a backup set
  }[];
  // null: the host has no such mount (or did not answer — see unreachable).
  disks: { mount: string; cells: Record<string, Disk | null> }[];
  reboots: { host: string; packages: string[] }[];
  unmanaged: { project: string; cells: Record<string, ProjectCount | null> }[];
};

const container = (b: Box): Container => ({
  service: b.service,
  state: b.state,
  healthy: b.healthy,
  outdated: b.outdated,
  ref: b.ref,
});

// Orphans are counted apart: they are not part of the deployment, so they must
// neither make a half-dead service look up nor hide that it is missing.
function cellFor(boxes: Box[], inScope: boolean, orphans: Box[]): Cell {
  const containers = [...boxes, ...orphans].map(container);
  if (boxes.length === 0) {
    return {
      state: "none",
      inScope,
      healthy: false,
      outdated: false,
      orphans: orphans.length,
      warn: inScope || orphans.length > 0,
      containers,
    };
  }
  const up = boxes.filter((b) => b.state === "running");
  const state = up.length === 0 ? "stopped" : up.length < boxes.length ? "partial" : "up";
  return {
    state,
    inScope,
    healthy: state === "up" && up.every((b) => b.healthy),
    outdated: up.some((b) => b.outdated),
    orphans: orphans.length,
    warn: !(inScope && state === "up" && orphans.length === 0),
    containers,
  };
}

// The services a host's rendered compose declares, or null when there is no
// render to compare against (never rendered, or out of scope there): then
// nothing can be called an orphan. `up` renders just before deploying, so right
// after a deploy this is the config the containers were started from.
async function declaredServices(host: string, svc: string): Promise<Set<string> | null> {
  try {
    const doc = parse(await Bun.file(join(TMP_DIR, host, svc, "compose.yml")).text());
    const services = doc?.services;
    return services && typeof services === "object" ? new Set(Object.keys(services)) : null;
  } catch {
    return null;
  }
}

// Plain HTTPS with anonymous tokens, deliberately not the docker CLI, which
// resolves credentials through the keychain. A private registry rejects the
// anonymous token and comes back null, i.e. skipped.
const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export function parseRef(ref: string): { host: string; repo: string; tag: string } | null {
  if (ref.includes("@")) return null; // digest-pinned: always current by definition
  const i = ref.lastIndexOf(":");
  const hasTag = i !== -1 && !ref.slice(i + 1).includes("/");
  const path = hasTag ? ref.slice(0, i) : ref;
  const tag = hasTag ? ref.slice(i + 1) : "latest";
  const slash = path.indexOf("/");
  const first = path.slice(0, slash === -1 ? path.length : slash);
  const named =
    slash !== -1 && (first.includes(".") || first.includes(":") || first === "localhost");
  const host = named ? first : "registry-1.docker.io";
  let repo = named ? path.slice(slash + 1) : path;
  if (!named && !repo.includes("/")) repo = `library/${repo}`;
  if (tag.includes("<none>")) return null;
  return { host, repo, tag };
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  return r && r.ok ? ((await r.json().catch(() => null)) as Record<string, unknown> | null) : null;
}

// Per-host, so refs sharing a registry fetch the challenge once. null =
// anonymous OK, or unreachable (the manifest call then decides).
const challenges = new Map<string, Promise<{ realm: string; service: string } | null>>();
function challenge(host: string) {
  const hit = challenges.get(host);
  if (hit) return hit;
  const p = (async () => {
    const r = await fetch(`https://${host}/v2/`, { signal: AbortSignal.timeout(8000) }).catch(
      () => null,
    );
    if (!r || r.ok) return null;
    const www = r.headers.get("www-authenticate") ?? "";
    const realm = /realm="([^"]+)"/.exec(www)?.[1];
    return realm ? { realm, service: /service="([^"]*)"/.exec(www)?.[1] ?? "" } : null;
  })();
  challenges.set(host, p);
  return p;
}

// Every digest a host could legitimately have pulled under `ref`: the sha256 of
// the raw body (the digest itself for a single manifest, the index digest for a
// list) plus each per-platform manifest of a multiarch index. null =
// unreachable, never reported as outdated.
export async function registryDigests(ref: string): Promise<Set<string> | null> {
  const p = parseRef(ref);
  if (!p) return null;
  const headers: Record<string, string> = { Accept: MANIFEST_ACCEPT };
  const ch = await challenge(p.host);
  if (ch) {
    const url = `${ch.realm}?service=${encodeURIComponent(ch.service)}&scope=${encodeURIComponent(`repository:${p.repo}:pull`)}`;
    const tok = await fetchJson(url);
    const token = (tok?.["token"] ?? tok?.["access_token"]) as string | undefined;
    if (!token) return null;
    headers["Authorization"] = `Bearer ${token}`;
  }
  const man = await fetch(`https://${p.host}/v2/${p.repo}/manifests/${p.tag}`, {
    headers,
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!man?.ok) return null;
  const raw = await man.bytes();
  const hex = await crypto.subtle.digest("SHA-256", raw as unknown as ArrayBuffer);
  const digests = new Set([`sha256:${Buffer.from(hex).toString("hex")}`]);
  try {
    const j = JSON.parse(new TextDecoder().decode(raw));
    for (const m of j.manifests ?? []) if (typeof m.digest === "string") digests.add(m.digest);
  } catch {
    /* single manifest: the raw-hash entry is all we need */
  }
  return digests;
}

// progress: one line per phase, for the person waiting (stderr on the CLI).
export async function collectStatus(hosts: string[]): Promise<StatusReport> {
  const dbg = !!process.env.FLEET_DEBUG_STATUS;
  const t0 = performance.now();
  const progress = (s: string) =>
    console.error(`[status ${((performance.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  const verbose = (s: string) => {
    if (dbg) progress(s);
  };
  const secs = (ms: number) => (ms / 1000).toFixed(1);

  const names = allHosts(hosts);
  const svcs = serviceNames();
  // One round trip per host, and the containers name their own image instead of
  // being joined to `docker images` by ref string: a ref is only a name, so a tag
  // that moved after the container started would be credited to whatever the box
  // last pulled under it. RepoDigests stays plural after a rebuild, so match any
  // of them. `inspect` does not expand \t in --format the way `ps` does, hence
  // the pipe. Only running containers' images are resolved: only they can be
  // flagged, and a running container's image always exists while an exited one's
  // may have been pruned, which would fail the probe and lose the whole host.
  // The df tail rides the same round trip: root plus the docker dir, deduped by
  // device, as F|<mount>|<use%>|<used-1K>|<avail-1K>. The reboot marker rides
  // along too, as R|<comma-separated packages> (Debian/Ubuntu kernel postinst
  // only; a box without it simply prints nothing). The parser below matches
  // both prefixes first, so these never reach the container branch.
  const spec =
    `IDS=$(docker ps -aq --filter 'label=com.docker.compose.project') || exit 1` +
    `; R=$(docker ps -q --filter 'label=com.docker.compose.project')` +
    `; if [ -n "$R" ]; then IMGS=$(docker inspect $R --format '{{.Image}}' | sort -u)` +
    `; docker image inspect $IMGS --format 'D|{{.Id}}|{{join .RepoDigests ","}}'; fi` +
    `; if [ -n "$IDS" ]; then docker inspect $IDS --format '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.Image}}|{{.Config.Image}}'; fi` +
    `; df -P / /var/lib/docker 2>/dev/null | awk 'NR>1 && !seen[$1]++ {print "F|" $6 "|" $5 "|" $3 "|" $4}'` +
    `; if [ -e /run/reboot-required ]; then printf 'R|%s\\n' "$(tr '\\n' ',' < /run/reboot-required.pkgs 2>/dev/null)"; fi`;
  const found = new Map<string, Box[] | null>(); // host -> containers; null = unreachable
  const localDigest = new Map<string, Map<string, Set<string>>>(); // host -> image id -> digests
  const disks = new Map<string, (Disk & { mount: string })[]>(); // host -> filesystems, df order
  const reboots = new Map<string, string[]>(); // host -> packages asking for a reboot
  const tSsh = performance.now();
  progress(`checking ${names.length} hosts...`);
  await Promise.all(
    names.map(async (name) => {
      const t = performance.now();
      // .quiet(): plain $ tees the remote output to the tty.
      try {
        const out = (await $`${execSpec(name, spec)}`.quiet()).stdout.toString();
        verbose(`ssh ${name}: ${secs(performance.now() - t)}s`);
        const digests = new Map<string, Set<string>>();
        const boxes: Box[] = [];
        const hostDisks: (Disk & { mount: string })[] = [];
        for (const line of out.split("\n").filter(Boolean)) {
          const f = line.split("|");
          if (f[0] === "R") {
            reboots.set(name, [...new Set(f[1] ? f[1].split(",").filter(Boolean) : [])]);
          } else if (f[0] === "F" && f.length === 5) {
            hostDisks.push({
              mount: f[1]!,
              pct: parseInt(f[2]!, 10),
              used: Number(f[3]!),
              avail: Number(f[4]!),
            });
          } else if (f[0] === "D" && f.length === 3) {
            // Repo@digest list, where the registry set holds bare digests; empty
            // for a locally built image (nothing to compare, so it never flags).
            const set = new Set(
              f[2]!
                .split(",")
                .map((d) => d.slice(d.lastIndexOf("@") + 1))
                .filter(Boolean),
            );
            if (set.size) digests.set(f[1]!, set);
          } else if (f.length === 6) {
            const [project = "", service = "", state = "", health = "", img = "", ref = ""] = f;
            boxes.push({
              project,
              service,
              state,
              healthy: health === "healthy",
              img,
              ref,
              outdated: false,
            });
          }
        }
        localDigest.set(name, digests);
        disks.set(name, hostDisks);
        found.set(name, boxes);
      } catch {
        verbose(`ssh ${name}: FAILED ${secs(performance.now() - t)}s`);
        found.set(name, null);
      }
    }),
  );
  progress(`hosts up in ${secs(performance.now() - tSsh)}s`);

  // One registry lookup per unique ref fleet-wide, then mark the boxes whose
  // host-side digest is not among the digests that ref currently serves.
  // Failures are cached too, on a shorter TTL, so one flaky registry does not
  // cost a timeout per run.
  const CACHE_TTL_MS = 10 * 60 * 1000;
  const FAIL_TTL_MS = 60 * 1000;
  const cachePath = join(TMP_DIR, "status-cache.json");
  type CacheEntry = { t: number; d: string[] | null };
  const cache = (await Bun.file(cachePath)
    .json()
    .catch(() => ({}))) as Record<string, CacheEntry>;
  const now = Date.now();
  const fresh: Record<string, CacheEntry> = {};
  const refs = new Set<string>();
  for (const boxes of found.values())
    for (const b of boxes ?? []) if (b.state === "running" && b.ref) refs.add(b.ref);
  const remote = new Map<string, Set<string> | null>();
  let net = 0;
  const tProbes = performance.now();
  await Promise.all(
    [...refs].map(async (ref) => {
      const hit = cache[ref];
      if (hit && now - hit.t < (hit.d ? CACHE_TTL_MS : FAIL_TTL_MS)) {
        fresh[ref] = hit;
        remote.set(ref, hit.d ? new Set(hit.d) : null);
        return;
      }
      const t = performance.now();
      const d = await registryDigests(ref);
      net += 1;
      verbose(`probe ${ref}: ${d ? "ok" : "NULL"} ${secs(performance.now() - t)}s`);
      fresh[ref] = { t: now, d: d ? [...d] : null };
      remote.set(ref, d);
    }),
  );
  if (net)
    progress(`checked ${refs.size} images (${net} fresh) in ${secs(performance.now() - tProbes)}s`);
  await Bun.write(cachePath, JSON.stringify(fresh));
  for (const [name, boxes] of found) {
    const dig = localDigest.get(name);
    for (const b of boxes ?? []) {
      const mine = b.img ? dig?.get(b.img) : undefined;
      const theirs = b.ref ? remote.get(b.ref) : null;
      b.outdated = !!(mine && theirs && ![...mine].some((d) => theirs.has(d)));
    }
  }

  const unreachableCell: Cell = {
    state: "unreachable",
    inScope: false,
    healthy: false,
    outdated: false,
    orphans: 0,
    warn: true,
    containers: [],
  };
  const services: StatusReport["services"] = [];
  for (const svc of svcs) {
    const scopeList = hostsFor(svc, []);
    const scope = new Set(scopeList);
    const cells: Record<string, Cell> = {};
    for (const h of names) {
      const boxes = found.get(h);
      if (!boxes) {
        cells[h] = { ...unreachableCell, inScope: scope.has(h) };
        continue;
      }
      const mine = boxes.filter((b) => b.project === svc);
      const declared = scope.has(h) ? await declaredServices(h, svc) : null;
      const orphans = declared ? mine.filter((b) => b.service && !declared.has(b.service)) : [];
      cells[h] = cellFor(
        mine.filter((b) => !orphans.includes(b)),
        scope.has(h),
        orphans,
      );
    }
    services.push({
      name: svc,
      scope: scopeList,
      cells,
      prepare: existsSync(join(serviceDir(svc), "prepare.ts")),
      dumps: dumpEntries(svc).length > 0,
      backupVolumes: Object.keys(service(svc).volumes).filter((v) => hasBackup(svc, v)),
    });
  }

  // One row per mount seen on any host.
  const mounts = [...new Set(names.flatMap((h) => (disks.get(h) ?? []).map((d) => d.mount)))];
  const diskRows: StatusReport["disks"] = mounts.map((m) => {
    const cells: Record<string, Disk | null> = {};
    for (const h of names) {
      const d = disks.get(h)?.find((x) => x.mount === m);
      cells[h] = d ? { pct: d.pct, used: d.used, avail: d.avail } : null;
    }
    return { mount: m, cells };
  });

  // Projects running somewhere with no service.yaml (old-format stacks).
  const unknown = new Map<string, Map<string, ProjectCount>>();
  for (const name of names) {
    for (const b of found.get(name) ?? []) {
      if (svcs.includes(b.project)) continue;
      const per = unknown.get(b.project) ?? new Map<string, ProjectCount>();
      const c = per.get(name) ?? { up: 0, all: 0, outdated: 0 };
      c.all += 1;
      if (b.state === "running") {
        c.up += 1;
        if (b.outdated) c.outdated += 1;
      }
      per.set(name, c);
      unknown.set(b.project, per);
    }
  }
  const unmanaged: StatusReport["unmanaged"] = [...unknown]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([project, per]) => ({
      project,
      cells: Object.fromEntries(names.map((h) => [h, per.get(h) ?? null])),
    }));

  const unreachable = names.filter((n) => found.get(n) === null);
  return {
    ok: unreachable.length === 0,
    at: new Date().toISOString(),
    hosts: names,
    unreachable,
    services,
    disks: diskRows,
    reboots: names.flatMap((h) => {
      const packages = reboots.get(h);
      return packages ? [{ host: h, packages }] : [];
    }),
    unmanaged,
  };
}

// --- terminal rendering ---

// A cell that contradicts the manifest gets WARN; `.` is correctly absent.
const WARN = "WARN";

// Bun.color returns "" when stdout can't do ANSI, so paint degrades to plain.
const paint = (css: string, s: string) => {
  const open = Bun.color(css, "ansi") ?? "";
  return open ? `${open}${s}\x1b[0m` : s;
};

function statusCell(c: Cell): string {
  if (c.state === "unreachable") return `${paint("red", WARN)} ?`;
  const tag =
    c.orphans > 0 ? ` ${paint("red", `${c.orphans} orphan${c.orphans > 1 ? "s" : ""}`)}` : "";
  if (c.state === "none") return c.inScope ? `${paint("red", WARN)} absent${tag}` : `.${tag}`;
  const flags: string[] = [];
  if (c.healthy) flags.push(paint("green", "healthy"));
  if (c.outdated) flags.push(paint("yellow", "NEW"));
  if (!c.inScope) flags.push("off-scope");
  const cell = flags.length ? `${c.state} ${flags.join(" ")}` : c.state;
  return c.warn ? `${paint("red", WARN)} ${cell}${tag}` : cell;
}

// "62% (30GB/48GB)" — used/total, red at >=90% full, yellow at >=80%.
function diskCell(d: Disk): string {
  const fmt = (blocks: number) => {
    const gb = blocks / 1024 / 1024;
    if (gb >= 10) return `${gb.toFixed(0)}GB`;
    if (gb >= 1) return `${gb.toFixed(1)}GB`;
    return `${(blocks / 1024).toFixed(0)}MB`;
  };
  const cell = `${d.pct}% (${fmt(d.used)}/${fmt(d.used + d.avail)})`;
  if (d.pct >= 90) return paint("red", cell);
  if (d.pct >= 80) return paint("yellow", cell);
  return cell;
}

export function printStatus(r: StatusReport): void {
  const down = new Set(r.unreachable);
  // console.table renders the keys as the row-index column.
  console.table(
    Object.fromEntries(
      r.services.map((s) => [
        s.name,
        Object.fromEntries(r.hosts.map((h) => [h, statusCell(s.cells[h]!)])),
      ]),
    ),
  );

  // A host without that mount gets `.`, an unreachable one `?`.
  if (r.disks.length > 0) {
    console.log(`\ndisk:`);
    console.table(
      Object.fromEntries(
        r.disks.map((d) => [
          d.mount,
          Object.fromEntries(
            r.hosts.map((h) => {
              const c = d.cells[h];
              return [h, down.has(h) ? `${paint("red", WARN)} ?` : c ? diskCell(c) : "."];
            }),
          ),
        ]),
      ),
    );
  }

  // The packages that asked for a reboot, or plain "yes" when no .pkgs was
  // written. A line rather than a table — package names are long, and the list
  // only grows between reboots. Advisory: like a stopped container, it does not
  // change the exit code the way an unreachable host does.
  if (r.reboots.length > 0) {
    console.log(`\n${paint("yellow", "reboot needed:")}`);
    const width = Math.max(...r.reboots.map((x) => x.host.length));
    for (const { host, packages } of r.reboots) {
      const head = packages.slice(0, 4).join(", ");
      const shown = packages.length > 4 ? `${head} (+${packages.length - 4} more)` : head;
      console.log(`  ${host.padEnd(width)}  ${shown || "yes"}`);
    }
  }

  // Same host columns; cells: up / partial counts / `.`.
  if (r.unmanaged.length > 0) {
    console.log(`\nunmanaged (no service.yaml):`);
    console.table(
      Object.fromEntries(
        r.unmanaged.map((u) => [
          u.project,
          Object.fromEntries(
            r.hosts.map((h) => {
              const c = u.cells[h];
              if (!c) return [h, "."];
              const base = c.up === c.all ? "up" : c.up === 0 ? "stopped" : `${c.up}/${c.all}`;
              return [h, c.outdated > 0 ? `${base} ${paint("yellow", "NEW")}` : base];
            }),
          ),
        ]),
      ),
    );
  }
  if (r.unreachable.length > 0) {
    console.error(`\n${paint("red", `unreachable: ${r.unreachable.join(", ")}`)}`);
  }
}
