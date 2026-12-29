import { Injectable } from "@nestjs/common";
import type {
  Prisma,
  SupportCategory,
  SupportStatus,
  UploadPurpose,
} from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";
import { SupportRepository } from "../infrastructure/support.repository.js";
import {
  toContactMessageResponse,
  toSupportReportResponse,
  toUploadResponse,
} from "../mappers/support.mapper.js";

const CONTACT_WINDOW_MS = 15 * 60 * 1000;
const CONTACT_MAX_PER_WINDOW = 5;

const PUBLIC_PURPOSES: UploadPurpose[] = [
  "ORG_LOGO",
  "EVENT_IMAGE",
  "LOVE_PHOTO",
];

@Injectable()
export class SupportService {
  private readonly contactHits = new Map<string, number[]>();

  constructor(
    private readonly support: SupportRepository,
    private readonly storage: StorageService,
  ) {}

  async upload(
    userId: string,
    input: {
      purpose: UploadPurpose;
      file: { filename: string; mimetype: string; data: Buffer };
    },
  ) {
    const isPrivate = !PUBLIC_PURPOSES.includes(input.purpose);
    const key = isPrivate
      ? await this.storage.uploadPrivateDocument(
          userId,
          input.purpose,
          input.file,
        )
      : await this.storage.uploadPublicPurposeImage(
          userId,
          input.purpose,
          input.file,
        );
    const row = await this.support.createUpload({
      userId,
      key,
      purpose: input.purpose,
      contentType: input.file.mimetype,
      sizeBytes: input.file.data.length,
      isPrivate,
    });
    return {
      ...toUploadResponse(row),
      url: isPrivate ? null : this.storage.getPublicUrl(key),
    };
  }

  async download(
    userId: string,
    uploadId: string,
    isAdmin: boolean,
  ): Promise<{ data: Buffer; contentType: string }> {
    const row = isAdmin
      ? await this.support.findUploadById(uploadId)
      : await this.support.findUpload(userId, uploadId);
    if (!row) throw AppError.notFound("That upload");
    if (!isAdmin && row.userId !== userId) {
      throw AppError.forbidden();
    }
    if (!row.isPrivate) {
      throw AppError.validation({
        uploadId: ["This upload is public; use its URL directly"],
      });
    }
    const file = await this.storage.getPrivateObject(row.key);
    if (!file) throw AppError.notFound("That upload");
    return file;
  }

  async createReport(
    userId: string,
    input: {
      category: SupportCategory;
      description: string;
      contactEmail: string;
      reference?: string | null | undefined;
      screenshotKey?: string | null | undefined;
      diagnostics?: Record<string, unknown> | undefined;
    },
  ) {
    const row = await this.support.createReport({
      userId,
      category: input.category,
      description: input.description.trim(),
      contactEmail: input.contactEmail.trim(),
      reference: input.reference?.trim() || null,
      screenshotKey: input.screenshotKey?.trim() || null,
      diagnostics: (input.diagnostics ?? {}) as Prisma.InputJsonValue,
    });
    return toSupportReportResponse(row);
  }

  async listMine(
    userId: string,
    input: { page: number; limit: number },
  ) {
    const { items, total } = await this.support.listMine(
      userId,
      (input.page - 1) * input.limit,
      input.limit,
    );
    return {
      items: items.map(toSupportReportResponse),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async listAll(input: {
    page: number;
    limit: number;
    status?: SupportStatus | undefined;
  }) {
    const { items, total } = await this.support.listAll({
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      status: input.status,
    });
    return {
      items: items.map(toSupportReportResponse),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async updateStatus(id: string, status: SupportStatus) {
    const row = await this.support.updateReportStatus(id, status);
    if (!row) throw AppError.notFound("That support report");
    return toSupportReportResponse(row);
  }

  async createContactMessage(input: {
    name: string;
    email: string;
    message: string;
    website?: string | undefined;
    ipAddress?: string | null | undefined;
  }) {
    // Silent honeypot drop for bots without revealing detection
    if (input.website && input.website.trim().length > 0) {
      return { ok: true, id: null };
    }

    const ip = input.ipAddress?.trim().slice(0, 64) || null;
    if (ip) {
      const now = Date.now();
      const recent = (this.contactHits.get(ip) ?? []).filter(
        (ts) => now - ts < CONTACT_WINDOW_MS,
      );
      if (recent.length >= CONTACT_MAX_PER_WINDOW) {
        const oldest = recent[0] ?? now;
        const retryAfter = Math.max(
          1,
          Math.ceil((CONTACT_WINDOW_MS - (now - oldest)) / 1000),
        );
        throw AppError.rateLimited(retryAfter);
      }
      recent.push(now);
      this.contactHits.set(ip, recent);
      // Bound memory if many unique IPs hit the endpoint
      if (this.contactHits.size > 2000) {
        for (const [key, list] of this.contactHits) {
          if (list.every((ts) => now - ts >= CONTACT_WINDOW_MS)) {
            this.contactHits.delete(key);
          }
        }
      }
    }

    const row = await this.support.createContactMessage({
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      message: input.message.trim(),
      ipAddress: ip,
    });
    return { ok: true, ...toContactMessageResponse(row) };
  }

  async listContactMessages(input: {
    page: number;
    limit: number;
    status?: SupportStatus | undefined;
    q?: string | undefined;
  }) {
    const { items, total, openCount } = await this.support.listContactMessages({
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      status: input.status,
      q: input.q,
    });
    return {
      items: items.map(toContactMessageResponse),
      page: input.page,
      limit: input.limit,
      total,
      openCount,
    };
  }

  async updateContactMessage(
    id: string,
    input: {
      status?: SupportStatus | undefined;
      adminNote?: string | null | undefined;
    },
  ) {
    const normalizedNote =
      input.adminNote === undefined
        ? undefined
        : input.adminNote === null
          ? null
          : input.adminNote.trim() || null;
    const row = await this.support.updateContactMessage(id, {
      status: input.status,
      adminNote: normalizedNote,
    });
    if (!row) throw AppError.notFound("That contact message");
    return toContactMessageResponse(row);
  }
}
