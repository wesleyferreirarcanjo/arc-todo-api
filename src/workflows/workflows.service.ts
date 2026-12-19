import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { recordingDraft } from './import';
import { WorkflowRevisions } from './revisions';

export interface Summary {
  workflowId: string;
  revisionId: string;
  revision: number;
  publishedRevision: number | null;
  name: string;
  module: string;
  changed: string;
}

const library = (result: string) => `WITH library AS (
 SELECT w.id AS "workflowId", r.id AS "revisionId", r.revision,
 w.published_revision AS "publishedRevision",
 CAST(r.created_at AS TEXT) AS changed, r.draft->>'journey' AS name, r.draft->>'module' AS module
 FROM workflows w JOIN workflow_revisions r
 ON w.project_id=r.project_id AND w.id=r.workflow_id AND w.latest_revision=r.revision
 WHERE w.project_id=$1
 ${result === 'published' ? 'AND w.published_revision=r.revision' : result === 'draft' ? 'AND COALESCE(w.published_revision,0)<>r.revision' : ''}
 AND (lower(r.draft->>'journey') LIKE lower($2) ESCAPE '!'
 OR lower(CAST(r.draft->'steps' AS TEXT)) LIKE lower($2) ESCAPE '!'
 OR lower(CAST(r.draft->'screens' AS TEXT)) LIKE lower($2) ESCAPE '!'
 OR lower(r.draft->>'module') LIKE lower($2) ESCAPE '!')
)`;

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    private readonly revisions: WorkflowRevisions,
  ) {}

  async listWorkflows(
    projectId: string,
    query = '',
    module = '',
    cursor: string | undefined,
    limit = 50,
    userId: string,
    order = 'name',
    result = '',
  ) {
    if (
      typeof query !== 'string' ||
      typeof module !== 'string' ||
      !['name', 'recent'].includes(order) ||
      !['', 'published', 'draft'].includes(result) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new BadRequestException('Invalid workflow filters');
    const scope = JSON.stringify([projectId, query, module, order, result]);
    const recent = order === 'recent';
    const filtered = library(result);
    const args = [projectId, '%' + query.replace(/[!%_]/g, '!$&') + '%'];
    const page: (string | number)[] = [...args, module, limit + 1];
    if (cursor != null) {
      try {
        const [key, name, id] = JSON.parse(
          Buffer.from(cursor, 'base64url').toString(),
        );
        if (key !== scope || typeof name !== 'string' || !isUUID(id))
          throw new Error();
        page.push(name, id);
      } catch {
        throw new BadRequestException('Invalid workflow cursor');
      }
    }
    await this.access.assertProjectAccess(userId, projectId);
    const summaries: Summary[] = await this.db.query(
      filtered +
        `
      SELECT * FROM library WHERE ($3='' OR module=$3)
      ${cursor != null ? (recent ? 'AND (changed,"workflowId") < ($5,$6)' : 'AND (name,"workflowId") > ($5,$6)') : ''}
      ORDER BY ${recent ? 'changed DESC,"workflowId" DESC' : 'name,"workflowId"'} LIMIT $4`,
      page,
    );
    const moduleCounts: { module: string; count: number }[] =
      await this.db.query(
        filtered +
          ' SELECT module,CAST(count(*) AS INTEGER) AS count FROM library GROUP BY module ORDER BY module',
        args,
      );
    let nextCursor: string | null = null;
    if (summaries.length > limit) {
      summaries.pop();
      const last = summaries[limit - 1];
      nextCursor = Buffer.from(
        JSON.stringify([
          scope,
          recent ? last.changed : last.name,
          last.workflowId,
        ]),
      ).toString('base64url');
    }
    return { summaries, moduleCounts, nextCursor };
  }

  async importRecording(
    projectId: string,
    sourceId: string,
    revision: number,
    sanitizedWorkflowV1: unknown,
    userId: string,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    const { draftId, draft } = recordingDraft(
      projectId,
      sourceId,
      revision,
      sanitizedWorkflowV1,
    );
    try {
      await this.revisions.saveRevision(projectId, draftId, 0, draft, userId);
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const first = await this.revisions.getRevision(
        projectId,
        draftId,
        1,
        userId,
      );
      if (first.draft.provenance !== draft.provenance) throw error;
    }
    return { draftId };
  }
}
