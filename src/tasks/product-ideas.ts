import { Body, ConflictException, Controller, ForbiddenException, Get, Header, NotFoundException,
  Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Conversation } from '../conversations/conversation.entity';
import { ConversationMessage } from '../conversations/conversation-message.entity';
import { ConversationMessageRole } from '../conversations/conversation-message-role.enum';
import { DesignService } from '../design/design.service';
import { Edition, gaps, prose } from '../generation/documentation.entity';
import { GenerationService } from '../generation/generation.service';
import { digest, only, requireInput } from '../generation/plan';
import { VerificationPolicy } from '../qa-runs/verification-policy';
import { TasksService } from './tasks.service';

type Request = { user: { id: string } };
type Draft = { id: string; version: string; step: number; note: string; element?: string;
  evidence?: boolean; example?: number; friction?: string };
type Promotion = { confirmed: boolean; destination: 'task' | 'discussion' | 'prototype' };

const sensitive = /https?:\/\/|bearer\s|(?:authorization|cookie|senha|password|secret|token|api[_ -]?key)\s*["']?\s*[:=]|(?:sk-|ghp_|eyJ)[\w.-]{12,}|[a-z\d_+-]{40,}/i;

@UseGuards(JwtAuthGuard)
@Controller('projects/:projectId/product-ideas/:map')
export class ProductIdeas {
  constructor(private db: DataSource, private policy: VerificationPolicy, private tasks: TasksService,
    private design: DesignService, private sources: GenerationService) {}

  private async access(tx: EntityManager, project: string, map: string, owner: string, write = false) {
    requireInput(/^[a-z0-9-]{1,63}$/.test(map));
    // Even an administrator must own the idea and hold current membership.
    const [scope] = await tx.query(`SELECT p.organization_id AS org, m.revision
      FROM projects p JOIN project_members u ON p.id=u.project_id
      JOIN project_products m ON m.project_id=p.id
      WHERE p.id=$1 AND m.map_id=$2 AND u.user_id=$3 AND lower(trim(p.acronym)) NOT IN ('','arj')
      ${write ? 'FOR UPDATE OF p FOR SHARE OF u,m' : 'FOR SHARE OF p,u,m'}`, [project,map,owner]);
    if (!scope) throw new ForbiddenException();
    const epoch = await this.policy.reviewEpoch(tx, project);
    if (!Number.isSafeInteger(epoch)) throw new ForbiddenException();
    return { ...scope, epoch };
  }

  // The isolated launcher supplies the product. Review ideas have no tour chapter.
  async saveReview(tx: EntityManager, project: string, map: string, owner: string,
    draft: { id: string; note: string; decisionId: string; runId: string; screen: string; role: string }) {
    requireInput(draft.note.trim() && !sensitive.test(draft.note));
    await this.access(tx, project, map, owner, true);
    await tx.query(`INSERT INTO product_ideas(project_id,map_id,owner_id,id,draft)
      VALUES ($1,$2,$3,$4,$5)`, [project,map,owner,draft.id,draft]);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Param('projectId', ParseUUIDPipe) project: string, @Param('map') map: string, @Req() req: Request) {
    const owner = req.user.id;
    return this.db.transaction(async tx => {
      await this.access(tx, project, map, owner);
      return tx.query(`SELECT id, draft, links FROM product_ideas
        WHERE project_id=$1 AND map_id=$2 AND owner_id=$3 ORDER BY created_at DESC`, [project,map,owner]);
    });
  }

  @Post()
  save(@Param('projectId', ParseUUIDPipe) project: string, @Param('map') map: string,
       @Req() req: Request, @Body() input: Draft) {
    only(input, ['id','version','step','note','element','evidence','example','friction']);
    const { id, note, version, step, element, evidence, example } = input;
    prose(note, 1500);
    if (input.friction !== undefined) {
      prose(input.friction, 500);
      requireInput(evidence === true && !sensitive.test(input.friction));
    }
    requireInput(isUUID(id) && Number.isInteger(step) && step >= 0 && typeof version === 'string' &&
      !sensitive.test(note) &&
      (element === undefined || typeof element === 'string' && /^(button|a|input|select|textarea|label|img|heading|section|p|div):[1-9]\d{0,4}$/.test(element)) &&
      (evidence === undefined || evidence === true) && (example === undefined || Number.isInteger(example) && example >= 0));
    const owner = req.user.id;
    return this.db.transaction(async tx => {
      const { org, revision, epoch } = await this.access(tx, project, map, owner, true);
      const edition = await tx.findOne(Edition, { where: { ownerId: owner, projectId: project, product: map },
        order: { revision: 'DESC' } });
      const chapter = edition?.chapters.find(c =>
        JSON.stringify([owner,org,project,map,revision,epoch,edition.revision,c.id]) === version);
      if (!chapter || chapter.status !== 'approved' || !chapter.verifiedAt || !chapter.steps[step] ||
          !/^(journeys|getting-started|journey-.+)$/.test(chapter.topic) ||
          gaps(chapter, await this.sources.resolveRefs(tx, owner, project, map,
            [...chapter.sourceRefs,...chapter.assetRefs])).length) throw new ConflictException('Reopen this tour');
      const features = await tx.query(`SELECT id, body FROM project_product_records WHERE project_id=$1
        AND map_id=$2 AND kind='feature' AND ('product:' || id)=ANY($3::text[])`, [project,map,chapter.sources]);
      const feature = features.length === 1 ? features[0] : undefined;
      const scenario = example !== undefined && feature?.body.evidence === 'verified'
        ? feature.body.cases?.[example] : undefined;
      requireInput(example === undefined || scenario);
      const screen = chapter.steps[step];
      const draft = { ...input, role: chapter.audience, journey: chapter.title, chapter: chapter.id,
        edition: edition!.revision, revision, feature: feature?.id, screen: screen.action,
        scenario: scenario?.label, rule: scenario?.rule_id,
        ...(evidence && { reference: screen.captureRef, result: scenario?.outcome ?? screen.result }) };
      requireInput([draft.journey, draft.screen, draft.scenario, draft.result, draft.rule]
        .every(text => !text || !sensitive.test(text)));
      const args = [project,map,owner,id];
      const [prior] = await tx.query(`SELECT draft FROM product_ideas
        WHERE project_id=$1 AND map_id=$2 AND owner_id=$3 AND id=$4`, args);
      if (prior && digest(prior.draft) !== digest(draft)) throw new ConflictException('Idea already saved');
      if (!prior) await tx.query(`INSERT INTO product_ideas(project_id,map_id,owner_id,id,draft)
        VALUES ($1,$2,$3,$4,$5)`, [...args,draft]);
      return { id };
    });
  }

  @Post(':id/promote')
  promote(@Param('projectId', ParseUUIDPipe) project: string, @Param('map') map: string,
          @Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: Promotion) {
    only(input, ['confirmed','destination']);
    const { destination } = input;
    requireInput(input.confirmed === true && ['task','discussion','prototype'].includes(destination));
    const owner = req.user.id;
    return this.db.transaction(async tx => {
      const { org } = await this.access(tx, project, map, owner, true);
      const args = [project,map,owner,id];
      const [idea] = await tx.query(`SELECT draft, links FROM product_ideas
        WHERE project_id=$1 AND map_id=$2 AND owner_id=$3 AND id=$4 FOR UPDATE`, args);
      if (!idea) throw new NotFoundException();
      const { draft, links } = idea;
      if (links[destination]) return links;
      const title = draft.note.replace(/\s+/g, ' ').trim().slice(0, 100);
      const content = draft.note + '\n\nSource: product idea ' + id;
      if (destination === 'task') {
        links.task = (await this.tasks.insertTask(tx, owner, org, project,
          { title, businessDescription: content, assigneeId: null })).saved.id;
      } else if (destination === 'prototype') {
        links.prototype = (await this.design.createPage(owner, org, project,
          { name: title + ' · Idea ' + id }, tx)).id;
      } else {
        const discussion = await tx.save(Conversation, { title, userId: owner, organizationId: org, projectId: project });
        await tx.save(ConversationMessage, { conversationId: discussion.id, role: ConversationMessageRole.USER, content });
        links.discussion = discussion.id;
      }
      await tx.query(`UPDATE product_ideas SET links=$5
        WHERE project_id=$1 AND map_id=$2 AND owner_id=$3 AND id=$4`, [...args,links]);
      return links;
    });
  }
}
