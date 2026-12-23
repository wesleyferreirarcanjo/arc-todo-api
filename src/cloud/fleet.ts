import { Injectable } from '@nestjs/common';
import { IsIn } from 'class-validator';
import { MetricsService } from '../metrics/metrics.service';
import { ObserverService } from '../observer/observer.service';
import { CloudService, type CloudSource } from './cloud.service';

export class FleetWindow {
  @IsIn(['1h', '24h', '7d'])
  window!: '1h' | '24h' | '7d';
}

interface Server {
  id: string;
  metricsServerId: string | null;
  observerServerId: string | null;
  apps: { workload: string | null }[];
}
export interface Sample {
  serverId: string;
  workload: string;
}

export function joinFleet(servers: Server[], metrics: Sample[] | null, observer: Sample[] | null) {
  const index = (rows: Sample[] | null) => {
    const servers = new Map<string, Map<string, Sample>>();
    for (const row of rows ?? []) {
      let samples = servers.get(row.serverId);
      if (!samples) {
        samples = new Map();
        servers.set(row.serverId, samples);
      }
      samples.set(row.workload, row);
    }
    return servers;
  };
  const readings = index(metrics);
  const errors = index(observer);
  return servers.map(server => {
    const { metricsServerId, observerServerId } = server;
    const samples = metricsServerId ? readings.get(metricsServerId) : null;
    const logs = observerServerId ? errors.get(observerServerId) : null;
    const keys = new Set([...(samples?.keys() ?? []), ...(logs?.keys() ?? [])]);
    return {
      ...server,
      workloads: [...keys].sort(),
      apps: server.apps.map(app => ({
        ...app,
        metrics: samples?.get(app.workload ?? '') ?? null,
        observer: logs?.get(app.workload ?? '') ?? null,
      })),
    };
  });
}

@Injectable()
export class FleetService {
  constructor(
    private readonly cloud: CloudService,
    private readonly metrics: MetricsService,
    private readonly observer: ObserverService,
  ) {}

  async read(actor: string, source: CloudSource, window: FleetWindow['window']) {
    const servers = await this.cloud.inventory(actor, source) as Server[];
    const mids = servers.flatMap(s => s.metricsServerId ? [s.metricsServerId] : []);
    const oids = servers.flatMap(s => s.observerServerId ? [s.observerServerId] : []);
    const [metrics, observer, metricsServers, observerServers] = await Promise.allSettled([
      mids.length ? this.metrics.fleet(mids, window) : [],
      oids.length ? this.observer.fleet(oids, window) : [],
      this.metrics.listServers(),
      this.observer.listServers(),
    ]);
    const m = metrics.status === 'fulfilled' ? metrics.value as Sample[] : null;
    const o = observer.status === 'fulfilled' ? observer.value as Sample[] : null;
    return {
      servers: joinFleet(servers, m, o),
      metricsAvailable: m !== null,
      observerAvailable: o !== null,
      metricsServers: metricsServers.status === 'fulfilled' ? metricsServers.value : null,
      observerServers: observerServers.status === 'fulfilled' ? observerServers.value : null,
    };
  }
}
