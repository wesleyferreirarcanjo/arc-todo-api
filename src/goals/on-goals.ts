import { appError } from '../errors/app-errors';

/** Agents start and change goals only after the project's switch; until then its cards belong to the old board. */
export function assertOnGoals(project: { goalsSince: Date | null }): void {
  if (!project.goalsSince) throw appError('GOAL_OLD_BOARD');
}
