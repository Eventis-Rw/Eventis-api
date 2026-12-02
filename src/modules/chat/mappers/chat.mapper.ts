import type { PublicUserProfile } from "../../identity/index.js";
import type {
  AttachmentRecord,
  CallRecord,
  ConversationListItem,
  ConversationRecord,
  InvitationRecord,
  MessageRecord,
  ParticipantRecord,
  PollRecord,
} from "../domain/chat.js";

export interface ParticipantResponse {
  userId: string;
  role: string;
  status: string;
  isOnline?: boolean;
  joinedAt: string;
  lastReadAt: string | null;
  isArchived: boolean;
  isMuted: boolean;
  hiddenAt: string | null;
  profile: ChatPublicProfile | null;
}

export type ChatPublicProfile = Omit<PublicUserProfile, "phone">;

export interface AttachmentResponse {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  downloadPath: string;
  createdAt: string;
}

export interface ReceiptResponse {
  participantId: string;
  status: string;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface PollOptionResponse {
  id: string;
  text: string;
  position: number;
  /** Visible to every participant, like WhatsApp's default (non-anonymous) poll. */
  voterIds: string[];
}

export interface PollResponse {
  id: string;
  question: string;
  createdAt: string;
  options: PollOptionResponse[];
  totalVotes: number;
}

export interface MessageResponse {
  storyReply: MessageRecord["storyReply"] | null;
  reactions: Array<{ userId: string; emoji: string }>;
  id: string;
  conversationId: string;
  senderId: string;
  type: string;
  content: string | null;
  replyToId: string | null;
  clientMessageId: string | null;
  forwardedFromId: string | null;
  createdAt: string;
  updatedAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  attachments: AttachmentResponse[];
  receipts: ReceiptResponse[];
  poll: PollResponse | null;
}

export interface ConversationResponse {
  id: string;
  type: string;
  service: string;
  contextId: string | null;
  connectionStatus: string | null;
  title: string | null;
  description: string | null;
  category: string | null;
  isPublic: boolean;
  requiresApproval: boolean;
  avatarUrl: string | null;
  createdBy: string | null;
  inviteCode: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  unreadCount: number;
  lastMessage: MessageResponse | null;
  participants: ParticipantResponse[];
}

export interface ContactResponse {
  name: string | null;
  phoneNumber: string;
  isRegistered: boolean;
  userId: string | null;
  action: "MESSAGE" | "INVITE" | "INVALID";
  profile: ChatPublicProfile | null;
}

export interface InvitationResponse {
  id: string;
  phoneNumber: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  shareUrl: string;
}

export interface CallResponse {
  id: string;
  conversationId: string;
  callerId: string;
  type: string;
  status: string;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

export function toAttachmentResponse(
  row: AttachmentRecord,
): AttachmentResponse {
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    downloadPath: `/api/v1/chat/attachments/${row.id}/content`,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPollResponse(poll: PollRecord): PollResponse {
  const options = poll.options
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((option) => ({
      id: option.id,
      text: option.text,
      position: option.position,
      voterIds: option.votes.map((vote) => vote.userId),
    }));
  return {
    id: poll.id,
    question: poll.question,
    createdAt: poll.createdAt.toISOString(),
    options,
    totalVotes: options.reduce(
      (sum, option) => sum + option.voterIds.length,
      0,
    ),
  };
}

export function toMessageResponse(row: MessageRecord): MessageResponse {
  const deleted = row.deletedAt !== null;
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    type: row.type,
    content: deleted ? null : row.content,
    storyReply: deleted ? null : (row.storyReply ?? null),
    reactions: deleted ? [] : (row.reactions ?? []),
    replyToId: row.replyToId,
    clientMessageId: row.clientMessageId,
    forwardedFromId: row.forwardedFromId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    attachments: deleted ? [] : row.attachments.map(toAttachmentResponse),
    receipts: row.receipts.map((receipt) => ({
      participantId: receipt.participantId,
      status: receipt.status,
      deliveredAt: receipt.deliveredAt?.toISOString() ?? null,
      readAt: receipt.readAt?.toISOString() ?? null,
    })),
    poll: !deleted && row.poll ? toPollResponse(row.poll) : null,
  };
}

export function toParticipantResponse(
  row: ParticipantRecord,
  profiles: Map<string, ChatPublicProfile>,
): ParticipantResponse {
  return {
    userId: row.userId,
    role: row.role,
    status: row.status,
    joinedAt: row.joinedAt.toISOString(),
    lastReadAt: row.lastReadAt?.toISOString() ?? null,
    isArchived: row.isArchived,
    isMuted: row.isMuted,
    hiddenAt: row.hiddenAt?.toISOString() ?? null,
    profile: profiles.get(row.userId) ?? null,
  };
}

export function toConversationResponse(
  row: ConversationRecord | ConversationListItem,
  profiles: Map<string, ChatPublicProfile>,
  unreadCount = 0,
  avatarUrlOf: (key: string | null) => string | null = () => null,
): ConversationResponse {
  const lastMessage = "lastMessage" in row ? row.lastMessage : null;
  const unread = "unreadCount" in row ? row.unreadCount : unreadCount;
  return {
    id: row.id,
    type: row.type,
    service: row.service,
    contextId: row.contextId,
    connectionStatus: row.connectionStatus,
    title: row.title,
    description: row.description,
    category: row.category,
    isPublic: row.isPublic,
    requiresApproval: row.requiresApproval,
    avatarUrl: avatarUrlOf(row.avatarKey),
    createdBy: row.createdBy,
    inviteCode: row.inviteCode,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    unreadCount: unread,
    lastMessage: lastMessage ? toMessageResponse(lastMessage) : null,
    participants: row.participants.map((participant) =>
      toParticipantResponse(participant, profiles),
    ),
  };
}

export function toInvitationResponse(
  row: InvitationRecord,
  shareUrl: string,
): InvitationResponse {
  return {
    id: row.id,
    phoneNumber: row.phoneNumber,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    shareUrl,
  };
}

export function toCallResponse(row: CallRecord): CallResponse {
  return {
    id: row.id,
    conversationId: row.conversationId,
    callerId: row.callerId,
    type: row.type,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}
