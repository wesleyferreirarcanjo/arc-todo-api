import { EntityManager } from 'typeorm';
import { appError } from '../errors/app-errors';
import { canReadProject } from '../projects/project-access.service';
import { ProjectIdea, ProjectIdeaLink } from './idea.entity';

/**
 * Links something just made to an open idea the person can read, inside the caller's transaction.
 * `projectId`: the idea must be of that project. A design lives in its own project, so only `orgId` counts there.
 * Returns the idea's project, for the live event after the commit.
 */
export async function linkIdea(
  manager: EntityManager,
  userId: string,
  link: ProjectIdeaLink,
  { orgId, projectId }: { orgId: string; projectId?: string },
): Promise<string> {
  const idea = await manager.findOne(ProjectIdea, { where: { id: link.ideaId }, lock: { mode: 'pessimistic_write' } });
  const found = idea && idea.state !== 'deleted' && (projectId === undefined || idea.projectId === projectId)
    ? await manager.query(
      `SELECT 1 FROM projects p WHERE p.id=$1 AND p.organization_id=$2 AND ${canReadProject('p.id', '$3')}`,
      [idea.projectId, orgId, userId],
    )
    : [];
  if (!found.length) throw appError('IDEA_NOT_FOUND');
  if (idea!.state !== 'open') throw appError('IDEA_NOT_OPEN');
  await manager.createQueryBuilder().insert().into(ProjectIdeaLink).values(link).orIgnore().execute();
  return idea!.projectId;
}
