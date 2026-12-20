import { createHash, randomBytes } from 'node:crypto';

/** What is stored: a leaked database must not contain working links. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newToken(days: number) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + days * 86_400_000),
  };
}
