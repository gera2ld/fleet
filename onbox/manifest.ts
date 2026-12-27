import { hasBackup, hostsFor, service, serviceNames } from "../fleet/inv";

export type VolumeSpec = {
  svc: string;
  vol: string;
  hosts: string[];
  sqlite: string[];
  duckdb: string[];
  file: string[];
};
export type BackupManifest = { volumes: VolumeSpec[] };

export function buildManifest(): BackupManifest {
  const volumes: VolumeSpec[] = [];
  for (const svc of serviceNames()) {
    for (const [vol, spec] of Object.entries(service(svc).volumes)) {
      if (!hasBackup(svc, vol)) continue;
      volumes.push({
        svc,
        vol,
        hosts: hostsFor(svc, []),
        sqlite: [...spec.backup.sqlite],
        duckdb: [...spec.backup.duckdb],
        file: [...spec.backup.file],
      });
    }
  }
  return { volumes };
}

export async function loadManifest(path: string): Promise<VolumeSpec[]> {
  const doc = (await Bun.file(path).json()) as { volumes?: VolumeSpec[] };
  if (!doc || !Array.isArray(doc.volumes)) throw new Error(`bad manifest: ${path}`);
  return doc.volumes;
}

export function selectVolumes(volumes: VolumeSpec[], box: string): VolumeSpec[] {
  return volumes.filter((v) => v.hosts.includes(box));
}
