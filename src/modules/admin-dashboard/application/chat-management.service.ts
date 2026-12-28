import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";
import type { ConversationStatus, ConversationType } from "../../chat/domain/chat.js";
import type { MessagingService } from "../../chat/domain/messaging-policy.js";
import { ChatService } from "../../chat/index.js";

function formatPersonName(user: {
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  email?: string | null;
  phone?: string | null;
}): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return (
    user.displayName?.trim() ||
    full ||
    user.username?.trim() ||
    user.email?.trim() ||
    user.phone?.trim() ||
    "Unknown user"
  );
}

/**
 * Admin Chat Management: wraps the chat module's domain logic with the
 * audit-log trail every admin mutation needs. Reads go straight to ChatService;
 * writes call ChatService for the actual mutation, then record the action.
 */
@Injectable()
export class ChatManagementService {
  constructor(
    private readonly chat: ChatService,
    private readonly db: PrismaService,
    private readonly clock: Clock,
    private readonly storage: StorageService,
  ) {}

  overview(service?: MessagingService) {
    return this.chat.adminOverview(service);
  }

  listConversations(input: {
    type?: ConversationType | undefined;
    status?: ConversationStatus | undefined;
    query?: string | undefined;
    service?: MessagingService | undefined;
    page: number;
    limit: number;
  }) {
    return this.chat.adminListConversations(input);
  }

  getConversation(id: string) {
    return this.chat.adminGetConversation(id);
  }

  async setConversationStatus(
    id: string,
    status: ConversationStatus,
    actorId: string,
    reason: string,
  ) {
    const before = await this.chat.adminGetConversation(id);
    const result = await this.chat.adminSetConversationStatus(id, status);
    await this.recordAudit({
      actorId,
      action: "chat.admin.conversation.status",
      subjectType: "Conversation",
      subjectId: id,
      changes: { from: before.status, to: status, reason },
    });
    return result;
  }

  async removeMember(id: string, targetUserId: string, actorId: string, reason: string) {
    const result = await this.chat.adminRemoveMember(id, targetUserId);
    await this.recordAudit({
      actorId,
      action: "chat.admin.member.remove",
      subjectType: "ConversationParticipant",
      subjectId: id,
      changes: { targetUserId, reason },
    });
    return result;
  }

  async transferOwnership(id: string, toUserId: string, actorId: string, reason: string) {
    const result = await this.chat.adminTransferOwnership(id, toUserId);
    await this.recordAudit({
      actorId,
      action: "chat.admin.group.transfer_ownership",
      subjectType: "Conversation",
      subjectId: id,
      changes: { toUserId, reason },
    });
    return result;
  }

  // ---------- Reports (extends the existing UserReport workflow for chat) ----------

  async listReports(input: { status?: string | undefined }) {
    const rows = await this.db.userReport.findMany({
      where: {
        ...(input.status ? { status: input.status as never } : {}),
        OR: [
          { conversationId: null },
          { conversation: { service: "EVENTIS" } },
        ],
      },
      include: {
        conversation: { select: { id: true, type: true, title: true } },
        reported: { select: { id: true, displayName: true, username: true } },
        reporter: { select: { id: true, displayName: true, username: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return rows.map((row) => ({
      id: row.id,
      type: row.messageId
        ? "message"
        : row.conversation?.type === "GROUP"
          ? "group"
          : row.conversationId
            ? "conversation"
            : "user",
      targetLabel:
        row.conversation?.title ??
        row.reported?.displayName ??
        row.reported?.username ??
        "Unknown",
      targetId: row.conversationId ?? row.reportedUserId,
      conversationId: row.conversationId,
      messageId: row.messageId,
      reporterId: row.reporterId,
      reporterLabel: row.reporter.displayName ?? row.reporter.username,
      category: row.category,
      reason: row.reason,
      details: row.details ?? "",
      status: row.status,
      assignedTo: row.assignedTo,
      moderatorNotes: row.moderatorNotes,
      reviewedBy: row.reviewedBy,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async assignReport(id: string, assigneeId: string, actorId: string) {
    const row = await this.db.userReport.update({
      where: { id },
      data: { assignedTo: assigneeId, status: "UNDER_REVIEW" },
    });
    await this.recordAudit({
      actorId,
      action: "chat.admin.report.assign",
      subjectType: "UserReport",
      subjectId: id,
      changes: { assignedTo: assigneeId },
    });
    return { id: row.id };
  }

  async addReportNote(id: string, note: string, actorId: string) {
    const existing = await this.db.userReport.findUnique({ where: { id } });
    if (!existing) throw new Error("Report not found");
    const notes = existing.moderatorNotes
      ? `${existing.moderatorNotes}\n---\n${note}`
      : note;
    await this.db.userReport.update({
      where: { id },
      data: { moderatorNotes: notes },
    });
    await this.recordAudit({
      actorId,
      action: "chat.admin.report.note",
      subjectType: "UserReport",
      subjectId: id,
      changes: { note },
    });
    return { id };
  }

  async actionReport(
    id: string,
    outcome: "ACTIONED" | "DISMISSED",
    actorId: string,
    reason: string,
  ) {
    const row = await this.db.userReport.update({
      where: { id },
      data: {
        status: outcome,
        reviewedBy: actorId,
        reviewedAt: this.clock.now(),
      },
    });
    await this.recordAudit({
      actorId,
      action: "chat.admin.report.decide",
      subjectType: "UserReport",
      subjectId: id,
      changes: { outcome, reason },
    });
    return { id: row.id };
  }

  // ---------- Audited Legal Evidence & Transcript Inspection ----------

  async getConversationEvidence(
    conversationId: string,
    actorId: string,
    input: {
      caseReference: string;
      reason: string;
      mode: "inspect" | "export_json" | "export_pdf";
      includeDeleted: boolean;
      limit: number;
      from?: string | undefined;
      to?: string | undefined;
    },
  ) {
    const conversation = await this.db.conversation.findUnique({
      where: { id: conversationId },
      include: {
        participants: {
          orderBy: { joinedAt: "asc" },
          include: {
            user: {
              select: {
                id: true,
                displayName: true,
                firstName: true,
                lastName: true,
                username: true,
                email: true,
                phone: true,
                avatarUrl: true,
                accountType: true,
                status: true,
              },
            },
          },
        },
      },
    });
    if (!conversation) throw AppError.notFound("Conversation");

    const fromDate = input.from ? new Date(input.from) : undefined;
    const toDate = input.to ? new Date(input.to) : undefined;
    const dateRange =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;

    const messageWhere: Prisma.MessageWhereInput = {
      conversationId,
      ...(input.includeDeleted ? {} : { deletedAt: null }),
      ...(dateRange ? { createdAt: dateRange } : {}),
    };

    const callWhere: Prisma.CallWhereInput = {
      conversationId,
      ...(dateRange ? { startedAt: dateRange } : {}),
    };

    const [totalMessages, messages, calls, reports, actor] = await Promise.all([
      this.db.message.count({ where: messageWhere }),
      this.db.message.findMany({
        where: messageWhere,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: input.limit,
        include: {
          sender: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              username: true,
              email: true,
              phone: true,
              avatarUrl: true,
            },
          },
          attachments: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              fileName: true,
              mimeType: true,
              sizeBytes: true,
              durationMs: true,
              width: true,
              height: true,
              createdAt: true,
            },
          },
          replyTo: {
            select: {
              id: true,
              senderId: true,
              type: true,
              content: true,
              deletedAt: true,
            },
          },
          poll: {
            include: {
              options: {
                orderBy: { position: "asc" },
                include: { _count: { select: { votes: true } } },
              },
              _count: { select: { votes: true } },
            },
          },
          list: {
            include: {
              entries: { select: { status: true, amount: true } },
            },
          },
          receipts: { select: { status: true } },
          _count: { select: { reports: true } },
        },
      }),
      this.db.call.findMany({
        where: callWhere,
        orderBy: { startedAt: "asc" },
        take: 500,
        include: {
          caller: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              username: true,
              email: true,
              phone: true,
            },
          },
        },
      }),
      this.db.userReport.findMany({
        where: { conversationId },
        orderBy: { createdAt: "asc" },
        include: {
          reporter: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              username: true,
              email: true,
              phone: true,
            },
          },
        },
      }),
      this.db.user.findUnique({
        where: { id: actorId },
        select: {
          id: true,
          displayName: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      }),
    ]);

    const generatedAt = this.clock.now().toISOString();

    const formattedParticipants = conversation.participants.map((p) => ({
      userId: p.userId,
      name: formatPersonName(p.user),
      username: p.user.username,
      email: p.user.email,
      phone: p.user.phone,
      avatarUrl: p.user.avatarUrl
        ? p.user.avatarUrl.startsWith("http")
          ? p.user.avatarUrl
          : this.storage.getPublicUrl(p.user.avatarUrl)
        : null,
      accountType: p.user.accountType,
      userStatus: p.user.status,
      role: p.role,
      participantStatus: p.status,
      joinedAt: p.joinedAt.toISOString(),
    }));

    const formattedMessages = messages.map((m) => {
      const deliveredCount = m.receipts.filter(
        (r) => r.status === "DELIVERED" || r.status === "READ",
      ).length;
      const readCount = m.receipts.filter((r) => r.status === "READ").length;
      return {
        id: m.id,
        type: m.type,
        content: m.content,
        sender: {
          id: m.sender.id,
          name: formatPersonName(m.sender),
          username: m.sender.username,
          email: m.sender.email,
          phone: m.sender.phone,
          avatarUrl: m.sender.avatarUrl
            ? m.sender.avatarUrl.startsWith("http")
              ? m.sender.avatarUrl
              : this.storage.getPublicUrl(m.sender.avatarUrl)
            : null,
        },
        createdAt: m.createdAt.toISOString(),
        editedAt: m.editedAt?.toISOString() ?? null,
        deletedAt: m.deletedAt?.toISOString() ?? null,
        forwardedFromId: m.forwardedFromId,
        replyTo: m.replyTo
          ? {
              id: m.replyTo.id,
              senderId: m.replyTo.senderId,
              type: m.replyTo.type,
              content: m.replyTo.content,
              deletedAt: m.replyTo.deletedAt?.toISOString() ?? null,
            }
          : null,
        attachments: m.attachments.map((att) => ({
          id: att.id,
          fileName: att.fileName,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          durationMs: att.durationMs,
          width: att.width,
          height: att.height,
          createdAt: att.createdAt.toISOString(),
        })),
        poll: m.poll
          ? {
              id: m.poll.id,
              question: m.poll.question,
              totalVotes: m.poll._count.votes,
              options: m.poll.options.map((opt) => ({
                id: opt.id,
                text: opt.text,
                votes: opt._count.votes,
              })),
            }
          : null,
        list: m.list
          ? {
              id: m.list.id,
              title: m.list.title,
              currency: m.list.currency,
              targetAmount: m.list.targetAmount,
              totalEntries: m.list.entries.length,
              paidEntries: m.list.entries.filter((e) => e.status === "PAID").length,
              totalCollected: m.list.entries
                .filter((e) => e.status === "PAID")
                .reduce((sum, e) => sum + (e.amount ?? 0), 0),
            }
          : null,
        deliveredCount,
        readCount,
        reportCount: m._count.reports,
      };
    });

    const formattedCalls = calls.map((c) => {
      const durationSeconds =
        c.answeredAt && c.endedAt
          ? Math.max(0, Math.round((c.endedAt.getTime() - c.answeredAt.getTime()) / 1000))
          : null;
      return {
        id: c.id,
        type: c.type,
        status: c.status,
        caller: {
          id: c.caller.id,
          name: formatPersonName(c.caller),
          email: c.caller.email,
          phone: c.caller.phone,
        },
        startedAt: c.startedAt.toISOString(),
        answeredAt: c.answeredAt?.toISOString() ?? null,
        endedAt: c.endedAt?.toISOString() ?? null,
        durationSeconds,
      };
    });

    const formattedReports = reports.map((r) => ({
      id: r.id,
      messageId: r.messageId,
      category: r.category,
      reason: r.reason,
      details: r.details ?? "",
      status: r.status,
      reporterId: r.reporterId,
      reporterName: formatPersonName(r.reporter),
      createdAt: r.createdAt.toISOString(),
    }));

    const attachmentCount = formattedMessages.reduce(
      (sum, m) => sum + m.attachments.length,
      0,
    );
    const voiceNoteCount = formattedMessages.reduce(
      (sum, m) =>
        sum +
        m.attachments.filter((a) => a.mimeType.toLowerCase().startsWith("audio/")).length,
      0,
    );
    const deletedMessageCount = formattedMessages.filter((m) => m.deletedAt !== null).length;

    const evidenceBody = {
      generatedAt,
      caseReference: input.caseReference,
      reason: input.reason,
      auditedBy: {
        id: actor?.id ?? actorId,
        name: actor ? formatPersonName(actor) : "Administrator",
        email: actor?.email ?? null,
      },
      conversation: {
        id: conversation.id,
        service: conversation.service,
        type: conversation.type,
        title: conversation.title,
        description: conversation.description,
        category: conversation.category,
        status: conversation.status,
        isPublic: conversation.isPublic,
        createdAt: conversation.createdAt.toISOString(),
        updatedAt: conversation.updatedAt.toISOString(),
      },
      summary: {
        totalMessages,
        returnedMessages: formattedMessages.length,
        truncated: totalMessages > formattedMessages.length,
        deletedMessages: deletedMessageCount,
        attachments: attachmentCount,
        voiceNotes: voiceNoteCount,
        calls: formattedCalls.length,
        reports: formattedReports.length,
      },
      participants: formattedParticipants,
      messages: formattedMessages,
      calls: formattedCalls,
      reports: formattedReports,
    };

    const sha256 = createHash("sha256")
      .update(JSON.stringify(evidenceBody))
      .digest("hex");

    const auditAction =
      input.mode === "export_json"
        ? "chat.admin.evidence.export_json"
        : input.mode === "export_pdf"
          ? "chat.admin.evidence.export_pdf"
          : "chat.admin.evidence.inspect";

    await this.recordAudit({
      actorId,
      action: auditAction,
      subjectType: "Conversation",
      subjectId: conversationId,
      changes: {
        caseReference: input.caseReference,
        reason: input.reason,
        mode: input.mode,
        includeDeleted: input.includeDeleted,
        ...(input.from ? { from: input.from } : {}),
        ...(input.to ? { to: input.to } : {}),
        messageCount: formattedMessages.length,
        attachmentCount,
        callCount: formattedCalls.length,
        sha256,
      },
    });

    return {
      ...evidenceBody,
      integrity: {
        algorithm: "SHA-256",
        sha256,
      },
    };
  }

  async getAdminAttachment(
    attachmentId: string,
    actorId: string,
    input: {
      caseReference: string;
      reason: string;
      disposition: "inline" | "attachment";
    },
  ) {
    const attachment = await this.db.messageAttachment.findUnique({
      where: { id: attachmentId },
      include: {
        message: {
          select: {
            id: true,
            conversationId: true,
            senderId: true,
            deletedAt: true,
          },
        },
      },
    });
    if (!attachment) throw AppError.notFound("Attachment");

    const object = await this.storage.getPrivateObject(attachment.storageKey);
    if (!object) throw AppError.notFound("Attachment file");

    const sha256 = createHash("sha256").update(object.data).digest("hex");

    await this.recordAudit({
      actorId,
      action: "chat.admin.evidence.attachment",
      subjectType: "MessageAttachment",
      subjectId: attachmentId,
      changes: {
        conversationId: attachment.message.conversationId,
        messageId: attachment.message.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: object.data.length,
        messageDeleted: attachment.message.deletedAt !== null,
        caseReference: input.caseReference,
        reason: input.reason,
        disposition: input.disposition,
        sha256,
      },
    });

    return {
      data: object.data,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType || object.contentType,
      sizeBytes: object.data.length,
      sha256,
    };
  }

  private async recordAudit(input: {
    actorId: string;
    action: string;
    subjectType: string;
    subjectId: string;
    changes: Prisma.InputJsonObject;
  }) {
    await this.db.auditLog.create({
      data: {
        actorId: input.actorId,
        actorRole: "admin",
        action: input.action,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        changes: input.changes,
      },
    });
  }
}
