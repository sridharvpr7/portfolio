// api/lib/googleAuth.ts
// Verifies Google ID tokens using google-auth-library
// Validates token signature, issuer, audience, expiration, and email verification.

import { OAuth2Client } from 'google-auth-library';

export const MAX_GOOGLE_CREDENTIAL_LENGTH = 4096;

export interface VerifiedGoogleUser {
  sub: string;
  email: string;
  name: string;
}

/**
 * Verifies a Google ID token on the server.
 * Never trusts client-supplied claims.
 */
export async function verifyGoogleIdToken(
  token: string,
  clientId: string,
  client: OAuth2Client = new OAuth2Client()
): Promise<VerifiedGoogleUser> {
  if (!token || typeof token !== 'string' || token.length > MAX_GOOGLE_CREDENTIAL_LENGTH) {
    throw new Error('Missing or invalid token');
  }
  if (!clientId || typeof clientId !== 'string') {
    throw new Error('Missing client ID');
  }

  const ticket = await client.verifyIdToken({
    idToken: token,
    audience: clientId,
  });

  const payload = ticket.getPayload();
  if (
    !payload ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    payload.sub.length > 255 ||
    typeof payload.email !== 'string' ||
    !payload.email ||
    payload.email.length > 320
  ) {
    throw new Error('Invalid token payload: missing sub or email');
  }

  if (payload.email_verified !== true) {
    throw new Error('Google email is not verified');
  }

  const name = (payload.name || payload.given_name || payload.email).slice(0, 120);

  return {
    sub: payload.sub,
    email: payload.email,
    name,
  };
}
