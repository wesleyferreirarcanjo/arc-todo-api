import type { ConfigService } from '@nestjs/config';

export function retentionDays(config: ConfigService): number {
  const days = Number.parseInt(config.get<string>('EVIDENCE_RETENTION_DAYS', '30'), 10);
  return Number.isNaN(days) || days < 0 ? 30 : days;
}
