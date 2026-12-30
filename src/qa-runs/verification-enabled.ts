export const verificationEnabled = process.env.ARC_QA_VERIFICATION === 'on';

// Skip Nest route registration entirely on shared services.
export function verificationRoute(route: MethodDecorator): MethodDecorator {
  return verificationEnabled ? route : () => undefined;
}
