import type { Env } from '../types';

const BREVO_SMTP_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export async function sendBrevoEmail(
  env: Env,
  params: {
    toEmail: string;
    toName: string;
    subject: string;
    htmlContent: string;
  }
): Promise<void> {
  const response = await fetch(BREVO_SMTP_ENDPOINT, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: {
        name: sanitizeHeaderValue(env.APP_NAME),
        email: env.SENDER_EMAIL,
      },
      to: [
        {
          email: params.toEmail,
          name: sanitizeHeaderValue(params.toName),
        },
      ],
      subject: sanitizeHeaderValue(params.subject),
      htmlContent: params.htmlContent,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new Error(
      `Brevo email dispatch failed (${response.status}): ${errorText}`
    );
  }
}

export async function sendOwnerDirectSignupEmail(
  env: Env,
  data: { fullName: string; email: string; userId: string }
): Promise<void> {
  const safeName = escapeHtml(data.fullName);
  const safeEmail = escapeHtml(data.email);
  const safeUserId = escapeHtml(data.userId);

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;background:#111827;color:#ffffff;">
          <h1 style="margin:0;font-size:18px;font-weight:600;">New Direct 1-to-1 Sign-Up</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
            <tr>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:13px;color:#6b7280;width:150px;">Full Name</td>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#111827;">${safeName}</td>
            </tr>
            <tr>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:13px;color:#6b7280;">Email</td>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#111827;">${safeEmail}</td>
            </tr>
            <tr>
              <td style="padding:10px 0;font-size:13px;color:#6b7280;">Generated User ID</td>
              <td style="padding:10px 0;font-size:15px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-weight:700;color:#111827;letter-spacing:0.5px;">${safeUserId}</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  await sendBrevoEmail(env, {
    toEmail: env.OWNER_EMAIL,
    toName: `${env.APP_NAME} Owner`,
    subject: `[AyuraCalc] New Direct 1-to-1 Sign-Up: ${data.fullName}`,
    htmlContent,
  });
}

export async function sendOwnerAutoApprovalEmail(
  env: Env,
  data: {
    fullName: string;
    email: string;
    userId: string;
    approvalToken: string;
  }
): Promise<void> {
  const safeName = escapeHtml(data.fullName);
  const safeEmail = escapeHtml(data.email);
  const safeUserId = escapeHtml(data.userId);
  const grantUrl = `${env.BASE_URL.replace(/\/$/, '')}/api/admin/grant-access?token=${encodeURIComponent(data.approvalToken)}`;
  const safeGrantUrl = escapeHtml(grantUrl);

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;background:#111827;color:#ffffff;">
          <h1 style="margin:0;font-size:18px;font-weight:600;">Action Required: Approve Sign-Up</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#374151;">
            A new user has requested automated email access to AyuraCalc. Review the details below and click the button to approve their account and email their Access ID.
          </p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:24px;">
            <tr>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:13px;color:#6b7280;width:150px;">Full Name</td>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#111827;">${safeName}</td>
            </tr>
            <tr>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:13px;color:#6b7280;">Email</td>
              <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#111827;">${safeEmail}</td>
            </tr>
            <tr>
              <td style="padding:10px 0;font-size:13px;color:#6b7280;">Generated User ID</td>
              <td style="padding:10px 0;font-size:15px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-weight:700;color:#111827;letter-spacing:0.5px;">${safeUserId}</td>
            </tr>
          </table>
          <div style="text-align:center;margin:28px 0 8px;">
            <a href="${safeGrantUrl}" style="display:inline-block;padding:14px 32px;background-color:#059669;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;border-radius:8px;">Grant Access</a>
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  await sendBrevoEmail(env, {
    toEmail: env.OWNER_EMAIL,
    toName: `${env.APP_NAME} Owner`,
    subject: `[AyuraCalc] Action Required: Approve Sign-Up for ${data.fullName}`,
    htmlContent,
  });
}

export async function sendUserApprovedIdEmail(
  env: Env,
  data: { fullName: string; email: string; userId: string }
): Promise<void> {
  const safeName = escapeHtml(data.fullName);
  const safeUserId = escapeHtml(data.userId);

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;background:#111827;color:#ffffff;">
          <h1 style="margin:0;font-size:18px;font-weight:600;">Your AyuraCalc Access Is Approved</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#374151;">
            Hello ${safeName},
          </p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#374151;">
            Your AyuraCalc access request has been approved. Use the Access ID below to sign in to your account:
          </p>
          <div style="margin:20px 0;padding:18px;background-color:#f3f4f6;border:1px solid #d1d5db;border-radius:8px;text-align:center;">
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;margin-bottom:6px;">Your Access ID</div>
            <div style="font-size:24px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-weight:700;color:#111827;letter-spacing:1.5px;">${safeUserId}</div>
          </div>
          <p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:#6b7280;">
            Keep this ID private and share it only with people you trust.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  await sendBrevoEmail(env, {
    toEmail: data.email,
    toName: data.fullName,
    subject: 'Your AyuraCalc Access ID',
    htmlContent,
  });
}

export async function sendContactOtpEmail(
  env: Env,
  data: {
    targetEmail: string;
    targetName: string;
    requesterName: string;
    requesterId: string;
    otpCode: string;
    ttlMinutes: number;
  }
): Promise<void> {
  const safeTargetName = escapeHtml(data.targetName);
  const safeRequesterName = escapeHtml(data.requesterName);
  const safeRequesterId = escapeHtml(data.requesterId);
  const safeOtpCode = escapeHtml(data.otpCode);
  const safeTtlMinutes = escapeHtml(String(data.ttlMinutes));

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;background:#111827;color:#ffffff;">
          <h1 style="margin:0;font-size:18px;font-weight:600;">Contact Verification Code</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#374151;">
            Hello ${safeTargetName},
          </p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#374151;">
            <strong>${safeRequesterName}</strong> (<span style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;">${safeRequesterId}</span>) wants to add you as a contact on AyuraCalc.
          </p>
          <div style="margin:20px 0;padding:18px;background-color:#f3f4f6;border:1px solid #d1d5db;border-radius:8px;text-align:center;">
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;margin-bottom:6px;">Verification Code</div>
            <div style="font-size:28px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-weight:700;color:#111827;letter-spacing:4px;">${safeOtpCode}</div>
            <div style="font-size:12px;color:#6b7280;margin-top:8px;">Valid for ${safeTtlMinutes} minutes</div>
          </div>
          <p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:#6b7280;">
            Share this code back with ${safeRequesterName} only if you consent to connecting. If you did not expect this request, you can safely ignore this email.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  await sendBrevoEmail(env, {
    toEmail: data.targetEmail,
    toName: data.targetName,
    subject: 'AyuraCalc Contact Verification Code',
    htmlContent,
  });
}
