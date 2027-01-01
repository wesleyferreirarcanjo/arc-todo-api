import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { parseTaskDisplayId } from '../common/utils/acronym.util';
import { canReadProject } from '../projects/project-access.service';
import {
  Folder,
  moveOrder,
  promote,
  validateParent,
} from './design-organization.util';
import {
  DesignOrganizationDto,
  DesignPageQuery,
  operands,
} from './dto/design-organization.dto';
import { matchesReview } from './design-reviewer.util';
import { ProjectDesign } from './project-design.entity';

export interface NamedFolder extends Folder {
  name: string;
  sort_order: number;
}

export interface Page {
  id: string;
  design_id: string;
  folder_id: string | null;
  kind: string;
  name: string;
  sort_order: number;
  version: number;
  created_at: Date;
  updated_at: Date;
  tag_ids: string[];
  task_ids: string[];
  open_comment_count: number;
  updated_by_agent: string | null;
  updated_task_ref: string | null;
  review_status: string;
  review_note: string | null;
  reviewed_version: number | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  /** The caller's own seen version (BR-DESIGN-18); null when never seen. */
  seen_version: number | null;
  doc?: Record<string, unknown>;
}

function requireValid(condition: unknown): asserts condition {
  if (!condition)
    throw new BadRequestException('Invalid design organization request');
}

@Injectable()
export class DesignOrganizationService {
  constructor(private readonly db: DataSource) {}

  locked<T>(
    design: ProjectDesign,
    work: (manager: EntityManager) => Promise<T>,
    tx?: EntityManager,
  ) {
    const run = async (manager: EntityManager) => {
      const rows = await manager.query(
        'SELECT id FROM project_designs WHERE id=$1 FOR UPDATE',
        [design.id],
      );
      if (!rows.length) throw new NotFoundException('Design not found');
      return work(manager);
    };
    return tx ? run(tx) : this.db.transaction(run);
  }

  private folders(
    design: ProjectDesign,
    manager: EntityManager,
  ): Promise<NamedFolder[]> {
    return manager.query(
      'SELECT id, parent_id, name, sort_order FROM project_design_folders WHERE design_id=$1 ORDER BY sort_order,id',
      [design.id],
    );
  }

  async read(design: ProjectDesign, manager = this.db.manager) {
    const folders = await this.folders(design, manager);
    const tags: { id: string; name: string; color: string }[] =
      await manager.query(
        'SELECT id, name, color FROM project_design_tags WHERE project_id=$1 ORDER BY name,id',
        [design.projectId],
      );
    return { folders, tags };
  }

  async pages(
    design: ProjectDesign,
    query: DesignPageQuery = {},
    manager = this.db.manager,
    id?: string,
    doc = false,
    userId?: string,
  ) {
    const pages: Page[] = await manager.query(
      `
      SELECT p.id, p.design_id, p.folder_id, p.name, p.kind, p.sort_order, p.version,
        p.created_at, p.updated_at, ${doc ? 'p.doc,' : ''}
        p.updated_by_agent, p.updated_task_ref, p.review_status, p.review_note, p.reviewed_version,
        (SELECT username FROM users WHERE id=p.reviewed_by) reviewed_by_name, p.reviewed_at,
        (SELECT seen_version FROM project_design_page_views WHERE page_id=p.id AND user_id=$3::uuid) seen_version,
        ARRAY(SELECT tag_id FROM project_design_page_tags WHERE page_id=p.id ORDER BY tag_id) tag_ids,
        ARRAY(SELECT task_id FROM project_design_page_tasks WHERE page_id=p.id ORDER BY task_id) task_ids,
        (SELECT count(*)::int FROM project_design_page_comments
          WHERE page_id=p.id AND parent_id IS NULL AND status='open') open_comment_count
      FROM project_design_pages p WHERE p.design_id=$1 AND ($2::uuid IS NULL OR p.id=$2)
      ORDER BY (p.kind='components') DESC, p.sort_order, p.created_at, p.id
    `,
      [design.id, id ?? null, userId ?? null],
    );
    const term = query.q?.trim().toLowerCase();
    const folders =
      term || query.folder_id ? await this.folders(design, manager) : [];
    const byId = new Map(folders.map((f) => [f.id, f]));
    return pages.filter((page) => {
      let match = !term || page.name.toLowerCase().includes(term);
      let inside = !query.folder_id;
      let parent = page.folder_id;
      while (parent && !(match && inside)) {
        const folder = byId.get(parent);
        if (!folder) break;
        match ||= !!term && folder.name.toLowerCase().includes(term);
        inside ||= parent === query.folder_id;
        parent = folder.parent_id;
      }
      return (
        match &&
        inside &&
        (!query.tag_ids?.length ||
          query.tag_ids.some((tag) => page.tag_ids.includes(tag))) &&
        (!query.task_ids?.length ||
          query.task_ids.some((task) => page.task_ids.includes(task))) &&
        (!query.updated_from ||
          page.updated_at.getTime() >= Date.parse(query.updated_from)) &&
        (!query.updated_before ||
          page.updated_at.getTime() < Date.parse(query.updated_before)) &&
        (query.has_open_comments === undefined ||
          page.open_comment_count > 0 === (query.has_open_comments === 'true')) &&
        matchesReview(page, query.review_status)
      );
    });
  }

  async pageOut(
    design: ProjectDesign,
    id: string,
    doc: boolean,
    manager = this.db.manager,
    userId?: string,
  ) {
    const [page] = await this.pages(design, {}, manager, id, doc, userId);
    if (!page) throw new NotFoundException('Page not found');
    return page;
  }

  async links(
    manager: EntityManager,
    design: ProjectDesign,
    pages: string[],
    kind: 'tag' | 'task',
    add: string[] = [],
    remove: string[] = [],
  ) {
    const ids = new Set([...add, ...remove]);
    if (!ids.size) return;
    const source = kind === 'tag' ? 'project_design_tags' : 'tasks';
    const rows = await manager.query(
      `SELECT id FROM ${source} WHERE project_id=$1 AND id=ANY($2::uuid[]) FOR SHARE`,
      [design.projectId, [...ids]],
    );
    requireValid(
      rows.length === ids.size && !add.some((id) => remove.includes(id)),
    );
    if (remove.length) {
      await manager.query(
        `DELETE FROM project_design_page_${kind}s WHERE page_id=ANY($1::uuid[]) AND ${kind}_id=ANY($2::uuid[])`,
        [pages, remove],
      );
    }
    if (add.length) {
      await manager.query(
        `INSERT INTO project_design_page_${kind}s(page_id, ${kind}_id)
         SELECT * FROM unnest($1::uuid[]) AS pages CROSS JOIN unnest($2::uuid[]) AS refs ON CONFLICT DO NOTHING`,
        [pages, add],
      );
    }
  }

  /**
   * BR-GOAL-64: a page drawn for a goal is linked to it. A subtask counts as its goal. The goal
   * can be in another project of the organization that the writer can open. The shared Components
   * page links nothing.
   */
  async attachGoal(
    manager: EntityManager,
    design: ProjectDesign,
    page: { id: string; kind: string },
    userId: string,
    ref?: string,
  ) {
    const named = ref && page.kind !== 'components' ? parseTaskDisplayId(ref) : null;
    if (!named) return;
    await manager.query(
      `INSERT INTO project_design_page_tasks(page_id, task_id)
       SELECT $1, COALESCE(t.parent_task_id, t.id) FROM tasks t JOIN projects p ON p.id=t.project_id
       JOIN projects home ON home.id=$2 AND home.organization_id=p.organization_id
       WHERE lower(p.acronym)=$3 AND t.task_number::text=$4 AND ${canReadProject('p.id', '$5')}
       ON CONFLICT DO NOTHING`,
      [page.id, design.projectId, named.acronym, String(named.taskNumber), userId],
    );
  }

  async change(design: ProjectDesign, dto: DesignOrganizationDto, userId?: string) {
    return this.locked(design, async (manager) => {
      const { action, folder_id, parent_id, tag_id, color } = dto;
      const name = dto.name?.trim();
      requireValid(
        Object.keys(dto).every(
          (key) => key === 'action' || operands[action].includes(key),
        ),
      );
      if (action === 'organize_pages') {
        await this.organize(manager, design, dto);
      } else if (action === 'create_tag') {
        requireValid(name && color);
        await manager.query(
          'INSERT INTO project_design_tags(project_id,name,color) VALUES ($1,$2,$3)',
          [design.projectId, name, color],
        );
      } else if (action === 'update_tag' || action === 'delete_tag') {
        requireValid(tag_id && (action === 'delete_tag' || name || color));
        const [, count] =
          action === 'delete_tag'
            ? await manager.query(
                'DELETE FROM project_design_tags WHERE project_id=$1 AND id=$2',
                [design.projectId, tag_id],
              )
            : await manager.query(
                'UPDATE project_design_tags SET name=coalesce($3,name), color=coalesce($4,color) WHERE project_id=$1 AND id=$2',
                [design.projectId, tag_id, name, color],
              );
        requireValid(count === 1);
      } else {
        const folders = await this.folders(design, manager);
        let folder = folders.find((f) => f.id === folder_id);
        if (action === 'create_folder') {
          requireValid(name);
          validateParent(folders, parent_id ?? null);
          [folder] = await manager.query(
            'INSERT INTO project_design_folders(design_id,parent_id,name,sort_order) VALUES ($1,$2,$3,0) RETURNING *',
            [design.id, parent_id, name],
          );
        }
        requireValid(folder);
        if (action === 'rename_folder') {
          requireValid(name);
          await manager.query(
            'UPDATE project_design_folders SET name=$2 WHERE id=$1',
            [folder.id, name],
          );
        } else if (action === 'delete_folder') {
          await this.orderFolders(
            manager,
            promote(folders, folder),
            folder.parent_id,
          );
          await manager.query(
            'UPDATE project_design_pages SET folder_id=$2 WHERE folder_id=$1',
            [folder.id, folder.parent_id],
          );
          await manager.query(
            'DELETE FROM project_design_folders WHERE id=$1',
            [folder.id],
          );
        } else {
          requireValid(action === 'create_folder' || parent_id !== undefined);
          const parent = parent_id ?? null;
          validateParent(folders, parent, folder.id);
          const siblings = folders
            .filter((f) => f.parent_id === parent && f.id !== folder.id)
            .map((f) => f.id);
          await this.orderFolders(
            manager,
            moveOrder(
              [...siblings, folder.id],
              [folder.id],
              dto.before_folder_id,
            ),
            parent,
          );
        }
      }
      return {
        ...(await this.read(design, manager)),
        pages: await this.pages(design, {}, manager, undefined, false, userId),
      };
    });
  }

  private orderFolders(
    manager: EntityManager,
    ids: string[],
    parent: string | null,
  ) {
    return manager.query(
      `
      UPDATE project_design_folders SET parent_id=$2, sort_order=pos
      FROM unnest($1::uuid[]) WITH ORDINALITY AS ordered(fid,pos) WHERE id=fid
    `,
      [ids, parent],
    );
  }

  private async organize(
    manager: EntityManager,
    design: ProjectDesign,
    dto: DesignOrganizationDto,
  ) {
    const ids = dto.page_ids;
    requireValid(ids?.length);
    const pages: Pick<Page, 'id' | 'folder_id'>[] = await manager.query(
      "SELECT id,folder_id FROM project_design_pages WHERE design_id=$1 AND kind='screen' ORDER BY sort_order,created_at,id FOR UPDATE",
      [design.id],
    );
    const selected = new Set(ids);
    const moving = pages.filter((p) => selected.has(p.id));
    requireValid(moving.length === selected.size);
    if (dto.folder_id !== undefined || dto.before_page_id !== undefined) {
      const target =
        dto.folder_id === undefined ? moving[0].folder_id : dto.folder_id;
      requireValid(
        dto.folder_id !== undefined ||
          moving.every((p) => p.folder_id === target),
      );
      validateParent(await this.folders(design, manager), target);
      const anchor = dto.before_page_id;
      requireValid(
        anchor == null ||
          pages.some((p) => p.id === anchor && p.folder_id === target),
      );
      const order = moveOrder(
        pages.map((p) => p.id),
        ids,
        anchor,
      );
      await manager.query(
        `
        UPDATE project_design_pages SET sort_order=pos,
          folder_id=CASE WHEN id=ANY($2::uuid[]) THEN $3 ELSE folder_id END
        FROM unnest($1::uuid[]) WITH ORDINALITY AS ordered(pid,pos) WHERE id=pid
      `,
        [order, ids, target],
      );
    }
    await this.links(
      manager,
      design,
      ids,
      'tag',
      dto.add_tag_ids,
      dto.remove_tag_ids,
    );
    await this.links(
      manager,
      design,
      ids,
      'task',
      dto.add_task_ids,
      dto.remove_task_ids,
    );
  }
}
