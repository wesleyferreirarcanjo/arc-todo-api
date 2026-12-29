
import { presentationKeys } from '../design/design-presentation.util';

export interface ProjectObjectRef {
  objectKey: string;
  bucket: string;
}

interface QueryLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(sql: string, params?: unknown[]): Promise<any>;
}

interface StorageLike {
  getBucket(): string;
  deleteObject(objectKey: string, bucket?: string): Promise<void>;
}

/** Every stored object that belongs to one project: videos, task evidence, task logs, design assets, built decks. */
export async function collectProjectObjects(
  manager: QueryLike,
  projectId: string,
  defaultBucket: string,
): Promise<ProjectObjectRef[]> {
  const [videos, evidence, logs, assets, decks, generation] = await Promise.all([
    manager.query('SELECT files FROM project_videos WHERE project_id = $1', [projectId]),
    manager.query(
      `SELECT e.bucket, e.object_key FROM task_evidence e
       JOIN tasks t ON t.id = e.task_id WHERE t.project_id = $1`,
      [projectId],
    ),
    manager.query(
      `SELECT l.bucket, l.object_key FROM task_logs l
       JOIN tasks t ON t.id = l.task_id WHERE t.project_id = $1`,
      [projectId],
    ),
    manager.query(
      `SELECT a.bucket, a.object_key FROM project_design_assets a
       JOIN project_designs d ON d.id = a.design_id WHERE d.project_id = $1`,
      [projectId],
    ),
    manager.query(
      `SELECT p.id, p.design_id, p.bucket, p.built_slides FROM project_design_presentations p
       JOIN project_designs d ON d.id = p.design_id WHERE d.project_id = $1 AND p.built_at IS NOT NULL`,
      [projectId],
    ),
    manager.query(`SELECT r.bucket, r.object_key FROM generation_resources r JOIN generation_jobs j ON j.id=r.job_id
      WHERE j.project_id=$1 AND r.bucket IS NOT NULL`, [projectId]),
  ]);

  const refs: ProjectObjectRef[] = [];
  for (const row of videos as Array<{ files: Record<string, { objectKey?: string; bucket?: string }> | null }>) {
    for (const entry of Object.values(row.files ?? {})) {
      if (entry?.objectKey) {
        refs.push({ objectKey: entry.objectKey, bucket: entry.bucket ?? defaultBucket });
      }
    }
  }
  for (const row of [...evidence, ...logs, ...assets, ...generation] as Array<{ bucket: string | null; object_key: string }>) {
    refs.push({ objectKey: row.object_key, bucket: row.bucket || defaultBucket });
  }
  for (const row of decks as Array<{ id: string; design_id: string; bucket: string | null; built_slides: unknown[] | null }>) {
    for (const objectKey of presentationKeys(row.design_id, row.id, row.built_slides?.length ?? 0)) {
      refs.push({ objectKey, bucket: row.bucket || defaultBucket });
    }
  }
  return refs;
}

/** Deletes a project's objects; throws on any storage failure so the caller keeps the project. */
export async function purgeProjectObjects(
  manager: QueryLike,
  storage: StorageLike,
  projectId: string,
): Promise<void> {
  const refs = await collectProjectObjects(manager, projectId, storage.getBucket());
  await Promise.all(refs.map((ref) => storage.deleteObject(ref.objectKey, ref.bucket)));
}

if (require.main === module) {
  void (async () => {
    const rows: Record<string, unknown[]> = {
      'FROM generation_resources': [{bucket: 'b5', object_key: 'g1'}],
      'FROM project_videos': [{ files: { recording: { objectKey: 'v1', bucket: 'b2' }, thumb: { objectKey: 'v2' } } }],
      'FROM task_evidence': [{ bucket: 'b3', object_key: 'e1' }],
      'FROM task_logs': [{ bucket: null, object_key: 'l1' }],
      'FROM project_design_assets': [{ bucket: null, object_key: 'd1' }, { bucket: 'b4', object_key: 'd2' }],
      'FROM project_design_presentations': [{ id: 'k', design_id: 'd', bucket: 'b4', built_slides: [{}] }],
    };
    const queried: string[] = [];
    const manager = {
      query: async (sql: string, params: unknown[]) => {
        queried.push(String(params[0]));
        const key = Object.keys(rows).find((k) => sql.includes(k))!;
        return params[0] === 'p1' ? rows[key] : [];
      },
    };
    const refs = await collectProjectObjects(manager, 'p1', 'main');
    const got = refs.map((r) => `${r.bucket}/${r.objectKey}`).sort().join(',');
    const other = await collectProjectObjects(manager, 'p2', 'main');
    const deleted: string[] = [];
    const storage = {
      getBucket: () => 'main',
      deleteObject: async (k: string, b?: string) => { deleted.push(`${b}/${k}`); },
    };
    await purgeProjectObjects(manager, storage, 'p1');
    let threw = false;
    try {
      await purgeProjectObjects(manager, { ...storage, deleteObject: async () => { throw new Error('down'); } }, 'p1');
    } catch { threw = true; }
    const checks: Array<[string, boolean]> = [
      ['collects all sources with buckets', got === 'b2/v1,b3/e1,b4/d2,b4/designs/d/presentations/k/deck.pdf,b4/designs/d/presentations/k/slide-1.png,b5/g1,main/d1,main/l1,main/v2'],
      ['other project is empty', other.length === 0],
      ['purge deletes every ref', deleted.length === 9],
      ['storage failure rethrows', threw],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    if (failed.length) {
      console.error('project-storage-purge failed:', failed.map(([n]) => n).join(', '));
      process.exit(1);
    }
    console.log('project-storage-purge checks passed');
  })();
}
