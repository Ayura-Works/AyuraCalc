import type { MiddlewareHandler } from 'hono';
import type { AppContext, JwtPayload } from '../types';

const USER_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 unambiguous chars
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeUtf8Base64Url(input: string): string {
  return bytesToBase64Url(textEncoder.encode(input));
}

function decodeUtf8Base64Url(input: string): string {
  return textDecoder.decode(base64UrlToBytes(input));
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export function generateUserId(): string {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);

  let chars = '';
  for (let i = 0; i < 8; i++) {
    // Alphabet length is 32 (power of 2), so masking with 0x1f avoids modulo bias.
    chars += USER_ID_ALPHABET[randomBytes[i] & 0x1f];
  }

  return `USR-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function generateSecureToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);

  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateOtp(): string {
  const range = 1_000_000;
  const maxUnbiased = Math.floor(0x1_0000_0000 / range) * range;
  const buffer = new Uint32Array(1);

  while (true) {
    crypto.getRandomValues(buffer);
    const value = buffer[0];
    if (value < maxUnbiased) {
      return (value % range).toString().padStart(6, '0');
    }
  }
}

export async function signJwt(
  payload: Omit<JwtPayload, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds = 60 * 60 * 24 * 30
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtPayload = {
    sub: payload.sub,
    email: payload.email,
    name: payload.name,
    iat: now,
    exp: now + ttlSeconds,
  };

  const encodedHeader = encodeUtf8Base64Url(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' })
  );
  const encodedPayload = encodeUtf8Base64Url(JSON.stringify(fullPayload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const key = await importHmacKey(secret);
  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(signingInput)
  );
  const encodedSignature = bytesToBase64Url(new Uint8Array(signatureBuffer));

  return `${signingInput}.${encodedSignature}`;
}

export async function verifyJwt(
  token: string,
  secret: string
): Promise<JwtPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    if (
      !encodedHeader ||
      !encodedPayload ||
      !encodedSignature ||
      !BASE64URL_REGEX.test(encodedHeader) ||
      !BASE64URL_REGEX.test(encodedPayload) ||
      !BASE64URL_REGEX.test(encodedSignature)
    ) {
      return null;
    }

    const headerRaw = JSON.parse(decodeUtf8Base64Url(encodedHeader)) as unknown;
    if (
      typeof headerRaw !== 'object' ||
      headerRaw === null ||
      (headerRaw as Record<string, unknown>).alg !== 'HS256' ||
      (headerRaw as Record<string, unknown>).typ !== 'JWT'
    ) {
      return null;
    }

    const key = await importHmacKey(secret);
    const signatureBytes = base64UrlToBytes(encodedSignature);
    const signingInputBytes = textEncoder.encode(
      `${encodedHeader}.${encodedPayload}`
    );

    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes,
      signingInputBytes
    );
    if (!isValid) {
      return null;
    }

    const payloadRaw = JSON.parse(decodeUtf8Base64Url(encodedPayload)) as unknown;
    if (typeof payloadRaw !== 'object' || payloadRaw === null) {
      return null;
    }

    const candidate = payloadRaw as Record<string, unknown>;
    if (
      typeof candidate.sub !== 'string' ||
      typeof candidate.email !== 'string' ||
      typeof candidate.name !== 'string' ||
      typeof candidate.iat !== 'number' ||
      typeof candidate.exp !== 'number'
    ) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);
    if (candidate.exp <= now) {
      return null;
    }

    return {
      sub: candidate.sub,
      email: candidate.email,
      name: candidate.name,
      iat: candidate.iat,
      exp: candidate.exp,
    };
  } catch {
    return null;
  }
}

export const authMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('Authorization');
  let token: string | undefined;

  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) {
      token = match[1].trim();
    }
  }

  if (!token) {
    const queryToken = c.req.query('token');
    if (queryToken) {
      token = queryToken.trim();
    }
  }

  if (!token) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const payload = await verifyJwt(token, c.env.JWT_SECRET);
  if (!payload) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const userRecord = await c.env.DB.prepare(
    'SELECT id, status FROM users WHERE id = ? LIMIT 1'
  )
    .bind(payload.sub)
    .first<{ id: string; status: string }>();

  if (!userRecord || userRecord.status !== 'approved') {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  c.set('user', payload);
  await next();
};
