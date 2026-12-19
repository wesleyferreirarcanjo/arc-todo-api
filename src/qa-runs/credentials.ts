import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QaEnvironment } from './environment.entity';

export interface RunScope {
  projectId: string;
  runId: string;
  environmentRef: string;
  accountId: string;
}

@Injectable()
export class QaCredentials {
  private readonly handles = new Map<string, RunScope & { ref: string }>();

  issue(environment: QaEnvironment, scope: RunScope) {
    const { projectId, runId, environmentRef, accountId } = scope;
    const ref = environment.credentialRefs[accountId];
    if (
      !projectId ||
      !runId ||
      !environmentRef ||
      !accountId ||
      environment.projectId !== projectId ||
      environment.id !== environmentRef ||
      typeof ref !== 'string' ||
      !/^QA_SECRET_[A-Z0-9_]+$/.test(ref)
    )
      throw new Error('QA credential unavailable');
    const handle = randomUUID();
    this.handles.set(handle, {
      projectId,
      runId,
      environmentRef,
      accountId,
      ref,
    });
    return handle;
  }

  resolveCredential(handle: string, scope: RunScope): string {
    const issued = this.handles.get(handle);
    if (
      !issued ||
      issued.projectId !== scope.projectId ||
      issued.runId !== scope.runId ||
      issued.environmentRef !== scope.environmentRef ||
      issued.accountId !== scope.accountId
    )
      throw new Error('Invalid QA credential handle');
    const secret = process.env[issued.ref];
    if (!secret) throw new Error('QA credential unavailable');
    return secret;
  }

  revoke(runId: string) {
    for (const [handle, scope] of this.handles)
      if (scope.runId === runId) this.handles.delete(handle);
  }
}
