import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { appError } from '../errors/app-errors';

/** Call origin forwarded to the arc-cloud master for its audit log. */
export type CloudSource = 'ui' | 'mcp';

@Injectable()
export class CloudService {
  constructor(private readonly config: ConfigService) {}

  inventory(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/fleet');
  }

  bindTelemetry(actor: string, source: CloudSource, kind: 'servers' | 'apps', id: string,
                body: Record<string, unknown>) {
    return this.call(actor, source, 'PUT', '/v1/' + kind + '/' + id + '/telemetry', body);
  }

  listServers(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/servers');
  }

  createServer(actor: string, source: CloudSource, body: Record<string, unknown>) {
    return this.call(actor, source, 'POST', '/v1/servers', body);
  }

  listContainers(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'GET',
      `/v1/servers/${encodeURIComponent(serverId)}/containers`,
    );
  }

  refreshServer(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'POST',
      `/v1/servers/${encodeURIComponent(serverId)}/refresh`,
    );
  }

  ensureProxy(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'POST',
      `/v1/servers/${encodeURIComponent(serverId)}/proxy`,
    );
  }

  proxyStatus(actor: string, source: CloudSource, serverId: string, inspect = false) {
    return this.call(
      actor,
      source,
      'GET',
      `/v1/servers/${encodeURIComponent(serverId)}/proxy${inspect ? '?inspect=true' : ''}`,
    );
  }

  rollbackProxy(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'POST',
      `/v1/servers/${encodeURIComponent(serverId)}/proxy/rollback`,
    );
  }

  removeServer(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'DELETE',
      `/v1/servers/${encodeURIComponent(serverId)}`,
    );
  }

  removePanel(actor: string, source: CloudSource, serverId: string) {
    return this.call(
      actor,
      source,
      'DELETE',
      `/v1/servers/${encodeURIComponent(serverId)}/panel`,
    );
  }

  // ------------------------------------------------------------------
  // Apps
  // ------------------------------------------------------------------

  listApps(actor: string, source: CloudSource, serverId?: string) {
    const query = serverId ? `?server_id=${encodeURIComponent(serverId)}` : '';
    return this.call(actor, source, 'GET', `/v1/apps${query}`);
  }

  upload(actor: string, source: CloudSource, request: import('express').Request) {
    if (!request.is('application/octet-stream')) {
      throw new HttpException('Send a ZIP or tar.gz as application/octet-stream.', 415);
    }
    return this.call(actor, source, 'POST', '/v1/uploads', undefined, request);
  }

  preview(actor: string, source: CloudSource, id: string, body: { ref?: string }) {
    return this.call(actor, source, 'POST', this.appPath(id) + '/plan', body);
  }

  createApp(actor: string, source: CloudSource, body: Record<string, unknown>) {
    return this.call(actor, source, 'POST', '/v1/apps', body);
  }

  getApp(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'GET', this.appPath(appId));
  }

  updateApp(
    actor: string,
    source: CloudSource,
    appId: string,
    body: Record<string, unknown>,
  ) {
    return this.call(actor, source, 'PATCH', this.appPath(appId), body);
  }

  deleteApp(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'DELETE', this.appPath(appId));
  }

  setEnv(actor: string, source: CloudSource, appId: string, env: Record<string, string>) {
    return this.call(actor, source, 'PUT', `${this.appPath(appId)}/env`, { env });
  }

  patchEnv(actor: string, source: CloudSource, appId: string, body: Record<string, unknown>) {
    return this.call(actor, source, 'PATCH', `${this.appPath(appId)}/env`, body);
  }

  getEnv(actor: string, source: CloudSource, appId: string, reveal: boolean) {
    const query = reveal ? '?reveal=true' : '';
    return this.call(actor, source, 'GET', `${this.appPath(appId)}/env${query}`);
  }

  deploy(actor: string, source: CloudSource, appId: string, imageRef?: string) {
    return this.call(
      actor,
      source,
      'POST',
      `${this.appPath(appId)}/deploy`,
      imageRef ? { imageRef } : {},
    );
  }

  rollback(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'POST', `${this.appPath(appId)}/rollback`, {});
  }

  lifecycle(actor: string, source: CloudSource, appId: string, verb: 'restart' | 'stop' | 'start') {
    return this.call(actor, source, 'POST', `${this.appPath(appId)}/${verb}`, {});
  }

  listDeployments(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'GET', `${this.appPath(appId)}/deployments`);
  }

  getDeployment(actor: string, source: CloudSource, deploymentId: string) {
    return this.call(
      actor,
      source,
      'GET',
      `/v1/deployments/${encodeURIComponent(deploymentId)}`,
    );
  }

  appLogs(actor: string, source: CloudSource, appId: string, tail?: number) {
    const query = tail ? `?tail=${tail}` : '';
    return this.call(actor, source, 'GET', `${this.appPath(appId)}/logs${query}`);
  }

  appStats(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'GET', `${this.appPath(appId)}/stats`);
  }

  // ------------------------------------------------------------------
  // Git builds — source, registry, build policy, machines, GitHub App.
  // ------------------------------------------------------------------

  setAppSource(actor: string, source: CloudSource, appId: string, body: Record<string, unknown>) {
    return this.call(actor, source, 'PUT', `${this.appPath(appId)}/source`, body);
  }

  setBuildPolicy(
    actor: string,
    source: CloudSource,
    appId: string,
    body: Record<string, unknown>,
  ) {
    return this.call(actor, source, 'PUT', `${this.appPath(appId)}/build-policy`, body);
  }

  setRegistry(actor: string, source: CloudSource, appId: string, body: Record<string, unknown>) {
    return this.call(actor, source, 'PUT', `${this.appPath(appId)}/registry`, body);
  }

  buildDeploy(
    actor: string,
    source: CloudSource,
    appId: string,
    ref?: string,
    archiveId?: string,
    previewKey?: string,
  ) {
    return this.call(
      actor,
      source,
      'POST',
      `${this.appPath(appId)}/build-deploy`,
      { ref, archiveId, previewKey },
    );
  }

  createDeployKey(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'POST', `${this.appPath(appId)}/deploy-key`, {});
  }

  setBuildSettings(
    actor: string,
    source: CloudSource,
    serverId: string,
    body: Record<string, unknown>,
  ) {
    return this.call(
      actor,
      source,
      'PUT',
      `/v1/servers/${encodeURIComponent(serverId)}/build-settings`,
      body,
    );
  }

  setBuildCheckout(
    actor: string,
    source: CloudSource,
    serverId: string,
    appId: string,
    path: string,
  ) {
    return this.call(
      actor,
      source,
      'PUT',
      `/v1/servers/${encodeURIComponent(serverId)}/checkouts/${encodeURIComponent(appId)}`,
      { path },
    );
  }

  githubAppStatus(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/github-app');
  }

  // ------------------------------------------------------------------
  // Panel import — Coolify / Easypanel (read-only upstream, draft apps)
  // ------------------------------------------------------------------

  retirement(actor: string, source: CloudSource, serverId: string) {
    return this.call(actor, source, 'GET', `/v1/servers/${encodeURIComponent(serverId)}/retirement`);
  }

  migration(actor: string, source: CloudSource, appId: string, body?: Record<string, unknown>) {
    return this.call(actor, source, body ? 'POST' : 'GET', `${this.appPath(appId)}/migration`, body);
  }

  listPanels(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/panels');
  }

  updatePanel(actor: string, source: CloudSource, panel: string, body: Record<string, unknown>) {
    return this.call(actor, source, 'PUT', `/v1/panels/${encodeURIComponent(panel)}`, body);
  }

  listCoolifyApps(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/import/coolify/apps');
  }

  importCoolifyApp(actor: string, source: CloudSource, uuid: string, body: Record<string, unknown>) {
    return this.call(
      actor,
      source,
      'POST',
      `/v1/import/coolify/apps/${encodeURIComponent(uuid)}`,
      body,
    );
  }

  listEasypanelApps(actor: string, source: CloudSource) {
    return this.call(actor, source, 'GET', '/v1/import/easypanel/apps');
  }

  importEasypanelApp(
    actor: string,
    source: CloudSource,
    project: string,
    service: string,
    body: Record<string, unknown>,
  ) {
    return this.call(
      actor,
      source,
      'POST',
      `/v1/import/easypanel/apps/${encodeURIComponent(project)}/${encodeURIComponent(service)}`,
      body,
    );
  }

  confirmImport(actor: string, source: CloudSource, appId: string) {
    return this.call(actor, source, 'POST', `${this.appPath(appId)}/confirm-import`, {});
  }


  updateGithubApp(actor: string, source: CloudSource, body: Record<string, unknown>) {
    return this.call(actor, source, 'PUT', '/v1/github-app', body);
  }

  /** Raw upstream response for the SSE deploy-log stream — not JSON. */
  async deploymentStream(actor: string, source: CloudSource, deploymentId: string) {
    const base = this.config.get<string>('ARC_CLOUD_URL')?.replace(/\/$/, '');
    const token = this.config.get<string>('ARC_CLOUD_TOKEN');
    if (!base || !token) {
      throw appError('CLOUD_NOT_CONFIGURED');
    }
    let response: Response;
    try {
      response = await fetch(
        `${base}/v1/deployments/${encodeURIComponent(deploymentId)}/stream`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Arc-Actor': actor,
            'X-Arc-Source': source,
          },
        },
      );
    } catch {
      throw appError('CLOUD_UNAVAILABLE');
    }
    if (response.status === 404) {
      throw appError('CLOUD_NOT_FOUND');
    }
    if (!response.ok) {
      throw appError('CLOUD_UNAVAILABLE');
    }
    return response;
  }

  private appPath(appId: string) {
    return `/v1/apps/${encodeURIComponent(appId)}`;
  }

  private async call(
    actor: string,
    source: CloudSource,
    method: string,
    path: string,
    body?: unknown,
    upload?: import('express').Request,
  ): Promise<unknown> {
    const base = this.config.get<string>('ARC_CLOUD_URL')?.replace(/\/$/, '');
    const token = this.config.get<string>('ARC_CLOUD_TOKEN');
    if (!base || !token) {
      throw appError('CLOUD_NOT_CONFIGURED');
    }

    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        // Every master call is bounded transport-side (15 s per command,
        // async 202 for installs/builds) — 60 s only trips on a genuinely
        // stuck master, instead of hanging the UI request forever.
        signal: AbortSignal.timeout(60_000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'X-Arc-Actor': actor,
          'X-Arc-Source': source,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(upload ? { 'Content-Type': 'application/octet-stream' } : {}),
        },
        ...(upload ? { duplex: 'half' } : {}),
        body: upload ? (upload as unknown as BodyInit) : JSON.stringify(body),
      });
    } catch (e) {
      const timedOut = e instanceof Error && e.name === 'TimeoutError';
      throw appError(
        'CLOUD_UNAVAILABLE',
        timedOut ? 'cloud request timed out' : undefined,
      );
    }

    if (response.status === 204) {
      return {};
    }
    if (response.status === 404) {
      throw appError('CLOUD_NOT_FOUND');
    }
    if ([400, 409, 413].includes(response.status)) {
      const message =
        (await readServiceMessage(response)) ??
        (response.status === 409 ? 'Conflict' : 'Bad Request');
      throw new HttpException(
        { statusCode: response.status, message },
        response.status,
      );
    }
    if (!response.ok) {
      // Upstream failures (unreachable server, SSH auth refused, panel 401…)
      // carry a `message` from the master — forward it as the real cause
      // instead of the generic "service unavailable".
      const message = await readServiceMessage(response);
      throw appError('CLOUD_UNAVAILABLE', message ?? undefined);
    }
    return response.json();
  }
}

async function readServiceMessage(response: Response): Promise<string | null> {
  try {
    const data: unknown = await response.json();
    if (typeof data === 'object' && data !== null && 'message' in data) {
      const message = (data as { message: unknown }).message;
      if (typeof message === 'string' && message.trim()) {
        return message;
      }
    }
  } catch {
    // Body is not JSON; fall through to a generic status phrase.
  }
  return null;
}
