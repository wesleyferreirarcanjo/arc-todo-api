import { JwtService } from '@nestjs/jwt';

export const MOBILE_EVIDENCE_PURPOSE = 'mobile_evidence_upload';
export const MOBILE_EVIDENCE_TTL_SECONDS = 15 * 60;

export interface MobileEvidenceClaims {
  sub: string;
  orgId: string;
  projectId: string;
  taskId: string;
  checklistItemId: string;
}

export function signMobileEvidenceToken(
  jwt: JwtService,
  claims: MobileEvidenceClaims,
): { token: string; expiresAt: string } {
  const token = jwt.sign(
    { ...claims, purpose: MOBILE_EVIDENCE_PURPOSE },
    { expiresIn: MOBILE_EVIDENCE_TTL_SECONDS },
  );
  const { exp } = jwt.decode(token) as { exp: number };
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Returns the claims, or null for any invalid, expired, tampered, or wrong-purpose token. */
export function verifyMobileEvidenceToken(
  jwt: JwtService,
  token: string,
): MobileEvidenceClaims | null {
  try {
    const p = jwt.verify<Partial<MobileEvidenceClaims> & { purpose?: string }>(
      token,
    );
    if (
      p.purpose !== MOBILE_EVIDENCE_PURPOSE ||
      !p.sub ||
      !p.orgId ||
      !p.projectId ||
      !p.taskId ||
      !p.checklistItemId
    ) {
      return null;
    }
    return {
      sub: p.sub,
      orgId: p.orgId,
      projectId: p.projectId,
      taskId: p.taskId,
      checklistItemId: p.checklistItemId,
    };
  } catch {
    return null;
  }
}

// ponytail: runnable self-check via npm run test:mobile-evidence-token
if (require.main === module) {
  const jwt = new JwtService({ secret: 'test-secret' });
  const claims = {
    sub: 'u1',
    orgId: 'o1',
    projectId: 'p1',
    taskId: 't1',
    checklistItemId: 'item-1',
  };
  const { token, expiresAt } = signMobileEvidenceToken(jwt, claims);
  console.assert(
    JSON.stringify(verifyMobileEvidenceToken(jwt, token)) ===
      JSON.stringify(claims),
    'valid token should verify',
  );
  const ttl = new Date(expiresAt).getTime() - Date.now();
  console.assert(ttl > 14 * 60_000 && ttl <= 15 * 60_000, 'ttl is 15 minutes');
  console.assert(
    verifyMobileEvidenceToken(jwt, token.slice(0, -2) + 'xx') === null,
    'tampered token rejected',
  );
  console.assert(
    verifyMobileEvidenceToken(jwt, jwt.sign({ sub: 'u1', username: 'a' })) ===
      null,
    'normal user token rejected',
  );
  console.assert(
    verifyMobileEvidenceToken(
      jwt,
      jwt.sign({ ...claims, purpose: MOBILE_EVIDENCE_PURPOSE }, { expiresIn: -10 }),
    ) === null,
    'expired token rejected',
  );
  console.assert(
    verifyMobileEvidenceToken(
      new JwtService({ secret: 'other' }),
      token,
    ) === null,
    'wrong secret rejected',
  );
  console.log('mobile-evidence-token.util self-check passed');
}
