import { createHash } from 'node:crypto';
import type { Project } from '../projects/project.entity';
import type { Task } from './task.entity';
import { TaskStatus } from './task.enums';

type TaskFacts = Pick<Task,
  'id' | 'projectId' | 'parentTaskId' | 'status' | 'isBug' | 'archivedInCycleId'
> & {
  originProjectId: string;
  producerTaskId: string | null;
  // Independently confirmed complete membership, including archived children.
  childIds: readonly string[];
  ownerId: string | null;
  relevant: boolean;
  // Aggregate of all activity sources. Only explicitly confirmed idle is safe.
  activity: 'idle' | 'agent' | 'job' | 'queue' | 'session' | 'generator' | 'unknown';
};

export interface EligibilitySnapshot {
  project: Pick<Project, 'id' | 'acronym'> & {
    active: boolean;
    ownerId: string | null;
    approved: boolean;
  };
  protection: {
    approved: boolean;
    projectId: string;
    roots: { 1: string; 79: string };
  } | null;
  snapshotAt: string;
  candidateIds: readonly string[];
  tasks: readonly TaskFacts[];
}

function known(id: unknown): id is string {
  return typeof id === 'string' && !!id.trim() && id === id.trim();
}

// Re-evaluate with fresh facts immediately before use. Compare versions and
// require membership in eligibleIds. Capture time and card age are not policy.
export function evaluateEligibility(snapshot: EligibilitySnapshot, transition = false) {
  const { project, protection, snapshotAt } = snapshot;
  const eligibleIds: string[] = [];
  const exclusions: { id: string; reason: string }[] = [];
  const roots = [protection?.roots?.[1], protection?.roots?.[79]];
  const protectedIds = new Set(roots);
  const version = createHash('sha256');
  version.update(JSON.stringify([project.id, project.ownerId, protection?.projectId, roots]));

  function projectExclusion() {
    if (project.acronym?.trim().toLowerCase() === 'arj' || project.id === protection?.projectId)
      return 'protected';
    if (!known(project.id) || !known(project.acronym) || protection?.approved !== true ||
        !known(protection.projectId) || !roots.every(known) || protectedIds.size !== 2 ||
        !known(snapshotAt) || !Number.isFinite(Date.parse(snapshotAt)))
      return 'unresolved-scope';
    if (project.active !== true || project.approved !== true || !known(project.ownerId))
      return 'unapproved-project';
    return null;
  }

  const blocked = projectExclusion();
  const tasks = new Map<string, TaskFacts>();
  const duplicates = new Set<string>();
  const children = new Map<string, string[]>();
  if (!blocked) {
    for (const task of snapshot.tasks) {
      if (tasks.has(task.id)) duplicates.add(task.id);
      tasks.set(task.id, task);
      if (task.parentTaskId != null) {
        const ids = children.get(task.parentTaskId) ?? [];
        ids.push(task.id);
        children.set(task.parentTaskId, ids);
      }
    }
  }

  // Walk only identity links, even for producers that moved across boards.
  function protectedLineage(id: string) {
    const pending = [id];
    const seen = new Set<string>();
    while (pending.length) {
      const current = pending.pop()!;
      if (protectedIds.has(current)) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      const task = tasks.get(current);
      if (!task) continue;
      if (task.projectId === protection?.projectId || task.originProjectId === protection?.projectId) return true;
      if (task.parentTaskId) pending.push(task.parentTaskId);
      if (task.producerTaskId) pending.push(task.producerTaskId);
    }
    return false;
  }

  function checkFamily(id: string) {
    if (protectedLineage(id)) return 'protected';
    const root = tasks.get(id);
    if (!known(id) || !root || duplicates.has(id)) return 'incomplete-family';
    if (root.parentTaskId !== null) return 'subtask';
    const members = (children.get(id) ?? []).sort();
    if (!Array.isArray(root.childIds) || root.childIds.length !== members.length ||
        new Set(root.childIds).size !== members.length ||
        !root.childIds.every(child => tasks.get(child)?.parentTaskId === id)) return 'incomplete-family';
    if (members.some(protectedLineage)) return 'protected';

    for (const member of [id, ...members]) {
      const task = tasks.get(member)!;
      if (!known(member) || duplicates.has(member) || (member !== id &&
        (task.childIds?.length !== 0 || children.has(member)))) return 'incomplete-family';
      if (!known(task.originProjectId) || task.producerTaskId === undefined) return 'unresolved-scope';
      if (task.producerTaskId !== null) return 'generated';
      if (task.projectId !== project.id) return 'mixed-family';
      if (!known(task.ownerId)) return 'unknown-owner';
      if (task.relevant !== true) return 'not-relevant';
      if (task.archivedInCycleId !== null) return 'archived';
      if (task.status !== TaskStatus.TODO && task.status !== TaskStatus.DEV_TEST &&
          !(transition && (member === id ? task.status === TaskStatus.QA_TEST : task.status === TaskStatus.DONE)))
        return 'status';
      if (task.isBug !== false) return 'bug';
      if (task.activity !== 'idle') return 'activity';
      version.update(JSON.stringify([member, task.parentTaskId, task.originProjectId, task.ownerId, task.status]));
    }
    return null;
  }

  for (const id of [...new Set(snapshot.candidateIds)].sort()) {
    const reason = blocked ?? checkFamily(id);
    if (reason) exclusions.push({ id, reason });
    else eligibleIds.push(id);
  }
  version.update(JSON.stringify([eligibleIds, exclusions]));
  const inclusions = eligibleIds.map(id => ({ id, reason: 'approved-relevant-idle-family' }));
  return { eligibleIds, inclusions, exclusions, version: version.digest('hex') };
}
