import { isUUID } from 'class-validator';
import type { Project } from './project.entity';

const protectedIds = new Set([
  'd08c1b0e-abe2-44c2-bf4c-0f5076a49a57', // FotoEntrega
  'd91e47c8-3f18-4c0c-a2ef-4037c111e804', // Arjus
]);

// Presentation only. This grants no verification policy or plan access.
export function assistedEnabled(project: Project): boolean {
  const ids = process.env.ASSISTED_PROJECT_IDS?.split(',').map(id => id.trim());
  if (!ids?.includes(project.id) || !ids.every(id => isUUID(id, '4'))) return false;
  const acronym = project.acronym?.trim().toLowerCase();
  const name = project.name?.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  return !protectedIds.has(project.id.toLowerCase()) &&
    !!acronym && /^[a-z0-9]{3}$/.test(acronym) && !['fot', 'arj'].includes(acronym) &&
    !!name && !name.includes('fotoentrega') && !name.includes('arjus');
}
