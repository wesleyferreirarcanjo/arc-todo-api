import { McpToolsService } from './mcp-tools.service';
import { MCP_TOOL_GROUPS, MCP_TOOL_REGISTRY } from './mcp-tool-registry';
import { getMcpToolInputSchema } from './mcp-tool-token-estimator';

async function main() {
  const rows = [
    { key: 'list_tasks', group: 'tasks', enabled: true },
    { key: 'get_task', group: 'tasks', enabled: true },
  ];
  let saves = 0;
  const repo = {
    find: async () => rows,
    save: async (items: unknown[]) => {
      saves += 1;
      return items;
    },
  };
  const service = new McpToolsService(repo as never);

  let code = '';
  try {
    await service.updateMany({
      tools: [
        { key: 'list_tasks', enabled: false },
        { key: 'nope', enabled: false },
      ],
    });
  } catch (err) {
    code = JSON.stringify((err as { response?: unknown }).response ?? String(err));
  }

  const checks: Array<[string, boolean]> = [
    ['unknown key throws ERR-ARC-MCP-01 (MCP_TOOL_NOT_FOUND)', code.includes('ERR-ARC-MCP-01')],
    ['unknown key saves nothing', saves === 0 && rows[0].enabled === true],
    [
      'private skill publisher is discoverable by default with its snapshot schema',
      MCP_TOOL_REGISTRY.some((tool) => tool.key === 'publish_skill_inventory' && tool.defaultEnabled)
        && 'partitions' in (getMcpToolInputSchema('publish_skill_inventory').properties as object),
    ],
    [
      'every registry group is listed',
      MCP_TOOL_REGISTRY.every((tool) =>
        (MCP_TOOL_GROUPS as readonly string[]).includes(tool.group),
      ),
    ],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  if (failed.length) {
    console.error('mcp-tools-bulk.util failed:', failed.map(([n]) => n).join(', '));
    process.exit(1);
  }
  console.log(`mcp-tools-bulk.util ok (${checks.length})`);
}

if (require.main === module) {
  void main();
}
