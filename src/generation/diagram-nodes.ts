import type { EntityManager } from 'typeorm';
import { requireInput } from './plan';
import { catalogQueries } from './sources';

export async function diagramNodes(tx: EntityManager, project: string, id: string, revision: string): Promise<Record<string,string>> {
  const [diagram] = await tx.query(`SELECT d.scene_json FROM project_diagrams d
    JOIN (${catalogQueries.diagram}) s ON s.id=d.id WHERE d.id=$2 AND s.revision=$3 FOR SHARE`,
    [project, id, revision]);
  const elements = diagram?.scene_json?.elements;
  requireInput(Array.isArray(elements));
  const nodes = Object.create(null);
  for (const el of elements) {
    if (!el || el.isDeleted || el.type !== 'text' || typeof el.text !== 'string' || !el.text.trim()) continue;
    nodes[el.id] = el.text;
    if (el.containerId && elements.some(e => e && e.id === el.containerId && !e.isDeleted))
      nodes[el.containerId] = el.text;
  }
  return nodes;
}
