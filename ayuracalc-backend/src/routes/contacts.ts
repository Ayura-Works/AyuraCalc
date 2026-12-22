import { Hono } from 'hono';
import type { AppContext, ContactRequestRow } from '../types';
import { authMiddleware, generateOtp } from '../utils/auth';
import { sendContactOtpEmail } from '../utils/brevo';

interface ContactJoinRow {
  id: string;
  full_name: string;
  last_seen_at: number;
}

interface TargetUserRow {
  id: string;
  full_name: string;
  email: string;
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export const contactRoutes = new Hono<AppContext>();

contactRoutes.use('/api/contacts', authMiddleware);
contactRoutes.use('/api/contacts/*', authMiddleware);

contactRoutes.get('/api/contacts', async (c) => {
  const user = c.get('user');

  const queryResult = await c.env.DB.prepare(
    `SELECT u.id, u.full_name, u.last_seen_at
     FROM contacts ct
     INNER JOIN users u ON u.id = ct.contact_id
     WHERE ct.user_id = ? AND u.status = 'approved'
     ORDER BY u.full_name ASC`
  )
    .bind(user.sub)
    .all<ContactJoinRow>();

  const rows = queryResult.results ?? [];

  const onlineSet = new Set<string>();
  try {
    const hubStub = c.env.VAULT_HUB.get(
      c.env.VAULT_HUB.idFromName('global-hub')
    );
    const presenceRes = await hubStub.fetch('http://do/presence');
    if (presenceRes.ok) {
      const data = (await presenceRes.json()) as {
        onlineUserIds?: unknown;
      };
      if (Array.isArray(data.onlineUserIds)) {
        for (const id of data.onlineUserIds) {
          if (typeof id === 'string') {
            onlineSet.add(id);
          }
        }
      }
    }
  } catch {
    // Presence lookup failure degrades gracefully to offline state.
  }

  return c.json(
    {
      contacts: rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        lastSeenAt: r.last_seen_at,
        in03404Mode: onlineSet.has(r.id),
      })),
    },
    200
  );
});

contactRoutes.post('/api/contacts/request', async (c) => {
  const user = c.get('user');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body.' }, 400);
  }

  if (typeof body !== 'object' || body === null) {
    return c.json({ error: 'Invalid request payload.' }, 400);
  }

  const raw = body as Record<string, unknown>;
  const targetUserId =
    typeof raw.targetUserId === 'string'
      ? raw.targetUserId.trim().toUpperCase()
      : '';

  if (!targetUserId) {
    return c.json({ error: 'Target User ID is required.' }, 400);
  }

  if (targetUserId === user.sub) {
    return c.json({ error: 'You cannot add yourself as a contact.' }, 400);
  }

  const target = await c.env.DB.prepare(
    `SELECT id, full_name, email
     FROM users
     WHERE id = ? AND status = 'approved'
     LIMIT 1`
  )
    .bind(targetUserId)
    .first<TargetUserRow>();

  if (!target) {
    return c.json({ error: 'User not found.' }, 404);
  }

  const existingContact = await c.env.DB.prepare(
    'SELECT 1 AS exists_flag FROM contacts WHERE user_id = ? AND contact_id = ? LIMIT 1'
  )
    .bind(user.sub, targetUserId)
    .first<{ exists_flag: number }>();

  if (existingContact) {
    return c.json({ error: 'Already in your contacts.' }, 409);
  }

  const parsedTtl = Number.parseInt(c.env.OTP_TTL_MINUTES || '10', 10);
  const ttlMinutes =
    Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 10;
  const otpCode = generateOtp();
  const now = Date.now();
  const expiresAt = now + ttlMinutes * 60_000;
  const requestId = crypto.randomUUID();

  await c.env.DB.prepare(
    `INSERT INTO contact_requests (id, requester_id, target_id, otp_code, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(requester_id, target_id) DO UPDATE SET
       otp_code = excluded.otp_code,
       expires_at = excluded.expires_at,
       created_at = excluded.created_at`
  )
    .bind(requestId, user.sub, targetUserId, otpCode, expiresAt, now)
    .run();

  try {
    await sendContactOtpEmail(c.env, {
      targetEmail: target.email,
      targetName: target.full_name,
      requesterName: user.name,
      requesterId: user.sub,
      otpCode,
      ttlMinutes,
    });
  } catch {
    return c.json(
      { error: 'Failed to send verification code email. Please try again.' },
      502
    );
  }

  try {
    const hubStub = c.env.VAULT_HUB.get(
      c.env.VAULT_HUB.idFromName('global-hub')
    );
    await hubStub.fetch('http://do/notify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUserId,
        requesterId: user.sub,
        requesterName: user.name,
        otpCode,
        expiresAt,
      }),
    });
  } catch {
    // Email delivery already succeeded; DO real-time push is best-effort.
  }

  return c.json(
    {
      success: true,
      targetName: target.full_name,
      expiresAt,
    },
    200
  );
});

contactRoutes.post('/api/contacts/verify', async (c) => {
  const user = c.get('user');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body.' }, 400);
  }

  if (typeof body !== 'object' || body === null) {
    return c.json({ error: 'Invalid request payload.' }, 400);
  }

  const raw = body as Record<string, unknown>;
  const targetUserId =
    typeof raw.targetUserId === 'string'
      ? raw.targetUserId.trim().toUpperCase()
      : '';
  const otpCode =
    typeof raw.otpCode === 'string' ? raw.otpCode.trim() : '';

  if (!targetUserId || !otpCode) {
    return c.json(
      { error: 'Target User ID and OTP code are required.' },
      400
    );
  }

  const row = await c.env.DB.prepare(
    `SELECT * FROM contact_requests
     WHERE requester_id = ? AND target_id = ?
     LIMIT 1`
  )
    .bind(user.sub, targetUserId)
    .first<ContactRequestRow>();

  if (!row) {
    return c.json({ error: 'No pending contact request found.' }, 404);
  }

  const now = Date.now();
  if (row.expires_at < now) {
    await c.env.DB.prepare('DELETE FROM contact_requests WHERE id = ?')
      .bind(row.id)
      .run();
    return c.json({ error: 'OTP has expired. Request a new one.' }, 400);
  }

  if (!timingSafeEqualString(row.otp_code, otpCode)) {
    return c.json({ error: 'Invalid OTP code.' }, 400);
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)'
    ).bind(user.sub, targetUserId, now),
    c.env.DB.prepare(
      'INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)'
    ).bind(targetUserId, user.sub, now),
    c.env.DB.prepare('DELETE FROM contact_requests WHERE id = ?').bind(row.id),
  ]);

  return c.json(
    {
      success: true,
      message: 'Contact added mutually.',
    },
    200
  );
});
