import type { JwtService } from '@nestjs/jwt';

export const TOKEN_TYPE = {
  ACCESS: 'access',
  REFRESH: 'refresh',
} as const;

export type TokenType = (typeof TOKEN_TYPE)[keyof typeof TOKEN_TYPE];

// Idle window: every refresh issues a new refresh token with this lifetime.
export const REFRESH_TOKEN_EXPIRES_IN = '7d';

// Tokens without the claim predate the marker and are rejected.
export function isTokenType(payload: unknown, type: TokenType): boolean {
  return (payload as { typ?: unknown } | null)?.typ === type;
}

// iat has whole-second precision, so the change time is floored to match.
export function predatesPasswordChange(
  iat: number | undefined,
  passwordChangedAt: Date | null | undefined,
): boolean {
  if (!passwordChangedAt) return false;
  return (
    iat === undefined || iat < Math.floor(passwordChangedAt.getTime() / 1000)
  );
}

// Socket handshakes verify here so only access tokens open a socket.
export async function verifyAccessToken<T extends object>(
  jwtService: JwtService,
  token: string,
): Promise<T> {
  const payload = await jwtService.verifyAsync<T>(token);
  if (!isTokenType(payload, TOKEN_TYPE.ACCESS)) {
    throw new Error('Access token required');
  }
  return payload;
}
