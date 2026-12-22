import { DurableObject } from 'cloudflare:workers';
import type {
  Env,
  MessageRow,
  WsClientMessage,
  WsServerMessage,
} from '../types';

interface WsAttachment {
  userId: string;
  userName: string;
}

interface NotifyOtpPayload {
  targetUserId: string;
  requesterId: string;
  requesterName: string;
  otpCode: string;
  expiresAt: number;
}

interface NotifyDeletePayload {
  messageId: string;
  senderId: string;
  recipientId: string;
}

interface DeletableMessageRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  media_key: string | null;
}

interface ContactIdRow {
  contact_id: string;
}

const VALID_MSG_TYPES = new Set(['text', 'image', 'video', 'audio']);

export class VaultHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/presence') {
      const uniqueIds = new Set<string>();
      for (const ws of this.ctx.getWebSockets()) {
        const attachment = ws.deserializeAttachment() as WsAttachment | null;
        if (attachment?.userId) {
          uniqueIds.add(attachment.userId);
        }
      }
      return Response.json({ onlineUserIds: Array.from(uniqueIds) });
    }

    if (request.method === 'POST' && url.pathname === '/notify-otp') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json(
          { error: 'Invalid JSON payload.' },
          { status: 400 }
        );
      }

      if (!this.isValidNotifyOtpPayload(body)) {
        return Response.json(
          { error: 'Missing or invalid OTP notification fields.' },
          { status: 400 }
        );
      }

      const targetUserId = body.targetUserId.trim().toUpperCase();
      const sockets = this.ctx.getWebSockets(targetUserId);

      if (sockets.length > 0) {
        const alert: WsServerMessage = {
          type: 'otp_alert',
          requesterId: body.requesterId,
          requesterName: body.requesterName,
          otpCode: body.otpCode,
          expiresAt: body.expiresAt,
        };
        for (const socket of sockets) {
          this.sendJson(socket, alert);
        }
      }

      return Response.json({ delivered: sockets.length > 0 });
    }

    if (request.method === 'POST' && url.pathname === '/notify-delete') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json(
          { error: 'Invalid JSON payload.' },
          { status: 400 }
        );
      }

      if (!this.isValidNotifyDeletePayload(body)) {
        return Response.json(
          { error: 'Missing or invalid delete notification fields.' },
          { status: 400 }
        );
      }

      const messageId = body.messageId.trim();
      const senderId = body.senderId.trim().toUpperCase();
      const recipientId = body.recipientId.trim().toUpperCase();

      this.broadcastMessageDeleted(messageId, senderId, recipientId);

      return Response.json({ ok: true });
    }

    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader && upgradeHeader.toLowerCase() === 'websocket') {
      const userId = request.headers.get('X-User-Id')?.trim();
      const userName = request.headers.get('X-User-Name')?.trim() || 'User';

      if (!userId) {
        return new Response('Missing X-User-Id', { status: 400 });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server, [userId]);
      server.serializeAttachment({
        userId,
        userName,
      } satisfies WsAttachment);

      await this.broadcastPresenceToContacts(userId, true);

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    return new Response('Not Found', { status: 404 });
  }

  async webSocketMessage(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer
  ): Promise<void> {
    const attachment = ws.deserializeAttachment() as WsAttachment | null;
    if (!attachment?.userId) {
      try {
        ws.close(1008, 'Unauthenticated socket');
      } catch {
        // Socket is already closed or invalid.
      }
      return;
    }

    const { userId, userName } = attachment;

    let textPayload: string;
    if (typeof rawMessage === 'string') {
      textPayload = rawMessage;
    } else {
      textPayload = new TextDecoder().decode(rawMessage);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(textPayload);
    } catch {
      this.sendJson(ws, { type: 'error', message: 'Invalid JSON payload' });
      return;
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as Record<string, unknown>).type !== 'string'
    ) {
      this.sendJson(ws, { type: 'error', message: 'Invalid message format' });
      return;
    }

    const msg = parsed as WsClientMessage;

    switch (msg.type) {
      case 'ping': {
        this.sendJson(ws, { type: 'pong' });
        return;
      }

      case 'chat_message': {
        await this.handleChatMessage(ws, userId, msg);
        return;
      }

      case 'delete_message': {
        await this.handleDeleteMessage(ws, userId, msg);
        return;
      }

      case 'call_offer': {
        await this.handleCallOffer(ws, userId, userName, msg);
        return;
      }

      case 'call_answer': {
        const targetId =
          typeof msg.to === 'string' ? msg.to.trim().toUpperCase() : '';
        if (!targetId || typeof msg.sdp !== 'string' || !msg.sdp) {
          this.sendJson(ws, {
            type: 'error',
            message: 'Invalid call_answer payload.',
          });
          return;
        }
        const targetSockets = this.ctx.getWebSockets(targetId);
        for (const targetWs of targetSockets) {
          this.sendJson(targetWs, {
            type: 'call_answer',
            from: userId,
            sdp: msg.sdp,
          });
        }
        return;
      }

      case 'call_ice': {
        const targetId =
          typeof msg.to === 'string' ? msg.to.trim().toUpperCase() : '';
        if (
          !targetId ||
          typeof msg.candidate !== 'object' ||
          msg.candidate === null
        ) {
          this.sendJson(ws, {
            type: 'error',
            message: 'Invalid call_ice payload.',
          });
          return;
        }
        const targetSockets = this.ctx.getWebSockets(targetId);
        for (const targetWs of targetSockets) {
          this.sendJson(targetWs, {
            type: 'call_ice',
            from: userId,
            candidate: msg.candidate,
          });
        }
        return;
      }

      case 'call_hangup': {
        const targetId =
          typeof msg.to === 'string' ? msg.to.trim().toUpperCase() : '';
        if (!targetId) {
          this.sendJson(ws, {
            type: 'error',
            message: 'Invalid call_hangup payload.',
          });
          return;
        }
        const targetSockets = this.ctx.getWebSockets(targetId);
        const reason =
          typeof msg.reason === 'string' ? msg.reason : undefined;
        for (const targetWs of targetSockets) {
          this.sendJson(targetWs, {
            type: 'call_hangup',
            from: userId,
            reason,
          });
        }
        return;
      }

      default: {
        this.sendJson(ws, {
          type: 'error',
          message: 'Unsupported message type.',
        });
      }
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean
  ): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleChatMessage(
    ws: WebSocket,
    userId: string,
    msg: Extract<WsClientMessage, { type: 'chat_message' }>
  ): Promise<void> {
    const targetId =
      typeof msg.to === 'string' ? msg.to.trim().toUpperCase() : '';
    const msgType = msg.msgType;

    if (!targetId || typeof msgType !== 'string' || !VALID_MSG_TYPES.has(msgType)) {
      this.sendJson(ws, {
        type: 'error',
        message: 'Invalid chat_message recipient or msgType.',
      });
      return;
    }

    if (msgType === 'text') {
      if (typeof msg.body !== 'string' || msg.body.trim().length === 0) {
        this.sendJson(ws, {
          type: 'error',
          message: 'Text messages require a non-empty body.',
        });
        return;
      }
    } else {
      if (typeof msg.mediaKey !== 'string' || msg.mediaKey.trim().length === 0) {
        this.sendJson(ws, {
          type: 'error',
          message: 'Media messages require a valid mediaKey.',
        });
        return;
      }
    }

    const isContact = await this.isMutualContact(userId, targetId);
    if (!isContact) {
      this.sendJson(ws, {
        type: 'error',
        message: 'Recipient is not in your contacts.',
      });
      return;
    }

    const recipientSockets = this.ctx.getWebSockets(targetId);
    const isRecipientOnline = recipientSockets.length > 0;

    const message: MessageRow = {
      id: crypto.randomUUID(),
      sender_id: userId,
      recipient_id: targetId,
      msg_type: msgType,
      body: typeof msg.body === 'string' ? msg.body : null,
      media_key: typeof msg.mediaKey === 'string' ? msg.mediaKey.trim() : null,
      media_mime:
        typeof msg.mediaMime === 'string' ? msg.mediaMime.trim() : null,
      is_delivered: isRecipientOnline ? 1 : 0,
      created_at: Date.now(),
    };

    try {
      await this.env.DB.prepare(
        `INSERT INTO messages (
          id, sender_id, recipient_id, msg_type, body, media_key, media_mime, is_delivered, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          message.id,
          message.sender_id,
          message.recipient_id,
          message.msg_type,
          message.body,
          message.media_key,
          message.media_mime,
          message.is_delivered,
          message.created_at
        )
        .run();
    } catch {
      this.sendJson(ws, {
        type: 'error',
        message: 'Failed to persist message.',
      });
      return;
    }

    if (isRecipientOnline) {
      for (const recipientWs of recipientSockets) {
        this.sendJson(recipientWs, {
          type: 'chat_message',
          message,
        });
      }
    }

    const tempId = typeof msg.tempId === 'string' ? msg.tempId : undefined;

    this.sendJson(ws, {
      type: 'message_ack',
      messageId: message.id,
      tempId,
      delivered: isRecipientOnline,
    });

    const senderSockets = this.ctx.getWebSockets(userId);
    for (const senderWs of senderSockets) {
      if (senderWs !== ws) {
        this.sendJson(senderWs, {
          type: 'chat_message',
          message,
          tempId,
        });
      }
    }
  }

  private async handleDeleteMessage(
    ws: WebSocket,
    userId: string,
    msg: Extract<WsClientMessage, { type: 'delete_message' }>
  ): Promise<void> {
    const messageId =
      typeof msg.messageId === 'string' ? msg.messageId.trim() : '';

    if (!messageId) {
      this.sendJson(ws, {
        type: 'error',
        message: 'Invalid messageId.',
      });
      return;
    }

    const row = await this.env.DB.prepare(
      'SELECT id, sender_id, recipient_id, media_key FROM messages WHERE id = ? LIMIT 1'
    )
      .bind(messageId)
      .first<DeletableMessageRow>();

    if (!row || (row.sender_id !== userId && row.recipient_id !== userId)) {
      this.sendJson(ws, {
        type: 'error',
        message: 'Not authorized to delete this message.',
      });
      return;
    }

    try {
      const statements: D1PreparedStatement[] = [];
      if (row.media_key) {
        statements.push(
          this.env.DB.prepare(
            'DELETE FROM media_files WHERE media_key = ?'
          ).bind(row.media_key)
        );
      }
      statements.push(
        this.env.DB.prepare(
          'DELETE FROM messages WHERE id = ? AND (sender_id = ? OR recipient_id = ?)'
        ).bind(row.id, userId, userId)
      );

      await this.env.DB.batch(statements);
    } catch {
      this.sendJson(ws, {
        type: 'error',
        message: 'Failed to delete message.',
      });
      return;
    }

    this.broadcastMessageDeleted(row.id, row.sender_id, row.recipient_id);
  }

  private async handleCallOffer(
    ws: WebSocket,
    userId: string,
    userName: string,
    msg: Extract<WsClientMessage, { type: 'call_offer' }>
  ): Promise<void> {
    const targetId =
      typeof msg.to === 'string' ? msg.to.trim().toUpperCase() : '';

    if (
      !targetId ||
      (msg.callType !== 'voice' && msg.callType !== 'video') ||
      typeof msg.sdp !== 'string' ||
      msg.sdp.length === 0
    ) {
      this.sendJson(ws, {
        type: 'call_error',
        to: targetId,
        code: 'INVALID_TARGET',
        message: 'Invalid call offer parameters.',
      });
      return;
    }

    const isContact = await this.isMutualContact(userId, targetId);
    if (!isContact) {
      this.sendJson(ws, {
        type: 'call_error',
        to: targetId,
        code: 'NOT_A_CONTACT',
        message: 'You can only call confirmed contacts.',
      });
      return;
    }

    const targetSockets = this.ctx.getWebSockets(targetId);
    if (targetSockets.length === 0) {
      this.sendJson(ws, {
        type: 'call_error',
        to: targetId,
        code: 'NOT_IN_03404_MODE',
        message: 'Recipient is not in 03404 mode.',
      });
      return;
    }

    const offerPayload: WsServerMessage = {
      type: 'call_offer',
      from: userId,
      fromName: userName,
      callType: msg.callType,
      sdp: msg.sdp,
    };

    for (const targetWs of targetSockets) {
      this.sendJson(targetWs, offerPayload);
    }
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const attachment = ws.deserializeAttachment() as WsAttachment | null;

    try {
      ws.close(1000, 'Closed');
    } catch {
      // Socket may already be closed or closing.
    }

    if (!attachment?.userId) {
      return;
    }

    const remaining = this.ctx
      .getWebSockets(attachment.userId)
      .filter((s) => s !== ws);

    if (remaining.length === 0) {
      try {
        await this.env.DB.prepare(
          'UPDATE users SET last_seen_at = ? WHERE id = ?'
        )
          .bind(Date.now(), attachment.userId)
          .run();
      } catch {
        // Proceed with presence broadcast even if DB timestamp update fails.
      }

      await this.broadcastPresenceToContacts(attachment.userId, false);
    }
  }

  private async isMutualContact(
    userId: string,
    targetId: string
  ): Promise<boolean> {
    const row = await this.env.DB.prepare(
      'SELECT 1 AS exists_flag FROM contacts WHERE user_id = ? AND contact_id = ? LIMIT 1'
    )
      .bind(userId, targetId)
      .first<{ exists_flag: number }>();
    return Boolean(row);
  }

  private broadcastMessageDeleted(
    messageId: string,
    senderId: string,
    recipientId: string
  ): void {
    const senderSockets = this.ctx.getWebSockets(senderId);
    const senderEvent: WsServerMessage = {
      type: 'message_deleted',
      messageId,
      conversationWith: recipientId,
    };
    for (const senderWs of senderSockets) {
      this.sendJson(senderWs, senderEvent);
    }

    const recipientSockets = this.ctx.getWebSockets(recipientId);
    const recipientEvent: WsServerMessage = {
      type: 'message_deleted',
      messageId,
      conversationWith: senderId,
    };
    for (const recipientWs of recipientSockets) {
      this.sendJson(recipientWs, recipientEvent);
    }
  }

  private async broadcastPresenceToContacts(
    userId: string,
    in03404Mode: boolean
  ): Promise<void> {
    let contactIds: ContactIdRow[];
    try {
      const result = await this.env.DB.prepare(
        'SELECT contact_id FROM contacts WHERE user_id = ?'
      )
        .bind(userId)
        .all<ContactIdRow>();
      contactIds = result.results ?? [];
    } catch {
      return;
    }

    const updateMessage: WsServerMessage = {
      type: 'presence_update',
      userId,
      in03404Mode,
    };

    for (const row of contactIds) {
      const contactSockets = this.ctx.getWebSockets(row.contact_id);
      for (const contactWs of contactSockets) {
        this.sendJson(contactWs, updateMessage);
      }
    }
  }

  private sendJson(ws: WebSocket, payload: WsServerMessage): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore stale or closed WebSocket send errors.
    }
  }

  private isValidNotifyOtpPayload(body: unknown): body is NotifyOtpPayload {
    if (typeof body !== 'object' || body === null) {
      return false;
    }
    const candidate = body as Record<string, unknown>;
    return (
      typeof candidate.targetUserId === 'string' &&
      candidate.targetUserId.trim().length > 0 &&
      typeof candidate.requesterId === 'string' &&
      candidate.requesterId.trim().length > 0 &&
      typeof candidate.requesterName === 'string' &&
      typeof candidate.otpCode === 'string' &&
      candidate.otpCode.trim().length > 0 &&
      typeof candidate.expiresAt === 'number' &&
      Number.isFinite(candidate.expiresAt)
    );
  }

  private isValidNotifyDeletePayload(
    body: unknown
  ): body is NotifyDeletePayload {
    if (typeof body !== 'object' || body === null) {
      return false;
    }
    const candidate = body as Record<string, unknown>;
    return (
      typeof candidate.messageId === 'string' &&
      candidate.messageId.trim().length > 0 &&
      typeof candidate.senderId === 'string' &&
      candidate.senderId.trim().length > 0 &&
      typeof candidate.recipientId === 'string' &&
      candidate.recipientId.trim().length > 0
    );
  }
}
