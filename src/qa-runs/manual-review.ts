import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  Header, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProjectAccessService } from '../projects/project-access.service';

type User = { user: { id: string } };
const revision = 'fictional-inbox-v1';
const steps = [
  { id: 'priority', target: 'Ao abrir a lista, qual conversa você atenderia primeiro?',
    expected: ['você consegue apontar a conversa e explicar qual sinal visual ajudou na escolha.'] },
  { id: 'discovery', target: 'Tente encontrar as respostas automáticas sem ajuda.',
    expected: ['você chega à tela certa sem precisar adivinhar. Se ficar em dúvida, registre onde se perdeu.'] },
];
export const checklist = `Use somente a demonstração isolada com conversas fictícias. Não envie mensagens nem altere configurações.
## O que verificar
- [ ] **Prioridade visual** — ${steps[0].target} Esperado: ${steps[0].expected[0]}
- [ ] **Descoberta** — ${steps[1].target} Esperado: ${steps[1].expected[0]}`;

export function validateAnswer(input: Record<string, unknown>) {
  const { exercise, result, results } = input;
  if (!Array.isArray(exercise) || exercise.length !== 4 ||
      !exercise.every(x => typeof x === 'string' && x.length <= 500 && !x.includes('\0')) ||
      !['lia', 'bruno', 'cora', 'davi'].includes(exercise[0]) || !exercise[1].trim() ||
      !['found', 'lost'].includes(exercise[2]) || !results || typeof results !== 'object')
    throw new BadRequestException();
  const { priority, discovery } = results as Record<string, unknown>;
  if (![priority, discovery].every(r => r === 'pass' || r === 'fail') ||
      (exercise[2] === 'lost' ? !exercise[3].trim() || discovery !== 'fail' : exercise[3] !== '') ||
      result !== (priority === 'pass' && discovery === 'pass' ? 'pass' : 'fail'))
    throw new BadRequestException();
  return { exercise, results: { priority, discovery }, result };
}

// This grant authorizes only the embedded fictional workflow. No external navigation or task transitions.
function grant(userId: string, taskId?: string) {
  const { ARC_REVIEW_TASK_ID: id, ARC_REVIEW_PROJECT_ID: projectId, ARC_REVIEW_ORIGIN: origin,
    ARC_REVIEW_BUILD: build, ARC_REVIEW_USER_ID: actor } = process.env;
  if (!id || !projectId || !origin || !isUUID(id) || !isUUID(projectId) || !isUUID(userId) ||
      actor !== userId || taskId !== id || build !== revision || !origin.startsWith('https://') ||
      !URL.canParse(origin) || new URL(origin).origin !== origin) return;
  return { userId, taskId: id, projectId, origin, revision, workflowId: 'fictional-inbox',
    accountId: 'fictional', url: origin + '/?reviewTask=' + id, steps };
}

@UseGuards(JwtAuthGuard)
@Controller('qa-runs/manual-review')
export class ManualReview {
  constructor(private db: DataSource, private access: ProjectAccessService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async inbox(@Req() req: User) {
    const scope = grant(req.user.id, process.env.ARC_REVIEW_TASK_ID);
    if (!scope) return { items: [] };
    return { items: [await this.read(req, scope.taskId)] };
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
  @Header('Cache-Control', 'private, no-store')
  answer(@Req() req: User, @Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: Record<string, unknown>) {
    return this.perform(req.user.id, taskId, 'answer', body);
  }

  private async perform(userId: string, taskId: string, action: 'read' | 'launch' | 'answer',
    body?: Record<string, unknown>) {
    const scope = grant(userId, taskId);
    if (!scope) throw new ForbiddenException();
    const { projectId } = scope;
    const project = await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async tx => {
      const [card] = await tx.query(`SELECT title, task_number, test_description, qa_checklist_state, updated_at
        FROM tasks WHERE id=$1 AND project_id=$2 AND status='qa_test' AND parent_task_id IS NULL
        AND archived_in_cycle_id IS NULL AND NOT is_bug FOR SHARE`, [taskId, projectId]);
      const state = card?.qa_checklist_state;
      if (!card || card.test_description?.trim().replace(/\s+/g, ' ') !== checklist.replace(/\s+/g, ' ') ||
          !state || ![state.checkedItemIds ?? [], state.buggedItemIds ?? []].every(x => Array.isArray(x) && !x.length) ||
          Object.keys(state.buggedItemNotes ?? {}).length) {
        if (action !== 'read') throw new ConflictException();
        return { userId, projectId, taskId, title: card?.title ?? 'Review unavailable',
          displayId: card ? '#' + project.acronym.toLowerCase() + '-' + card.task_number : '',
          ready: false, reason: 'Check the review task and checklist.' };
      }
      const version = createHash('sha256').update(JSON.stringify([scope, card])).digest('hex');
      const row = { ...scope, version, ready: true, title: card.title,
        displayId: '#' + project.acronym.toLowerCase() + '-' + card.task_number };
      const keys = [taskId, projectId, userId, version];
      if (action === 'read') {
        const [saved] = await tx.query(`SELECT receipt_id AS "receiptId", answer->>'result' AS result
          FROM manual_review_launches WHERE task_id=$1 AND project_id=$2 AND user_id=$3 AND version=$4
          AND receipt_id IS NOT NULL`, keys);
        return saved ? { ...row, ready: false, reason: 'Review saved.', ...saved } : row;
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
      const answer = validateAnswer(body);
      const [saved] = await tx.query(`WITH saved AS (UPDATE manual_review_launches SET
        receipt_id=$6, answer=$7, answered_at=now() WHERE task_id=$1 AND project_id=$2 AND user_id=$3
        AND version=$4 AND launch_id=$5 AND receipt_id IS NULL AND launched_at > now()-interval '15 minutes'
        RETURNING receipt_id) SELECT receipt_id AS "receiptId" FROM saved`,
      [...keys, body.launchId, randomUUID(), JSON.stringify(answer)]);
      if (!saved) throw new ConflictException();
      return { ...saved, result: answer.result };
    });
  }
}
