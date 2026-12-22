import { Hono } from 'hono';
import type { AppContext, MediaFileRow, MessageRow } from '../types';
import { authMiddleware } from '../utils/auth';

// ~700 KB raw binary (~955 KB base64) stays safely below Cloudflare D1's 1 MB row limit.
const MAX_MEDIA_BYTES = 700 * 1024;
const BASE64_CHUNK_SIZE = 0x8000;
type AllowedMediaType = 'image' | 'video' | 'audio';

interface DeletableMessageRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  media_key: string | null;
}

function isAllowedMediaType(value: string): value is AllowedMediaType {
  return value === 'image' || value === 'video' || value === 'audio';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];

  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    let binary = '';
    for (let i = 0; i < slice.length; i++) {
      binary += String.fromCharCode(slice[i]);
    }
    chunks.push(binary);
  }

  return btoa(chunks.join(''));
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const mediaRoutes = new Hono<AppContext>();

mediaRoutes.use('/api/media/*', authMiddleware);
mediaRoutes.use('/api/messages/*', authMiddleware);

mediaRoutes.post('/api/media/upload', async (c) => {
  const user = c.get('user');

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: 'Expected multipart/form-data request.' }, 400);
  }

  const fileEntry = formData.get('file');
  const recipientRaw = formData.get('recipientId');
  const msgTypeRaw = formData.get('msgType');

  if (
    !(fileEntry instanceof File) ||
    typeof recipientRaw !== 'string' ||
    typeof msgTypeRaw !== 'string'
  ) {
    return c.json(
      { error: 'file, recipientId, and msgType fields are required.' },
      400
    );
  }

  const recipientId = recipientRaw.trim().toUpperCase();
  const msgType = msgTypeRaw.trim().toLowerCase();

  if (!recipientId || !isAllowedMediaType(msgType)) {
    return c.json(
      { error: 'Invalid recipientId or msgType (must be image, video, or audio).' },
      400
    );
  }

  if (fileEntry.size <= 0 || fileEntry.size > MAX_MEDIA_BYTES) {
    return c.json(
      { error: 'File must be non-empty and 700 KB or smaller.' },
      400
    );
  }

  const rawMime = fileEntry.type.trim().toLowerCase();
  const isAudioFallback =
    msgType === 'audio' &&
    (rawMime === 'application/octet-stream' || rawMime === 'video/webm');

  if (!rawMime.startsWith(`${msgType}/`) && !isAudioFallback) {
    return c.json(
      { error: `File MIME type "${rawMime || 'unknown'}" does not match msgType "${msgType}".` },
      400
    );
  }

  const contactLink = await c.env.DB.prepare(
    'SELECT 1 AS exists_flag FROM contacts WHERE user_id = ? AND contact_id = ? LIMIT 1'
  )
    .bind(user.sub, recipientId)
    .first<{ exists_flag: number }>();

  if (!contactLink) {
    return c.json(
      { error: 'Recipient is not in your contacts.' },
      403
    );
  }

  const sortedPair = [user.sub, recipientId].sort().join('_');
  const mediaKey = `media/${sortedPair}/${crypto.randomUUID()}`;
  const mediaMime = rawMime || 'application/octet-stream';
  const dataBase64 = arrayBufferToBase64(await fileEntry.arrayBuffer());
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT INTO media_files (media_key, sender_id, recipient_id, mime_type, data_base64, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(mediaKey, user.sub, recipientId, mediaMime, dataBase64, now)
    .run();

  return c.json({ mediaKey, mediaMime }, 201);
});

mediaRoutes.get('/api/media/*', async (c) => {
  const user = c.get('user');
  const rawKey = c.req.path.replace(/^\/api\/media\//, '');

  let mediaKey: string;
  try {
    mediaKey = decodeURIComponent(rawKey);
  } catch {
    return c.json({ error: 'Invalid media key encoding.' }, 400);
  }

  if (!mediaKey || mediaKey.includes('..')) {
    return c.json({ error: 'Invalid media key.' }, 400);
  }

  const fileRow = await c.env.DB.prepare(
    `SELECT sender_id, recipient_id, mime_type, data_base64
     FROM media_files
     WHERE media_key = ?
     LIMIT 1`
  )
    .bind(mediaKey)
    .first<Pick<MediaFileRow, 'sender_id' | 'recipient_id' | 'mime_type' | 'data_base64'>>();

  if (!fileRow) {
    return c.json({ error: 'Media not found.' }, 404);
  }

  if (user.sub !== fileRow.sender_id && user.sub !== fileRow.recipient_id) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const bytes = base64ToUint8Array(fileRow.data_base64);

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': fileRow.mime_type || 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

mediaRoutes.get('/api/messages/unread-check', async (c) => {
  const user = c.get('user');

  const row = await c.env.DB.prepare(
    'SELECT COUNT(*) AS count FROM messages WHERE recipient_id = ? AND is_delivered = 0'
  )
    .bind(user.sub)
    .first<{ count: number | string }>();

  return c.json(
    {
      hasUnread: Number(row?.count ?? 0) > 0,
    },
    200
  );
});

mediaRoutes.get('/api/messages/:contactId', async (c) => {
  const user = c.get('user');
  const contactId = c.req.param('contactId').trim().toUpperCase();

  if (!contactId) {
    return c.json({ error: 'Invalid contact ID.' }, 400);
  }

  const contactLink = await c.env.DB.prepare(
    'SELECT 1 AS exists_flag FROM contacts WHERE user_id = ? AND contact_id = ? LIMIT 1'
  )
    .bind(user.sub, contactId)
    .first<{ exists_flag: number }>();

  if (!contactLink) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const result = await c.env.DB.prepare(
    `SELECT * FROM messages
     WHERE (sender_id = ? AND recipient_id = ?)
        OR (sender_id = ? AND recipient_id = ?)
     ORDER BY created_at ASC
     LIMIT 100`
  )
    .bind(user.sub, contactId, contactId, user.sub)
    .all<MessageRow>();

  await c.env.DB.prepare(
    `UPDATE messages
     SET is_delivered = 1
     WHERE sender_id = ? AND recipient_id = ? AND is_delivered = 0`
  )
    .bind(contactId, user.sub)
    .run();

  return c.json(
    {
      messages: result.results ?? [],
    },
    200
  );
});

mediaRoutes.delete('/api/messages/:messageId', async (c) => {
  const user = c.get('user');
  const messageId = c.req.param('messageId').trim();

  if (!messageId) {
    return c.json({ error: 'Message ID is required.' }, 400);
  }

  const row = await c.env.DB.prepare(
    'SELECT id, sender_id, recipient_id, media_key FROM messages WHERE id = ? LIMIT 1'
  )
    .bind(messageId)
    .first<DeletableMessageRow>();

  if (!row) {
    return c.json({ error: 'Message not found.' }, 404);
  }

  if (row.sender_id !== user.sub && row.recipient_id !== user.sub) {
    return c.json(
      { error: 'You are not a participant in this conversation.' },
      403
    );
  }

  const statements: D1PreparedStatement[] = [];
  if (row.media_key) {
    statements.push(
      c.env.DB.prepare('DELETE FROM media_files WHERE media_key = ?').bind(
        row.media_key
      )
    );
  }
  statements.push(
    c.env.DB.prepare(
      'DELETE FROM messages WHERE id = ? AND (sender_id = ? OR recipient_id = ?)'
    ).bind(row.id, user.sub, user.sub)
  );

  await c.env.DB.batch(statements);

  try {
    const hubStub = c.env.VAULT_HUB.get(
      c.env.VAULT_HUB.idFromName('global-hub')
    );
    await hubStub.fetch('http://do/notify-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: row.id,
        senderId: row.sender_id,
        recipientId: row.recipient_id,
      }),
    });
  } catch {
    // Permanent deletion already succeeded; DO broadcast is best-effort.
  }

  return c.json({ success: true, messageId: row.id }, 200);
});
