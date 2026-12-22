import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppContext } from './types';
import { verifyJwt } from './utils/auth';
import { authRoutes } from './routes/auth';
import { contactRoutes } from './routes/contacts';
import { mediaRoutes } from './routes/media';

const app = new Hono<AppContext>();

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })
);

app.get('/health', (c) => {
  return c.json({ ok: true, app: c.env.APP_NAME }, 200);
});

app.route('/', authRoutes);
app.route('/', contactRoutes);
app.route('/', mediaRoutes);

app.get('/ws', async (c) => {
  const upgradeHeader = c.req.header('Upgrade');
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade.' }, 426);
  }

  const token = c.req.query('token')?.trim();
  if (!token) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const payload = await verifyJwt(token, c.env.JWT_SECRET);
  if (!payload) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const userRecord = await c.env.DB.prepare(
    'SELECT id, full_name, status FROM users WHERE id = ? LIMIT 1'
  )
    .bind(payload.sub)
    .first<{ id: string; full_name: string; status: string }>();

  if (!userRecord || userRecord.status !== 'approved') {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const hubId = c.env.VAULT_HUB.idFromName('global-hub');
  const hubStub = c.env.VAULT_HUB.get(hubId);

  const forwardHeaders = new Headers(c.req.raw.headers);
  forwardHeaders.set('X-User-Id', payload.sub);
  forwardHeaders.set('X-User-Name', userRecord.full_name || payload.name);

  const forwardRequest = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers: forwardHeaders,
  });

  return hubStub.fetch(forwardRequest);
});

app.notFound((c) => {
  return c.json({ error: 'Not Found' }, 404);
});

app.onError((err, c) => {
  console.error('Unhandled worker error:', err);
  return c.json({ error: 'Internal Server Error' }, 500);
});

export default app;
export { VaultHub } from './durable-objects/VaultHub';
