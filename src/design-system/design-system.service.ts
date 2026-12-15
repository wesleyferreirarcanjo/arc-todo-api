import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ProjectsService } from '../projects/projects.service';
import { Task } from '../tasks/task.entity';
import { CreateDesignBoardDto } from './dto/create-design-board.dto';
import { CreateDesignCommentDto } from './dto/create-design-comment.dto';
import { UpdateDesignBoardDto } from './dto/update-design-board.dto';
import { UpdateDesignCommentDto } from './dto/update-design-comment.dto';
import { UpsertDesignSystemDto } from './dto/upsert-design-system.dto';
import {
  DEFAULT_BREAKPOINTS,
  assertSlug,
  normalizeBreakpoints,
  revisionIdsToPrune,
  validateBoardKindStatus,
} from './design-system.util';
import { ProjectDesignBoardRevision } from './project-design-board-revision.entity';
import { ProjectDesignBoard } from './project-design-board.entity';
import { ProjectDesignComment } from './project-design-comment.entity';
import { ProjectDesignSystem } from './project-design-system.entity';

const PG_UNIQUE_VIOLATION = '23505';

const designOut = (d: ProjectDesignSystem) => ({
  id: d.id,
  project_id: d.projectId,
  title: d.title,
  breakpoints: d.breakpoints,
  tokens_css: d.tokensCss,
  base_css: d.baseCss,
  created_at: d.createdAt,
  updated_at: d.updatedAt,
});

const boardOut = (b: ProjectDesignBoard, withHtml: boolean) => ({
  id: b.id,
  kind: b.kind,
  name: b.name,
  slug: b.slug,
  ...(withHtml ? { html: b.html } : {}),
  sort_order: b.sortOrder,
  status: b.status,
  task_id: b.taskId,
  updated_at: b.updatedAt,
});

const commentOut = (c: ProjectDesignComment, authorName: string | null) => ({
  id: c.id,
  board_id: c.boardId,
  breakpoint: c.breakpoint,
  x_pct: c.xPct,
  y_pct: c.yPct,
  body: c.body,
  author_id: c.authorId,
  author_name: authorName,
  status: c.status,
  resolution_note: c.resolutionNote,
  resolved_by: c.resolvedBy,
  resolved_at: c.resolvedAt,
  created_at: c.createdAt,
});

@Injectable()
export class DesignSystemService {
  constructor(
    @InjectRepository(ProjectDesignSystem)
    private readonly designRepo: Repository<ProjectDesignSystem>,
    @InjectRepository(ProjectDesignBoard)
    private readonly boardRepo: Repository<ProjectDesignBoard>,
    @InjectRepository(ProjectDesignBoardRevision)
    private readonly revisionRepo: Repository<ProjectDesignBoardRevision>,
    @InjectRepository(ProjectDesignComment)
    private readonly commentRepo: Repository<ProjectDesignComment>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    private readonly dataSource: DataSource,
    private readonly projectsService: ProjectsService,
  ) {}

  /** Membership check, then the design (or 404 for board routes). */
  private async requireDesign(
    userId: string,
    orgId: string,
    projectId: string,
  ): Promise<ProjectDesignSystem> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const design = await this.designRepo.findOne({ where: { projectId } });
    if (!design) {
      throw new NotFoundException('This project has no design system yet');
    }
    return design;
  }

  private async requireBoard(
    design: ProjectDesignSystem,
    boardId: string,
  ): Promise<ProjectDesignBoard> {
    const board = await this.boardRepo.findOne({
      where: { id: boardId, designSystemId: design.id },
    });
    if (!board) throw new NotFoundException('Board not found');
    return board;
  }

  private async assertTaskInProject(taskId: string, projectId: string) {
    const task = await this.taskRepo.findOne({
      where: { id: taskId, projectId },
      select: ['id'],
    });
    if (!task) {
      throw new BadRequestException('Task must belong to this project');
    }
  }

  async get(userId: string, orgId: string, projectId: string) {
    await this.projectsService.findOne(userId, orgId, projectId);
    const design = await this.designRepo.findOne({ where: { projectId } });
    return design ? designOut(design) : null;
  }

  async upsert(
    userId: string,
    orgId: string,
    projectId: string,
    dto: UpsertDesignSystemDto,
  ) {
    const project = await this.projectsService.findOne(
      userId,
      orgId,
      projectId,
    );
    let design = await this.designRepo.findOne({ where: { projectId } });
    if (!design) {
      design = this.designRepo.create({
        projectId,
        title: project.name,
        breakpoints: DEFAULT_BREAKPOINTS,
        tokensCss: '',
        baseCss: '',
      });
    }
    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) throw new BadRequestException('Title is required');
      design.title = title;
    }
    if (dto.breakpoints !== undefined) {
      design.breakpoints = normalizeBreakpoints(dto.breakpoints);
    }
    if (dto.tokens_css !== undefined) design.tokensCss = dto.tokens_css;
    if (dto.base_css !== undefined) design.baseCss = dto.base_css;
    return designOut(await this.designRepo.save(design));
  }

  async listBoards(userId: string, orgId: string, projectId: string) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const boards = await this.boardRepo.find({
      where: { designSystemId: design.id },
      select: [
        'id',
        'kind',
        'name',
        'slug',
        'sortOrder',
        'status',
        'taskId',
        'updatedAt',
      ],
    });
    // component first, then sort_order, then name
    boards.sort(
      (a, b) =>
        (a.kind === b.kind ? 0 : a.kind === 'component' ? -1 : 1) ||
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name),
    );
    return boards.map((b) => boardOut(b, false));
  }

  async createBoard(
    userId: string,
    orgId: string,
    projectId: string,
    dto: CreateDesignBoardDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    assertSlug(dto.slug);
    const status = dto.status ?? null;
    validateBoardKindStatus(dto.kind, status);
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Name is required');
    if (dto.task_id) await this.assertTaskInProject(dto.task_id, projectId);
    try {
      const board = await this.boardRepo.save(
        this.boardRepo.create({
          designSystemId: design.id,
          kind: dto.kind,
          name,
          slug: dto.slug,
          html: dto.html ?? '',
          sortOrder: dto.sort_order ?? 0,
          status,
          taskId: dto.task_id ?? null,
        }),
      );
      return boardOut(board, true);
    } catch (err) {
      this.rethrowDuplicateSlug(err);
    }
  }

  async getBoard(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    return boardOut(await this.requireBoard(design, boardId), true);
  }

  async updateBoard(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
    dto: UpdateDesignBoardDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const board = await this.requireBoard(design, boardId);
    const previousHtml = board.html;

    if (dto.kind !== undefined) board.kind = dto.kind;
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException('Name is required');
      board.name = name;
    }
    if (dto.slug !== undefined) board.slug = assertSlug(dto.slug);
    if (dto.sort_order !== undefined) board.sortOrder = dto.sort_order;
    if (dto.status !== undefined) board.status = dto.status;
    if (dto.kind === 'component' && dto.status === undefined) {
      board.status = null;
    }
    if (dto.task_id !== undefined) {
      if (dto.task_id) await this.assertTaskInProject(dto.task_id, projectId);
      board.taskId = dto.task_id;
    }
    validateBoardKindStatus(board.kind, board.status);

    const htmlChanged = dto.html !== undefined && dto.html !== previousHtml;
    if (dto.html !== undefined) board.html = dto.html;

    try {
      const saved = htmlChanged
        ? await this.saveWithRevision(board, previousHtml, userId)
        : await this.boardRepo.save(board);
      return boardOut(saved, true);
    } catch (err) {
      this.rethrowDuplicateSlug(err);
    }
  }

  /** One transaction: keep the old html as a revision, save, prune. */
  private saveWithRevision(
    board: ProjectDesignBoard,
    previousHtml: string,
    authorId: string,
  ): Promise<ProjectDesignBoard> {
    return this.dataSource.transaction(async (manager) => {
      await manager.save(
        manager.create(ProjectDesignBoardRevision, {
          boardId: board.id,
          html: previousHtml,
          authorId,
        }),
      );
      const saved = await manager.save(board);
      const ids = (
        await manager.find(ProjectDesignBoardRevision, {
          where: { boardId: board.id },
          select: ['id'],
          order: { createdAt: 'DESC', id: 'DESC' },
        })
      ).map((r) => r.id);
      const prune = revisionIdsToPrune(ids);
      if (prune.length) await manager.delete(ProjectDesignBoardRevision, prune);
      return saved;
    });
  }

  private rethrowDuplicateSlug(err: unknown): never {
    if ((err as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
      throw new ConflictException('A board with this slug already exists');
    }
    throw err;
  }

  async removeBoard(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
  ): Promise<void> {
    const design = await this.requireDesign(userId, orgId, projectId);
    await this.boardRepo.remove(await this.requireBoard(design, boardId));
  }

  async listRevisions(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const board = await this.requireBoard(design, boardId);
    const rows = await this.revisionRepo.find({
      where: { boardId: board.id },
      select: ['id', 'authorId', 'createdAt'],
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return rows.map((r) => ({
      id: r.id,
      author_id: r.authorId,
      created_at: r.createdAt,
    }));
  }

  private async requireRevision(boardId: string, revisionId: string) {
    const revision = await this.revisionRepo.findOne({
      where: { id: revisionId, boardId },
    });
    if (!revision) throw new NotFoundException('Revision not found');
    return revision;
  }

  async getRevision(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
    revisionId: string,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const board = await this.requireBoard(design, boardId);
    const r = await this.requireRevision(board.id, revisionId);
    return {
      id: r.id,
      author_id: r.authorId,
      created_at: r.createdAt,
      html: r.html,
    };
  }

  async restoreRevision(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
    revisionId: string,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const board = await this.requireBoard(design, boardId);
    const revision = await this.requireRevision(board.id, revisionId);
    const previousHtml = board.html;
    board.html = revision.html;
    return boardOut(
      await this.saveWithRevision(board, previousHtml, userId),
      true,
    );
  }

  async listComments(
    userId: string,
    orgId: string,
    projectId: string,
    boardId?: string,
    status?: string,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (status && status !== 'open' && status !== 'resolved') {
      throw new BadRequestException('Status must be open or resolved');
    }
    const qb = this.commentRepo
      .createQueryBuilder('c')
      .innerJoin('c.board', 'b')
      .leftJoin('c.author', 'u')
      .addSelect('u.username')
      .where('b.design_system_id = :designId', { designId: design.id })
      .orderBy('c.created_at', 'ASC');
    if (boardId) qb.andWhere('c.board_id = :boardId', { boardId });
    if (status) qb.andWhere('c.status = :status', { status });
    const rows = await qb.getMany();
    return rows.map((c) => commentOut(c, c.author?.username ?? null));
  }

  async createComment(
    userId: string,
    orgId: string,
    projectId: string,
    boardId: string,
    dto: CreateDesignCommentDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const board = await this.requireBoard(design, boardId);
    if (!design.breakpoints.includes(dto.breakpoint)) {
      throw new BadRequestException(
        'Breakpoint must be one of the design system breakpoints',
      );
    }
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Comment text is required');
    const saved = await this.commentRepo.save(
      this.commentRepo.create({
        boardId: board.id,
        breakpoint: dto.breakpoint,
        xPct: dto.x_pct,
        yPct: dto.y_pct,
        body,
        authorId: userId,
      }),
    );
    return this.commentWithAuthor(saved.id);
  }

  private async commentWithAuthor(commentId: string) {
    const c = await this.commentRepo.findOneOrFail({
      where: { id: commentId },
      relations: { author: true },
    });
    return commentOut(c, c.author?.username ?? null);
  }

  async updateComment(
    userId: string,
    orgId: string,
    projectId: string,
    commentId: string,
    dto: UpdateDesignCommentDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const comment = await this.commentRepo
      .createQueryBuilder('c')
      .innerJoin('c.board', 'b')
      .where('c.id = :commentId', { commentId })
      .andWhere('b.design_system_id = :designId', { designId: design.id })
      .getOne();
    if (!comment) throw new NotFoundException('Comment not found');

    comment.status = dto.status;
    if (dto.status === 'resolved') {
      comment.resolvedBy = userId;
      comment.resolvedAt = new Date();
      if (dto.resolution_note !== undefined) {
        comment.resolutionNote = dto.resolution_note;
      }
    } else {
      // reopen keeps the resolution note
      comment.resolvedBy = null;
      comment.resolvedAt = null;
    }
    await this.commentRepo.save(comment);
    return this.commentWithAuthor(comment.id);
  }
}
