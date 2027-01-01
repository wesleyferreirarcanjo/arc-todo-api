import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Project } from '../projects/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { User } from '../users/user.entity';
import { AGENT_TOOLS, AgentModels, effectiveModels, readModels } from './agent-models.util';
import type { SaveAgentModelsDto } from './dto/agent-models.dto';

export type AgentModelsAnswer = { own: AgentModels; effective: Required<AgentModels> };

/** `own` are the person's settings, or with a project the project's; `effective` is what applies. */
export async function agentModelsOf(manager: EntityManager, userId: string, projectId?: string): Promise<AgentModelsAnswer> {
  const [user, project] = await Promise.all([
    manager.findOne(User, { where: { id: userId }, select: { id: true, agentModels: true } }),
    projectId ? manager.findOne(Project, { where: { id: projectId }, select: { id: true, agentModels: true } }) : null,
  ]);
  return {
    own: readModels(projectId ? project?.agentModels : user?.agentModels),
    effective: effectiveModels(user?.agentModels, project?.agentModels),
  };
}

@Injectable()
export class AgentModelsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
  ) {}

  mine(userId: string) {
    return agentModelsOf(this.dataSource.manager, userId);
  }

  async saveMine(userId: string, dto: SaveAgentModelsDto) {
    await this.write('users', userId, dto);
    return this.mine(userId);
  }

  async ofProject(userId: string, orgId: string, projectId: string) {
    await this.projects.findOne(userId, orgId, projectId);
    return agentModelsOf(this.dataSource.manager, userId, projectId);
  }

  async saveProject(userId: string, orgId: string, projectId: string, dto: SaveAgentModelsDto) {
    await this.projects.findOne(userId, orgId, projectId);
    await this.write('projects', projectId, dto);
    return agentModelsOf(this.dataSource.manager, userId, projectId);
  }

  /** A tool that is left out stays as it is, null goes back to the level above. One statement, so saves never cross. */
  private async write(table: 'users' | 'projects', id: string, dto: SaveAgentModelsDto) {
    const set: AgentModels = {};
    for (const tool of AGENT_TOOLS) {
      const choice = dto[tool];
      if (choice) set[tool] = { model: choice.model, effort: choice.effort };
    }
    await this.dataSource.query(
      `UPDATE ${table} SET agent_models =
         (CASE WHEN jsonb_typeof(agent_models) = 'object' THEN agent_models ELSE '{}'::jsonb END - $3::text[]) || $2::jsonb
       WHERE id = $1`,
      [id, JSON.stringify(set), AGENT_TOOLS.filter((tool) => dto[tool] === null)],
    );
  }
}
