export interface Env {
  DB: D1Database;
  VAULT_HUB: DurableObjectNamespace;
  APP_NAME: string;
  OTP_TTL_MINUTES: string;
  BREVO_API_KEY: string;
  OWNER_EMAIL: string;
  SENDER_EMAIL: string;
  JWT_SECRET: string;
  BASE_URL: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  iat: number;
  exp: number;
}

export type AppContext = {
  Bindings: Env;
  Variables: {
    user: JwtPayload;
  };
};

export interface UserRow {
  id: string;
  full_name: string;
  email: string;
  delivery_method: 'direct' | 'auto_email';
  status: 'pending' | 'approved' | 'revoked';
  approval_token: string | null;
  approval_token_used: number;
  last_seen_at: number;
  created_at: number;
  approved_at: number | null;
}

export interface ContactRequestRow {
  id: string;
  requester_id: string;
  target_id: string;
  otp_code: string;
  expires_at: number;
  created_at: number;
}

export interface MessageRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  msg_type: 'text' | 'image' | 'video' | 'audio';
  body: string | null;
  media_key: string | null;
  media_mime: string | null;
  is_delivered: number;
  created_at: number;
}

export interface MediaFileRow {
  media_key: string;
  sender_id: string;
  recipient_id: string;
  mime_type: string;
  data_base64: string;
  created_at: number;
}

export type WsClientMessage =
  | {
      type: 'chat_message';
      to: string;
      msgType: 'text' | 'image' | 'video' | 'audio';
      body?: string;
      mediaKey?: string;
      mediaMime?: string;
      tempId?: string;
    }
  | {
      type: 'delete_message';
      messageId: string;
    }
  | {
      type: 'call_offer';
      to: string;
      callType: 'voice' | 'video';
      sdp: string;
    }
  | {
      type: 'call_answer';
      to: string;
      sdp: string;
    }
  | {
      type: 'call_ice';
      to: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: 'call_hangup';
      to: string;
      reason?: string;
    }
  | {
      type: 'ping';
    };

export type WsServerMessage =
  | {
      type: 'chat_message';
      message: MessageRow;
      tempId?: string;
    }
  | {
      type: 'message_ack';
      messageId: string;
      tempId?: string;
      delivered: boolean;
    }
  | {
      type: 'message_deleted';
      messageId: string;
      conversationWith: string;
    }
  | {
      type: 'call_offer';
      from: string;
      fromName: string;
      callType: 'voice' | 'video';
      sdp: string;
    }
  | {
      type: 'call_answer';
      from: string;
      sdp: string;
    }
  | {
      type: 'call_ice';
      from: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: 'call_hangup';
      from: string;
      reason?: string;
    }
  | {
      type: 'call_error';
      to: string;
      code: 'NOT_IN_03404_MODE' | 'NOT_A_CONTACT' | 'INVALID_TARGET';
      message: string;
    }
  | {
      type: 'presence_update';
      userId: string;
      in03404Mode: boolean;
    }
  | {
      type: 'otp_alert';
      requesterId: string;
      requesterName: string;
      otpCode: string;
      expiresAt: number;
    }
  | {
      type: 'pong';
    }
  | {
      type: 'error';
      message: string;
    };
