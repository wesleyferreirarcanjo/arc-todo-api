import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from '../users/user.entity';
import { DesignService } from './design.service';
import {
  CreateDesignCommentDto,
  PatchDesignCommentDto,
  ReplyDesignCommentDto,
} from './dto/design-extras.dto';
import { ProjectDesignPageComment } from './project-design-page-comment.entity';
import { ProjectDesignPage } from './project-design-page.entity';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class DesignCommentsService {
  constructor(
    @InjectRepository(ProjectDesignPageComment)
    private readonly repo: Repository<ProjectDesignPageComment>,
    @InjectRepository(ProjectDesignPage)
    private readonly pageRepo: Repository<ProjectDesignPage>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly design: DesignService,
  ) {}

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (!unique.length) return new Map();
    const users = await this.userRepo.find({
      where: { id: In(unique) },
      select: ['id', 'username'],
    });
    return new Map(users.map((u) => [u.id, u.username]));
  }

  private out(c: ProjectDesignPageComment, names: Map<string, string>) {
    return {
      id: c.id,
      page_id: c.pageId,
      board_id: c.boardId,
      x: c.x,
      y: c.y,
      parent_id: c.parentId,
      body: c.body,
      author_id: c.authorId,
      author_name: c.authorId ? (names.get(c.authorId) ?? null) : null,
      status: c.status,
      resolved_by: c.resolvedBy,
      resolved_by_name: c.resolvedBy ? (names.get(c.resolvedBy) ?? null) : null,
      resolved_at: c.resolvedAt,
      created_at: c.createdAt,
      updated_at: c.updatedAt,
    };
  }

  /** Loads a comment and proves it belongs to this project's design. */
  private async requireComment(
    userId: string,
    orgId: string,
    projectId: string,
    commentId: string,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(commentId)) throw new NotFoundException('Comment not found');
    const comment = await this.repo.findOne({ where: { id: commentId } });
    const page = comment
      ? await this.pageRepo.findOne({
          where: { id: comment.pageId, designId: design.id },
          select: ['id'],
        })
      : null;
    if (!comment || !page) throw new NotFoundException('Comment not found');
    return comment;
  }

  /** Root comments with replies[]. pageId omitted lists every page of the design. */
  async list(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string | undefined,
    status: string | undefined,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    if (status && status !== 'open' && status !== 'resolved') {
      throw new BadRequestException('status must be open or resolved.');
    }
    let pageIds: string[];
    if (pageId) {
      await this.design.requirePage(design, pageId);
      pageIds = [pageId];
    } else {
      const pages = await this.pageRepo.find({
        where: { designId: design.id },
        select: ['id'],
      });
      pageIds = pages.map((p) => p.id);
    }
    if (!pageIds.length) return [];
    const rows = await this.repo.find({
      where: { pageId: In(pageIds) },
      order: { createdAt: 'ASC' },
    });
    const names = await this.names(rows.flatMap((r) => [r.authorId, r.resolvedBy]));
    const replies = new Map<string, ReturnType<typeof this.out>[]>();
    for (const r of rows.filter((x) => x.parentId)) {
      const list = replies.get(r.parentId as string) ?? [];
      list.push(this.out(r, names));
      replies.set(r.parentId as string, list);
    }
    return rows
      .filter((r) => !r.parentId && (!status || r.status === status))
      .map((r) => ({ ...this.out(r, names), replies: replies.get(r.id) ?? [] }));
  }

  async create(
    userId: string,
    orgId: string,
    projectId: string,
    dto: CreateDesignCommentDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    await this.design.requirePage(design, dto.page_id);
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Write a comment first.');
    const saved = await this.repo.save(
      this.repo.create({
        pageId: dto.page_id,
        boardId: dto.board_id ?? null,
        x: dto.x,
        y: dto.y,
        body,
        authorId: userId,
      }),
    );
    const names = await this.names([userId]);
    return { ...this.out(saved, names), replies: [] };
  }

  async reply(
    userId: string,
    orgId: string,
    projectId: string,
    commentId: string,
    dto: ReplyDesignCommentDto,
  ) {
    const root = await this.requireComment(userId, orgId, projectId, commentId);
    if (root.parentId) {
      throw new BadRequestException('Reply to the first comment of the thread.');
    }
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Write a reply first.');
    const saved = await this.repo.save(
      this.repo.create({
        pageId: root.pageId,
        boardId: root.boardId,
        x: root.x,
        y: root.y,
        parentId: root.id,
        body,
        authorId: userId,
      }),
    );
    return this.out(saved, await this.names([userId]));
  }

  async patch(
    userId: string,
    orgId: string,
    projectId: string,
    commentId: string,
    dto: PatchDesignCommentDto,
  ) {
    const comment = await this.requireComment(userId, orgId, projectId, commentId);
    if (dto.body !== undefined) {
      if (comment.authorId !== userId) {
        throw new ForbiddenException('Only the author can edit a comment.');
      }
      const body = dto.body.trim();
      if (!body) throw new BadRequestException('A comment cannot be empty.');
      comment.body = body;
    }
    if (dto.status !== undefined) {
      if (comment.parentId) {
        throw new BadRequestException('Resolve the thread from its first comment.');
      }
      comment.status = dto.status;
      comment.resolvedBy = dto.status === 'resolved' ? userId : null;
      comment.resolvedAt = dto.status === 'resolved' ? new Date() : null;
    }
    const saved = await this.repo.save(comment);
    const names = await this.names([saved.authorId, saved.resolvedBy]);
    return this.out(saved, names);
  }
}
