import { Injectable } from "@nestjs/common";
import type {
  ContactMessage,
  Prisma,
  SupportCategory,
  SupportReport,
  SupportStatus,
  Upload,
  UploadPurpose,
} from "@prisma/client";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

@Injectable()
export class SupportRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createUpload(input: {
    userId: string;
    key: string;
    purpose: UploadPurpose;
    contentType: string;
    sizeBytes: number;
    isPrivate: boolean;
  }): Promise<Upload> {
    return this.prisma.upload.create({
      data: { ...input, status: "COMPLETE" },
    });
  }

  async findUpload(userId: string, id: string): Promise<Upload | null> {
    return this.prisma.upload.findFirst({ where: { id, userId } });
  }

  async findUploadById(id: string): Promise<Upload | null> {
    return this.prisma.upload.findUnique({ where: { id } });
  }

  async createReport(input: {
    userId: string;
    category: SupportCategory;
    description: string;
    contactEmail: string;
    reference: string | null;
    screenshotKey: string | null;
    diagnostics: Prisma.InputJsonValue;
  }): Promise<SupportReport> {
    return this.prisma.supportReport.create({ data: input });
  }

  async listMine(
    userId: string,
    skip: number,
    take: number,
  ): Promise<{ items: SupportReport[]; total: number }> {
    const where = { userId };
    const [items, total] = await Promise.all([
      this.prisma.supportReport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      this.prisma.supportReport.count({ where }),
    ]);
    return { items, total };
  }

  async listAll(params: {
    skip: number;
    take: number;
    status?: SupportStatus | undefined;
  }): Promise<{ items: SupportReport[]; total: number }> {
    const where: Prisma.SupportReportWhereInput = params.status
      ? { status: params.status }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.supportReport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.supportReport.count({ where }),
    ]);
    return { items, total };
  }

  async updateReportStatus(
    id: string,
    status: SupportStatus,
  ): Promise<SupportReport | null> {
    const existing = await this.prisma.supportReport.findUnique({
      where: { id },
    });
    if (!existing) return null;
    return this.prisma.supportReport.update({
      where: { id },
      data: { status },
    });
  }

  async createContactMessage(input: {
    name: string;
    email: string;
    message: string;
    ipAddress: string | null;
  }): Promise<ContactMessage> {
    return this.prisma.contactMessage.create({ data: input });
  }

  async listContactMessages(params: {
    skip: number;
    take: number;
    status?: SupportStatus | undefined;
    q?: string | undefined;
  }): Promise<{ items: ContactMessage[]; total: number; openCount: number }> {
    const query = params.q?.trim();
    const where: Prisma.ContactMessageWhereInput = {
      ...(params.status ? { status: params.status } : {}),
      ...(query
        ? {
            OR: [
              { name: { contains: query, mode: "insensitive" } },
              { email: { contains: query, mode: "insensitive" } },
              { message: { contains: query, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [items, total, openCount] = await Promise.all([
      this.prisma.contactMessage.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.contactMessage.count({ where }),
      this.prisma.contactMessage.count({ where: { status: "OPEN" } }),
    ]);
    return { items, total, openCount };
  }

  async updateContactMessage(
    id: string,
    data: {
      status?: SupportStatus | undefined;
      adminNote?: string | null | undefined;
    },
  ): Promise<ContactMessage | null> {
    const existing = await this.prisma.contactMessage.findUnique({
      where: { id },
    });
    if (!existing) return null;
    return this.prisma.contactMessage.update({
      where: { id },
      data: {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.adminNote !== undefined ? { adminNote: data.adminNote } : {}),
      },
    });
  }
}
