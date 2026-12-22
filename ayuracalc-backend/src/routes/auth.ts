import { Hono } from 'hono';
import type { AppContext, UserRow } from '../types';
import {
  generateSecureToken,
  generateUserId,
  signJwt,
} from '../utils/auth';
import {
  escapeHtml,
  sendOwnerAutoApprovalEmail,
  sendOwnerDirectSignupEmail,
  sendUserApprovedIdEmail,
} from '../utils/brevo';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ID_GENERATION_ATTEMPTS = 5;

function renderAdminHtml(params: {
  title: string;
  heading: string;
  bodyHtml: string;
  accentColor: string;
}): string {
  const safeTitle = escapeHtml(params.title);
  const safeHeading = escapeHtml(params.heading);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;padding:32px 16px;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <main style="max-width:520px;margin:48px auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,0.06);">
      <div style="height:6px;background-color:${params.accentColor};"></div>
      <div style="padding:28px 32px;">
        <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#111827;">${safeHeading}</h1>
        <div style="font-size:15px;line-height:1.6;color:#374151;">
          ${params.bodyHtml}
        </div>
      </div>
    </main>
  </body>
</html>`;
}

export const authRoutes = new Hono<AppContext>();

authRoutes.post('/api/auth/signup', async (c) => {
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
  const fullName =
    typeof raw.fullName === 'string' ? raw.fullName.trim() : '';
  const email =
    typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  const deliveryMethod = raw.deliveryMethod;

  if (!fullName || fullName.length > 120) {
    return c.json(
      { error: 'Full name is required and must be 120 characters or fewer.' },
      400
    );
  }

  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return c.json({ error: 'A valid email address is required.' }, 400);
  }

  if (deliveryMethod !== 'direct' && deliveryMethod !== 'auto_email') {
    return c.json(
      { error: 'Delivery method must be either "direct" or "auto_email".' },
      400
    );
  }

  const existingByEmail = await c.env.DB.prepare(
    'SELECT id FROM users WHERE email = ? LIMIT 1'
  )
    .bind(email)
    .first<{ id: string }>();

  if (existingByEmail) {
    return c.json(
      { error: 'An account with this email already exists.' },
      409
    );
  }

  let userId: string | null = null;
  for (let attempt = 0; attempt < MAX_ID_GENERATION_ATTEMPTS; attempt++) {
    const candidate = generateUserId();
    const collision = await c.env.DB.prepare(
      'SELECT id FROM users WHERE id = ? LIMIT 1'
    )
      .bind(candidate)
      .first<{ id: string }>();
    if (!collision) {
      userId = candidate;
      break;
    }
  }

  if (!userId) {
    return c.json(
      { error: 'Could not allocate a unique Access ID. Please try again.' },
      500
    );
  }

  const now = Date.now();

  if (deliveryMethod === 'direct') {
    try {
      await c.env.DB.prepare(
        `INSERT INTO users (
          id, full_name, email, delivery_method, status,
          approval_token, approval_token_used, last_seen_at, created_at, approved_at
        ) VALUES (?, ?, ?, 'direct', 'approved', NULL, 0, 0, ?, ?)`
      )
        .bind(userId, fullName, email, now, now)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE') && msg.includes('email')) {
        return c.json(
          { error: 'An account with this email already exists.' },
          409
        );
      }
      throw err;
    }

    try {
      await sendOwnerDirectSignupEmail(c.env, { fullName, email, userId });
    } catch {
      await c.env.DB.prepare('DELETE FROM users WHERE id = ?')
        .bind(userId)
        .run();
      return c.json(
        { error: 'Failed to notify the app owner. Please try again.' },
        502
      );
    }

    return c.json(
      {
        success: true,
        deliveryMethod: 'direct' as const,
        message:
          'Sign-up recorded. Contact the app owner directly to receive your Access ID.',
      },
      201
    );
  }

  const approvalToken = generateSecureToken(32);

  try {
    await c.env.DB.prepare(
      `INSERT INTO users (
        id, full_name, email, delivery_method, status,
        approval_token, approval_token_used, last_seen_at, created_at, approved_at
      ) VALUES (?, ?, ?, 'auto_email', 'pending', ?, 0, 0, ?, NULL)`
    )
      .bind(userId, fullName, email, approvalToken, now)
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE') && msg.includes('email')) {
      return c.json(
        { error: 'An account with this email already exists.' },
        409
      );
    }
    throw err;
  }

  try {
    await sendOwnerAutoApprovalEmail(c.env, {
      fullName,
      email,
      userId,
      approvalToken,
    });
  } catch {
    await c.env.DB.prepare('DELETE FROM users WHERE id = ?')
      .bind(userId)
      .run();
    return c.json(
      { error: 'Failed to submit approval request email. Please try again.' },
      502
    );
  }

  return c.json(
    {
      success: true,
      deliveryMethod: 'auto_email' as const,
      message:
        'Sign-up submitted. Your Access ID will be emailed automatically once approved.',
    },
    201
  );
});

authRoutes.get('/api/admin/grant-access', async (c) => {
  const token = c.req.query('token')?.trim();

  if (!token) {
    return c.html(
      renderAdminHtml({
        title: 'Missing Approval Token',
        heading: 'Invalid Request',
        bodyHtml: '<p style="margin:0;">Missing approval token in the link.</p>',
        accentColor: '#dc2626',
      }),
      400
    );
  }

  const user = await c.env.DB.prepare(
    'SELECT * FROM users WHERE approval_token = ? LIMIT 1'
  )
    .bind(token)
    .first<UserRow>();

  if (!user) {
    return c.html(
      renderAdminHtml({
        title: 'Invalid Approval Link',
        heading: 'Approval Link Not Found',
        bodyHtml: '<p style="margin:0;">Invalid approval link.</p>',
        accentColor: '#dc2626',
      }),
      404
    );
  }

  if (user.approval_token_used === 1 || user.status === 'approved') {
    return c.html(
      renderAdminHtml({
        title: 'Approval Link Already Used',
        heading: 'Already Processed',
        bodyHtml:
          '<p style="margin:0;">This approval link has already been used.</p>',
        accentColor: '#d97706',
      }),
      400
    );
  }

  if (user.status === 'revoked') {
    return c.html(
      renderAdminHtml({
        title: 'Account Revoked',
        heading: 'Cannot Grant Access',
        bodyHtml: '<p style="margin:0;">This account has been revoked.</p>',
        accentColor: '#dc2626',
      }),
      403
    );
  }

  const now = Date.now();
  const updateResult = await c.env.DB.prepare(
    `UPDATE users
     SET status = 'approved', approval_token_used = 1, approved_at = ?
     WHERE id = ? AND approval_token_used = 0 AND status = 'pending'`
  )
    .bind(now, user.id)
    .run();

  if ((updateResult.meta.changes ?? 0) === 0) {
    return c.html(
      renderAdminHtml({
        title: 'Approval Link Already Used',
        heading: 'Already Processed',
        bodyHtml:
          '<p style="margin:0;">This approval link has already been used.</p>',
        accentColor: '#d97706',
      }),
      400
    );
  }

  try {
    await sendUserApprovedIdEmail(c.env, {
      fullName: user.full_name,
      email: user.email,
      userId: user.id,
    });
  } catch {
    await c.env.DB.prepare(
      `UPDATE users
       SET status = 'pending', approval_token_used = 0, approved_at = NULL
       WHERE id = ?`
    )
      .bind(user.id)
      .run();

    return c.html(
      renderAdminHtml({
        title: 'Email Delivery Failed',
        heading: 'Approval Reverted',
        bodyHtml:
          '<p style="margin:0;">Could not email the user their Access ID via Brevo. The approval was rolled back so you can retry this link.</p>',
        accentColor: '#dc2626',
      }),
      502
    );
  }

  const safeFullName = escapeHtml(user.full_name);
  const safeEmail = escapeHtml(user.email);

  return c.html(
    renderAdminHtml({
      title: 'Access Granted - AyuraCalc',
      heading: 'Access Granted',
      bodyHtml: `<p style="margin:0 0 12px;">Access has been granted for <strong>${safeFullName}</strong> (${safeEmail}).</p>
        <p style="margin:0;">Their AyuraCalc Access ID has been emailed to them automatically.</p>`,
      accentColor: '#059669',
    }),
    200
  );
});

authRoutes.post('/api/auth/login', async (c) => {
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
  const userId =
    typeof raw.userId === 'string' ? raw.userId.trim().toUpperCase() : '';

  if (!userId) {
    return c.json({ error: 'Invalid Access ID.' }, 401);
  }

  const user = await c.env.DB.prepare(
    'SELECT * FROM users WHERE id = ? LIMIT 1'
  )
    .bind(userId)
    .first<UserRow>();

  if (!user) {
    return c.json({ error: 'Invalid Access ID.' }, 401);
  }

  if (user.status === 'pending') {
    return c.json(
      { error: 'Your account is pending owner approval.' },
      403
    );
  }

  if (user.status !== 'approved') {
    return c.json({ error: 'Access denied.' }, 403);
  }

  const now = Date.now();
  await c.env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?')
    .bind(now, user.id)
    .run();

  const token = await signJwt(
    {
      sub: user.id,
      email: user.email,
      name: user.full_name,
    },
    c.env.JWT_SECRET
  );

  return c.json(
    {
      token,
      user: {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
      },
    },
    200
  );
});
