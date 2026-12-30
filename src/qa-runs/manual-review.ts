import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  Header, Param, ParseUUIDPipe, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MinioStorageService } from '../storage/minio-storage.service';
import { buildTaskEvidenceObjectKey } from '../storage/storage.utils';
import { parseQaChecklistItems } from '../tasks/task-qa-checklist.util';
import { TasksService } from '../tasks/tasks.service';
import { TaskStatus } from '../tasks/task.enums';
import { inboxRevision as revision, validReviewWorkflow } from '../tasks/task-metadata.util';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProjectAccessService } from '../projects/project-access.service';

type User = { user: { id: string } };
const steps = [
  { id: 'priority', target: 'Ao abrir a lista, qual conversa você atenderia primeiro?',
    humanDecision: 'Está claro qual conversa precisa de atenção primeiro?',
    acceptanceCriteria: 'Aprove se a prioridade ficou clara à primeira vista.',
    preparation: 'Abrir a lista com conversas fictícias.', stoppingPoint: 'Lista de conversas visível.',
    continuation: 'Avançar para a descoberta das respostas automáticas.',
    expected: ['você consegue apontar a conversa e explicar qual sinal visual ajudou na escolha.'] },
  { id: 'discovery', target: 'Tente encontrar as respostas automáticas sem ajuda.',
    humanDecision: 'Tente encontrar as respostas automáticas.',
    acceptanceCriteria: 'Aprove se conseguiu chegar sem ajuda.',
    preparation: 'Manter a caixa de entrada aberta.', stoppingPoint: 'Tela de respostas automáticas ou dificuldade para encontrá-la.',
    continuation: 'Concluir a revisão.',
    expected: ['você chega à tela certa sem precisar adivinhar. Se ficar em dúvida, registre onde se perdeu.'] },
];
export const checklist = `Use somente a demonstração isolada com conversas fictícias. Não envie mensagens nem altere configurações.
## O que verificar
- [ ] **Prioridade visual** — ${steps[0].target} Esperado: ${steps[0].expected[0]}
- [ ] **Descoberta** — ${steps[1].target} Esperado: ${steps[1].expected[0]}`;

function mediaExtension({ buffer, mimetype }: Express.Multer.File) {
  if (mimetype === 'image/png' && buffer.length > 45 && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      buffer.toString('latin1', 12, 16) === 'IHDR' && buffer.subarray(-8).toString('hex') === '49454e44ae426082') return 'png';
  if (mimetype === 'image/jpeg' && buffer.length > 32 && buffer.subarray(0, 3).toString('hex') === 'ffd8ff' &&
      buffer.subarray(-2).toString('hex') === 'ffd9') return 'jpg';
  if (mimetype === 'video/webm' && buffer.length > 64 && buffer.readUInt32BE() === 0x1a45dfa3 &&
      buffer.subarray(4, 128).includes(Buffer.from('4282847765626d', 'hex')) &&
      buffer.includes(Buffer.from('18538067', 'hex'))) return 'webm';
  throw new BadRequestException();
}

export function validateAnswer(input: Record<string, unknown>, file?: Express.Multer.File) {
  const { exercise, result, results, explanation } = input;
  if (!Array.isArray(exercise) || exercise.length !== 2 || exercise[0] !== 'priority-visible' ||
      !['discovery-visible', 'discovery-unresolved'].includes(exercise[1]) || !results || typeof results !== 'object' ||
      (explanation !== undefined && (typeof explanation !== 'string' || explanation.length > 500 || explanation.includes('\0'))))
    throw new BadRequestException();
  const { priority, discovery } = results as Record<string, unknown>;
  if (![priority, discovery].every(r => r === 'pass' || r === 'fail') ||
      (exercise[1] === 'discovery-unresolved' && discovery !== 'fail') ||
      result !== (priority === 'pass' && discovery === 'pass' ? 'pass' : 'fail'))
    throw new BadRequestException();
  const { errors = [], evidenceStep } = input;
  if (!Array.isArray(errors) || errors.length > 10 || 'evidenceId' in input || 'evidence' in input ||
      (file ? (evidenceStep !== 'priority' && evidenceStep !== 'discovery') ||
        (evidenceStep === 'priority' ? priority : discovery) !== 'fail' : evidenceStep !== undefined))
    throw new BadRequestException();
  const seen = new Set<string>();
  for (const item of errors) {
    if (!item || Object.keys(item).length !== 3 || !['priority', 'discovery'].includes(item.step) ||
        !['runtime', 'promise', 'resource', 'console', 'network'].includes(item.kind) ||
        !Number.isInteger(item.count) || item.count < 1 || item.count > 999 ||
        seen.has(item.step + ':' + item.kind)) throw new BadRequestException();
    seen.add(item.step + ':' + item.kind);
  }
  return { exercise, results: { priority, discovery }, result, ...(explanation && { explanation }), ...(errors.length && { errors }),
    ...(file && { evidenceId: randomUUID(), evidenceStep }) };
}

function allowedTasks() {
  const ids = (process.env.ARC_REVIEW_TASK_IDS?.trim() || process.env.ARC_REVIEW_TASK_ID || '')
    .split(',').map(id => id.trim());
  return ids.length <= 50 && ids.every(id => isUUID(id)) ? [...new Set(ids)] : [];
}

// Keep the scope field order stable for existing receipt hashes.
function grant(userId: string, id: string) {
  const { ARC_REVIEW_PROJECT_ID: projectId, ARC_REVIEW_ORIGIN: origin,
    ARC_REVIEW_BUILD: build, ARC_REVIEW_USER_ID: actor } = process.env;
  if (!allowedTasks().includes(id) || !projectId || !origin || !isUUID(projectId) || !isUUID(userId) ||
      actor !== userId || build !== revision || !origin.startsWith('https://') ||
      !URL.canParse(origin) || new URL(origin).origin !== origin) return;
  return { userId, taskId: id, projectId, origin, revision, workflowId: 'fictional-inbox',
    accountId: 'fictional', url: origin + '/?reviewTask=' + id, appOrigin: origin,
    appUrl: origin + '/extension/review-app/index.html', appBuild: revision };
}

@UseGuards(JwtAuthGuard)
@Controller('qa-runs/manual-review')
export class ManualReview {
  constructor(private db: DataSource, private access: ProjectAccessService, private storage: MinioStorageService,
    private tasks: TasksService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async inbox(@Req() req: User) {
    const items = [];
    for (const id of allowedTasks()) {
      if (grant(req.user.id, id)) items.push(await this.read(req, id));
    }
    return { items };
  }

  @Get(':taskId')
  @Header('Cache-Control', 'private, no-store')
  read(@Req() req: User, @Param('taskId', ParseUUIDPipe) taskId: string) {
    return this.perform(req.user.id, taskId, 'read');
  }

  @Post(':taskId')
  @Header('Cache-Control', 'private, no-store')
  launch(@Req() req: User, @Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: Record<string, unknown>) {
    return this.perform(req.user.id, taskId, 'launch', body);
  }

  @Post(':taskId/answer')
  @UseInterceptors(FileInterceptor('evidence', {
    limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16384 },
  }))
  @Header('Cache-Control', 'private, no-store')
  answer(@Req() req: User, @Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: Record<string, unknown>,
    @UploadedFile() file?: Express.Multer.File) {
    if (file) {
      if (typeof body?.answer !== 'string' || !(file.size > 0 && file.size <= this.storage.getMaxUploadBytes()))
        throw new BadRequestException();
      try { body = JSON.parse(body.answer); } catch { throw new BadRequestException(); }
    }
    return this.perform(req.user.id, taskId, 'answer', body, file);
  }

  @Post(':taskId/complete')
  @Header('Cache-Control', 'private, no-store')
  complete(@Req() req: User, @Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: Record<string, unknown>) {
    if (!body || !isUUID(body.receiptId) || typeof body.version !== 'string' || Object.keys(body).length !== 2)
      throw new BadRequestException();
    return this.perform(req.user.id, taskId, 'complete', body);
  }

  private async perform(userId: string, taskId: string, action: 'read' | 'launch' | 'answer' | 'complete',
    body?: Record<string, unknown>, file?: Express.Multer.File) {
    const scope = grant(userId, taskId);
    if (!scope) throw new ForbiddenException();
    const { projectId } = scope;
    const project = await this.access.assertProjectAccess(userId, projectId);
    const receipt = (answer: ReturnType<typeof validateAnswer>) => ({
      result: answer.result, errors: answer.errors ?? [], errorCount: answer.errors?.reduce((n, e) => n + e.count, 0) ?? 0,
      ...(answer.evidenceId && { evidenceId: answer.evidenceId, evidenceStep: answer.evidenceStep,
        evidencePath: `/organizations/${project.organizationId}/projects/${projectId}/tasks/${taskId}/evidence/${answer.evidenceId}/download` }),
    });
    let uploaded: { key: string; bucket: string } | undefined;
    const work = async (tx: EntityManager, bucket?: string) => {
      const completing = action === 'complete';
      const [snapshot] = await tx.query(`SELECT title, task_number, test_description, qa_checklist_state, updated_at,
          status, extract(epoch FROM updated_at) AS stamp,
          metadata->'reviewWorkflow' AS workflow
        FROM tasks WHERE id=$1 AND project_id=$2 AND status IN ('qa_test','done') AND parent_task_id IS NULL
        AND archived_in_cycle_id IS NULL AND NOT is_bug AND NOT metadata @> '{"reviewOnly":true}'
        FOR ${completing ? 'UPDATE' : 'SHARE'}`, [taskId, projectId]);
      const { status, stamp, ...card } = snapshot ?? {};
      const base = { userId, projectId, taskId, projectName: project.name, completed: false, canComplete: false,
        displayId: snapshot ? '#' + project.acronym.toLowerCase() + '-' + card.task_number : '',
        title: card.title ?? 'Review unavailable' };
      const state = card?.qa_checklist_state;
      const workflow: unknown = card?.workflow;
      const registered = validReviewWorkflow(workflow) && workflow.workflowId === scope.workflowId;
      const legacy = workflow == null && card?.test_description?.trim().replace(/\s+/g, ' ') === checklist.replace(/\s+/g, ' ');
      if (!snapshot || (!legacy && !registered) ||
          !state || ![state.checkedItemIds ?? [], state.buggedItemIds ?? []].every(x => Array.isArray(x) && !x.length) ||
          Object.keys(state.buggedItemNotes ?? {}).length) {
        if (action !== 'read') throw new ConflictException();
        return { ...base, status: 'needs-attention', reasonCode: 'not-eligible',
          ready: false, reason: 'Check the review task and checklist.' };
      }
      const version = createHash('sha256').update(JSON.stringify([scope, card])).digest('hex');
      const prompts = (registered ? workflow.steps : steps).map(step => ({
        ...step, target: step.humanDecision, expected: [step.acceptanceCriteria],
      }));
      const row = { ...scope, ...base, steps: prompts, version, ready: true, status: 'ready' };
      const keys = [taskId, projectId, userId, version];
      if (status === 'done' && action !== 'read') throw new ConflictException();
      if (action === 'read' || completing) {
        const done = status === 'done';
        const [saved] = await tx.query(`SELECT receipt_id AS "receiptId", answer, version
          FROM manual_review_launches WHERE task_id=$1 AND project_id=$2 AND user_id=$3
          AND ${done ? "answer->>'completedAt'=$4" : 'version=$4'} AND revision=$5
          AND receipt_id IS NOT NULL ${completing ? 'FOR UPDATE' : ''}`,
        [taskId, projectId, userId, done ? stamp : version, revision]);
        if (!saved) {
          if (completing) throw new ConflictException();
          return done ? { ...base, ready: false, status: 'needs-attention', reasonCode: 'not-eligible',
            reason: 'Review unavailable.' } : row;
        }
        const { answer } = saved;
        const approved = answer.result === 'pass' && answer.results?.priority === 'pass' &&
          answer.results?.discovery === 'pass' && answer.exercise?.[0] === 'priority-visible' &&
          answer.exercise?.[1] === 'discovery-visible';
        if (completing) {
          if (body?.version !== version || body.receiptId !== saved.receiptId || !approved ||
              answer.completedAt || JSON.stringify(grant(userId, taskId)) !== JSON.stringify(scope)) throw new ConflictException();
          const [actor] = await tx.query('SELECT is_admin FROM users WHERE id=$1 FOR SHARE', [userId]);
          if (!actor || (!actor.is_admin && !(await tx.query(
            'SELECT 1 FROM project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE', [projectId, userId])).length))
            throw new ForbiddenException();
          return;
        }
        const reasonCode = done ? undefined : !approved ? 'rejected' :
          await this.tasks.reviewCompletionBlock(tx, projectId, taskId, false);
        return { ...row, version: saved.version, ready: false, completed: done, canComplete: !done && !reasonCode,
          status: done ? 'completed' : reasonCode ? 'needs-attention' : 'approved', reasonCode,
          reason: done ? 'Completed.' : reasonCode === 'open-subtasks' ? 'Finish open subtasks first.' :
            reasonCode === 'completion-guard' ? 'Verification required.' : 'Review saved.',
          receiptId: saved.receiptId, ...receipt(answer) };
      }
      if (!body || body.version !== version) throw new ConflictException();
      if (action === 'launch') {
        if (body.revision !== revision) throw new ConflictException();
        const [launch] = await tx.query(`INSERT INTO manual_review_launches
          (task_id, project_id, user_id, version, revision, launch_id) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (task_id, project_id, user_id, version) DO UPDATE
          SET launch_id=excluded.launch_id, launched_at=now() WHERE manual_review_launches.receipt_id IS NULL
          RETURNING launch_id AS "launchId"`, [...keys, revision, randomUUID()]);
        if (!launch) throw new ConflictException();
        return { ...row, ...launch };
      }
      if (!isUUID(body.launchId)) throw new BadRequestException();
      const answer = validateAnswer(body, file);
      const [saved] = await tx.query(`WITH saved AS (UPDATE manual_review_launches SET
        receipt_id=$6, answer=$7, answered_at=now() WHERE task_id=$1 AND project_id=$2 AND user_id=$3
        AND version=$4 AND launch_id=$5 AND receipt_id IS NULL AND launched_at > clock_timestamp()-interval '15 minutes'
        RETURNING receipt_id) SELECT receipt_id AS "receiptId" FROM saved`,
      [...keys, body.launchId, randomUUID(), JSON.stringify(answer)]);
      if (!saved) throw new ConflictException();
      if (file && answer.evidenceId && bucket) {
        const item = parseQaChecklistItems(card.test_description)[answer.evidenceStep === 'priority' ? 0 : 1];
        if (!item && !registered) throw new ConflictException();
        const name = 'review-' + answer.evidenceStep + '.' + mediaExtension(file);
        const key = buildTaskEvidenceObjectKey(taskId, answer.evidenceId, name);
        await tx.query(`INSERT INTO task_evidence (id,task_id,bucket,object_key,original_filename,mime_type,
          size_bytes,uploaded_by_id,checklist_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [answer.evidenceId, taskId, bucket, key, name, file.mimetype, file.size, userId, registered ? null : item!.id]);
        await this.storage.putObject(key, file.buffer, file.mimetype, bucket);
        uploaded = { key, bucket };
      }
      return { ...saved, ...receipt(answer) };
    };
    if (action === 'complete') {
      await this.tasks.update(userId, project.organizationId, projectId, taskId, { status: TaskStatus.DONE },
        async tx => {
          await work(tx);
          return async () => {
            // Use the persisted timestamp, including the database column's timezone semantics and precision.
            const [, count] = await tx.query(`UPDATE manual_review_launches r SET answer=r.answer ||
              jsonb_build_object('completedAt',extract(epoch FROM t.updated_at)::text)
              FROM tasks t WHERE r.receipt_id=$1 AND t.id=r.task_id AND t.status='done'`, [body!.receiptId]);
            if (count !== 1) throw new ConflictException();
          };
        });
      return { taskId, receiptId: body!.receiptId, completed: true };
    }
    if (!file) return this.db.transaction(work);
    try {
      return await this.storage.withR2Space(file.size, (bucket, tx) => work(tx, bucket));
    } catch (error) {
      if (uploaded) await this.storage.deleteObject(uploaded.key, uploaded.bucket);
      throw error;
    }
  }
}
