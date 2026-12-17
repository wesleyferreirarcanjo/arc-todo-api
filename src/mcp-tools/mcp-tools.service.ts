import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { appError } from '../errors/app-errors';
import { UpdateMcpToolSettingDto } from './dto/update-mcp-tool-setting.dto';
import { UpdateMcpToolSettingsDto } from './dto/update-mcp-tool-settings.dto';
import { McpToolSetting } from './mcp-tool-setting.entity';
import {
  MCP_TOOL_GROUPS,
  MCP_TOOL_REGISTRY,
  McpToolGroup,
} from './mcp-tool-registry';
import {
  MCP_TOOL_EXECUTION_ESTIMATE_METHOD,
  MCP_TOOL_STARTUP_ESTIMATE_METHOD,
  estimateMcpToolTokens,
} from './mcp-tool-token-estimator';

export interface McpToolSettingResponse {
  key: string;
  group: McpToolGroup;
  displayName: string;
  description: string;
  enabled: boolean;
  defaultEnabled: boolean;
  sortOrder: number;
  startupTokens: number;
  executionTokens: number;
}

export interface McpToolGroupTokenTotals {
  enabledStartupTokens: number;
  totalStartupTokens: number;
  enabledExecutionTokens: number;
  totalExecutionTokens: number;
}

export interface McpToolGroupResponse extends McpToolGroupTokenTotals {
  group: McpToolGroup;
  tools: McpToolSettingResponse[];
}

export interface McpTokenSummary extends McpToolGroupTokenTotals {
  startupEstimateMethod: string;
  executionEstimateMethod: string;
  enabledToolCount: number;
  totalToolCount: number;
}

export interface McpToolsSettingsResponse {
  groups: McpToolGroupResponse[];
  tokenSummary: McpTokenSummary;
}

function sumToolTokens(
  tools: McpToolSettingResponse[],
  field: 'startupTokens' | 'executionTokens',
  enabledOnly = false,
): number {
  return tools
    .filter((tool) => !enabledOnly || tool.enabled)
    .reduce((sum, tool) => sum + tool[field], 0);
}

function buildGroupTokenTotals(
  tools: McpToolSettingResponse[],
): McpToolGroupTokenTotals {
  return {
    enabledStartupTokens: sumToolTokens(tools, 'startupTokens', true),
    totalStartupTokens: sumToolTokens(tools, 'startupTokens'),
    enabledExecutionTokens: sumToolTokens(tools, 'executionTokens', true),
    totalExecutionTokens: sumToolTokens(tools, 'executionTokens'),
  };
}

@Injectable()
export class McpToolsService implements OnModuleInit {
  constructor(
    @InjectRepository(McpToolSetting)
    private readonly settingsRepository: Repository<McpToolSetting>,
  ) {}

  async onModuleInit() {
    await this.seedRegistry();
  }

  private toResponse(setting: McpToolSetting): McpToolSettingResponse {
    const tokens = estimateMcpToolTokens(setting.key, setting.description);

    return {
      key: setting.key,
      group: setting.group as McpToolGroup,
      displayName: setting.displayName,
      description: setting.description,
      enabled: setting.enabled,
      defaultEnabled: setting.defaultEnabled,
      sortOrder: setting.sortOrder,
      startupTokens: tokens.startupTokens,
      executionTokens: tokens.executionTokens,
    };
  }

  private buildTokenSummary(groups: McpToolGroupResponse[]): McpTokenSummary {
    const tools = groups.flatMap((group) => group.tools);

    return {
      startupEstimateMethod: MCP_TOOL_STARTUP_ESTIMATE_METHOD,
      executionEstimateMethod: MCP_TOOL_EXECUTION_ESTIMATE_METHOD,
      enabledToolCount: tools.filter((tool) => tool.enabled).length,
      totalToolCount: tools.length,
      enabledStartupTokens: sumToolTokens(tools, 'startupTokens', true),
      totalStartupTokens: sumToolTokens(tools, 'startupTokens'),
      enabledExecutionTokens: sumToolTokens(tools, 'executionTokens', true),
      totalExecutionTokens: sumToolTokens(tools, 'executionTokens'),
    };
  }

  private async seedRegistry() {
    // Retired tools: drop rows with no registry entry (they have no input schema).
    await this.settingsRepository.delete({
      key: Not(In(MCP_TOOL_REGISTRY.map((entry) => entry.key))),
    });
    for (const entry of MCP_TOOL_REGISTRY) {
      const existing = await this.settingsRepository.findOne({
        where: { key: entry.key },
      });
      if (existing) {
        continue;
      }

      const setting = this.settingsRepository.create({
        key: entry.key,
        group: entry.group,
        displayName: entry.displayName,
        description: entry.description,
        enabled: entry.defaultEnabled,
        defaultEnabled: entry.defaultEnabled,
        sortOrder: entry.sortOrder,
      });
      await this.settingsRepository.save(setting);
    }
  }

  async findAllGrouped(): Promise<McpToolsSettingsResponse> {
    const settings = await this.settingsRepository.find({
      order: { sortOrder: 'ASC', key: 'ASC' },
    });

    const groups = MCP_TOOL_GROUPS.map((group) => {
      const tools = settings
        .filter((setting) => setting.group === group)
        .map((setting) => this.toResponse(setting));

      return {
        group,
        tools,
        ...buildGroupTokenTotals(tools),
      };
    });

    return {
      groups,
      tokenSummary: this.buildTokenSummary(groups),
    };
  }

  async findEnabledKeys(): Promise<string[]> {
    const settings = await this.settingsRepository.find({
      where: { enabled: true },
      order: { sortOrder: 'ASC', key: 'ASC' },
    });
    return settings.map((setting) => setting.key);
  }

  async updateOne(key: string, dto: UpdateMcpToolSettingDto) {
    const setting = await this.settingsRepository.findOne({ where: { key } });
    if (!setting) {
      throw appError('MCP_TOOL_NOT_FOUND');
    }

    setting.enabled = dto.enabled;
    const saved = await this.settingsRepository.save(setting);
    return this.toResponse(saved);
  }

  async updateMany(dto: UpdateMcpToolSettingsDto) {
    const keys = dto.tools.map((tool) => tool.key);
    const settings = await this.settingsRepository.find({
      where: { key: In(keys) },
    });

    const settingsByKey = new Map(settings.map((setting) => [setting.key, setting]));
    if (dto.tools.some((item) => !settingsByKey.has(item.key))) {
      throw appError('MCP_TOOL_NOT_FOUND');
    }

    const saved = await this.settingsRepository.save(
      dto.tools.map((item) => {
        const setting = settingsByKey.get(item.key)!;
        setting.enabled = item.enabled;
        return setting;
      }),
    );
    return saved.map((setting) => this.toResponse(setting));
  }
}
