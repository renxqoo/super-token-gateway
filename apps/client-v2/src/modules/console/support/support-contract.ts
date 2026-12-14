import type { AuthResult } from '../../auth';

export const supportTypes = ['generation', 'billing', 'account', 'other'] as const;
export const supportStatuses = ['open', 'in_progress', 'resolved', 'closed'] as const;
export type SupportType = (typeof supportTypes)[number];
export type SupportStatus = (typeof supportStatuses)[number];
export type SupportMode = 'user' | 'admin';
export interface SupportReference {
  type: 'task' | 'request';
  id: string;
}
export interface SupportReferenceOption extends SupportReference {
  model?: string;
  status?: string;
  created_at?: string;
}
export type SupportCapabilities =
  | { enabled: false }
  | {
      enabled: true;
      types: SupportType[];
      statuses: SupportStatus[];
      max_title_characters: number;
      min_description_characters: number;
      max_content_characters: number;
      max_attachments: number;
      max_attachment_bytes: number;
      attachment_mime_types: string[];
      upload_ttl_seconds: number;
    };
export interface SupportBootstrap {
  capabilities: SupportCapabilities;
  canManage: boolean;
}
export interface SupportTicket {
  id: string;
  user_id: string;
  type: SupportType;
  title: string;
  reference: SupportReference | null;
  status: SupportStatus;
  version: number;
  created_at: string;
  updated_at: string;
}
export interface SupportAttachment {
  id: string;
  mime_type: 'image/png';
  size_bytes: number;
  content_url: string;
}
export interface SupportUpload extends SupportAttachment {
  expires_at: string;
}
export interface SupportMessage {
  id: string;
  author_id: string;
  author_role: 'user' | 'admin';
  content: string;
  created_at: string;
  attachments: SupportAttachment[];
}
export interface SupportEvent {
  actor_id: string;
  actor_role: 'user' | 'admin';
  previous_status: SupportStatus | null;
  new_status: SupportStatus;
  version: number;
  created_at: string;
}
export interface SupportPage<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}
export interface SupportConversation {
  ticket: SupportTicket;
  messages: SupportPage<SupportMessage> & { events: SupportEvent[] };
}
export interface SupportQuery {
  page: number;
  size: number;
  status?: SupportStatus;
  type?: SupportType;
  user_id?: string;
}
export interface SupportReferenceQuery {
  type: 'task' | 'request';
  page: number;
  search: string;
}
export interface SupportCreateInput {
  type: SupportType;
  title: string;
  description: string;
  reference?: SupportReference;
  attachment_ids: string[];
}
export interface SupportReplyInput {
  content: string;
  attachment_ids: string[];
}
export interface SupportMutation {
  ticket: SupportTicket;
  message_id: string;
  reused: boolean;
}
export interface SupportIntent {
  key: string;
  input: SupportCreateInput | SupportReplyInput;
}
export interface SupportActions {
  create: (intent: SupportIntent) => Promise<AuthResult<SupportMutation>>;
  reply: (id: string, intent: SupportIntent) => Promise<AuthResult<SupportMutation>>;
  status: (
    id: string,
    input: { status: SupportStatus; version: number },
  ) => Promise<AuthResult<SupportTicket>>;
  removeUpload: (id: string) => Promise<AuthResult<{ deleted: true }>>;
}

export function supportSearch(mode: SupportMode, query?: SupportQuery) {
  const params = new URLSearchParams();
  if (query?.status) params.set('status', query.status);
  if (query?.type) params.set('type', query.type);
  if (query && query.page > 1) params.set('page', String(query.page));
  if (mode === 'admin' && query?.user_id) params.set('user_id', query.user_id);
  return params.size > 0 ? `?${params.toString()}` : '';
}

export function supportHref(mode: SupportMode = 'user', id?: string, query?: SupportQuery) {
  const base = `/console/support${mode === 'admin' ? '/manage' : ''}`;
  const path = id ? `${base}/${id}` : base;
  return `${path}${supportSearch(mode, query)}`;
}
