import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";
import {
  hashAdminPassword,
  verifyAdminPassword,
} from "../../identity/domain/admin-password.js";

type GlobalSettings = {
  revision: number;
  displayName: string;
  supportEmail: string | null;
  announcement: string | null;
  coinsEnabled?: boolean | undefined;
  giftsEnabled?: boolean | undefined;
  liveEnabled?: boolean | undefined;
  storiesEnabled?: boolean | undefined;
  maintenanceMode?: boolean | undefined;
};

const global = { id: "global" };
const conflict = (message: string) =>
  AppError.conflict(ERROR_CODES.VALIDATION_FAILED, message);

@Injectable()
export class ConsoleSettingsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private resolveAvatar(url: string | null): string | null {
    if (!url) return null;
    return url.startsWith("http") ? url : this.storage.getPublicUrl(url);
  }

  read() {
    return this.prisma.eventisGlobalSettings.findUniqueOrThrow({
      where: global,
    });
  }

  save({ revision, ...settings }: GlobalSettings, actorId: string) {
    const data: Prisma.EventisGlobalSettingsUpdateManyMutationInput = {
      displayName: settings.displayName,
      supportEmail: settings.supportEmail,
      announcement: settings.announcement,
      ...(settings.coinsEnabled !== undefined ? { coinsEnabled: settings.coinsEnabled } : {}),
      ...(settings.giftsEnabled !== undefined ? { giftsEnabled: settings.giftsEnabled } : {}),
      ...(settings.liveEnabled !== undefined ? { liveEnabled: settings.liveEnabled } : {}),
      ...(settings.storiesEnabled !== undefined ? { storiesEnabled: settings.storiesEnabled } : {}),
      ...(settings.maintenanceMode !== undefined ? { maintenanceMode: settings.maintenanceMode } : {}),
      revision: { increment: 1 },
    };
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.eventisGlobalSettings.findUnique({ where: global });
      const { count } = await tx.eventisGlobalSettings.updateMany({
        where: { ...global, revision },
        data,
      });
      if (!count)
        throw conflict("Settings have changed. Reload and try again.");
      const updated = await tx.eventisGlobalSettings.findUniqueOrThrow({ where: global });
      await this.audit(
        tx,
        actorId,
        "eventis.settings.update",
        "eventis_settings",
        null,
        {
          revision: updated.revision,
          coinsEnabled: { from: previous?.coinsEnabled ?? false, to: updated.coinsEnabled },
          giftsEnabled: { from: previous?.giftsEnabled ?? false, to: updated.giftsEnabled },
          liveEnabled: { from: previous?.liveEnabled ?? true, to: updated.liveEnabled },
          storiesEnabled: { from: previous?.storiesEnabled ?? true, to: updated.storiesEnabled },
          maintenanceMode: { from: previous?.maintenanceMode ?? false, to: updated.maintenanceMode },
        },
      );
      return updated;
    });
  }

  async listRoles() {
    const now = new Date();
    const [roles, administrators] = await Promise.all([
      this.prisma.consoleRole.findMany({ orderBy: { name: "asc" } }),
      this.prisma.user.findMany({
        where: { role: "ADMIN", deletedAt: null },
        select: {
          id: true,
          displayName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          status: true,
          consoleRoleId: true,
          adminPasswordHash: true,
          lastSeenAt: true,
          createdAt: true,
          _count: {
            select: {
              refreshSessions: {
                where: { revokedAt: null, expiresAt: { gt: now } },
              },
            },
          },
        },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    return {
      roles,
      administrators: administrators.map((admin) => ({
        id: admin.id,
        displayName: admin.displayName,
        email: admin.email,
        phone: admin.phone ?? "",
        avatarUrl: this.resolveAvatar(admin.avatarUrl),
        status: admin.status,
        consoleRoleId: admin.consoleRoleId,
        hasPassword: Boolean(admin.adminPasswordHash),
        activeSessions: admin._count.refreshSessions,
        lastSeenAt: admin.lastSeenAt?.toISOString() ?? null,
        createdAt: admin.createdAt.toISOString(),
      })),
    };
  }

  async getMyAccount(actorId: string) {
    const now = new Date();
    const user = await this.prisma.user.findFirst({
      where: { id: actorId, role: "ADMIN", deletedAt: null },
      select: {
        id: true,
        displayName: true,
        email: true,
        phone: true,
        avatarUrl: true,
        status: true,
        consoleRoleId: true,
        consoleRole: { select: { name: true } },
        adminPasswordHash: true,
        lastSeenAt: true,
        createdAt: true,
        _count: {
          select: {
            refreshSessions: {
              where: { revokedAt: null, expiresAt: { gt: now } },
            },
          },
        },
      },
    });
    if (!user) throw AppError.notFound("Administrator account");
    return {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      phone: user.phone ?? "",
      avatarUrl: this.resolveAvatar(user.avatarUrl),
      status: user.status,
      consoleRoleId: user.consoleRoleId,
      consoleRoleName: user.consoleRole?.name ?? null,
      unrestricted: user.consoleRoleId === null,
      hasPassword: Boolean(user.adminPasswordHash),
      activeSessions: user._count.refreshSessions,
      lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
      createdAt: user.createdAt.toISOString(),
    };
  }

  async changeMyPassword(
    actorId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    if (currentPassword === newPassword) {
      throw AppError.validation({
        newPassword: ["Choose a new password that differs from your current password."],
      });
    }
    const user = await this.prisma.user.findFirst({
      where: { id: actorId, role: "ADMIN", status: "ACTIVE", deletedAt: null },
      select: { id: true, adminPasswordHash: true },
    });
    if (!user || !user.adminPasswordHash) {
      throw AppError.unauthenticated("Unable to verify your current password.");
    }
    const valid = await verifyAdminPassword(currentPassword, user.adminPasswordHash);
    if (!valid) {
      throw AppError.validation({
        currentPassword: ["Current password is incorrect."],
      });
    }
    const nextHash = await hashAdminPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: actorId },
        data: { adminPasswordHash: nextHash },
      });
      await this.audit(
        tx,
        actorId,
        "admin.account.password_change",
        "user",
        actorId,
        {},
      );
    });
    return { updated: true };
  }

  async revokeMySessions(actorId: string) {
    const now = new Date();
    const { count } = await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshSession.updateMany({
        where: { userId: actorId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.audit(
        tx,
        actorId,
        "admin.account.sessions_revoked",
        "user",
        actorId,
        { revokedCount: revoked.count },
      );
      return revoked;
    });
    return { revokedCount: count };
  }

  async createAdministrator(
    input: {
      displayName: string;
      email: string;
      phone: string | null;
      password: string;
      roleId: string | null;
    },
    actorId: string,
  ) {
    const email = input.email.trim().toLowerCase();
    const phone = input.phone?.trim() || null;
    const displayName = input.displayName.trim();
    const passwordHash = await hashAdminPassword(input.password);
    const now = new Date();

    return this.manageRoles(actorId, async (tx) => {
      if (
        input.roleId &&
        !(await tx.consoleRole.findUnique({
          where: { id: input.roleId },
          select: { id: true },
        }))
      ) {
        throw AppError.notFound("That console role");
      }

      const existing = await tx.user.findFirst({
        where: {
          deletedAt: null,
          OR: [
            { email: { equals: email, mode: "insensitive" } },
            ...(phone ? [{ phone }] : []),
          ],
        },
        select: { id: true, role: true, email: true, phone: true, displayName: true },
      });

      if (existing) {
        if (existing.role === "ADMIN") {
          throw conflict("An administrator account with this email or phone already exists.");
        }
        const promoted = await tx.user.update({
          where: { id: existing.id },
          data: {
            role: "ADMIN",
            status: "ACTIVE",
            displayName: existing.displayName || displayName,
            email: existing.email || email,
            ...(phone && !existing.phone ? { phone } : {}),
            adminPasswordHash: passwordHash,
            consoleRoleId: input.roleId,
          },
          select: { id: true, displayName: true, email: true, phone: true },
        });
        await this.audit(tx, actorId, "console.admin.promote", "user", promoted.id, {
          email,
          roleId: input.roleId,
        });
        return { id: promoted.id, promoted: true };
      }

      const created = await tx.user.create({
        data: {
          displayName,
          email,
          ...(phone ? { phone } : {}),
          role: "ADMIN",
          status: "ACTIVE",
          emailVerifiedAt: now,
          adminPasswordHash: passwordHash,
          consoleRoleId: input.roleId,
        },
        select: { id: true },
      });
      await this.audit(tx, actorId, "console.admin.create", "user", created.id, {
        email,
        roleId: input.roleId,
      });
      return { id: created.id, promoted: false };
    });
  }

  async resetAdministratorPassword(
    targetId: string,
    newPassword: string,
    actorId: string,
  ) {
    if (targetId === actorId) {
      throw AppError.forbidden("Use My Account to change your own password.");
    }
    const passwordHash = await hashAdminPassword(newPassword);
    const now = new Date();
    return this.manageRoles(actorId, async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: targetId, role: "ADMIN", deletedAt: null },
        data: { adminPasswordHash: passwordHash },
      });
      if (!count) throw AppError.notFound("That administrator");
      await tx.refreshSession.updateMany({
        where: { userId: targetId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.audit(
        tx,
        actorId,
        "console.admin.password_reset",
        "user",
        targetId,
        {},
      );
      return { id: targetId, reset: true };
    });
  }

  async setAdministratorStatus(
    targetId: string,
    status: "ACTIVE" | "INACTIVE",
    actorId: string,
  ) {
    if (targetId === actorId) {
      throw AppError.forbidden("You cannot suspend your own administrator account.");
    }
    const now = new Date();
    return this.manageRoles(actorId, async (tx) => {
      const existing = await tx.user.findFirst({
        where: { id: targetId, role: "ADMIN", deletedAt: null },
        select: { id: true, status: true },
      });
      if (!existing) throw AppError.notFound("That administrator");
      await tx.user.update({
        where: { id: targetId },
        data: { status },
      });
      if (status === "INACTIVE") {
        await tx.refreshSession.updateMany({
          where: { userId: targetId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      await this.audit(
        tx,
        actorId,
        "console.admin.status_change",
        "user",
        targetId,
        { from: existing.status, to: status },
      );
      return { id: targetId, status };
    });
  }

  async revokeAdministratorSessions(targetId: string, actorId: string) {
    const now = new Date();
    return this.manageRoles(actorId, async (tx) => {
      const existing = await tx.user.findFirst({
        where: { id: targetId, role: "ADMIN", deletedAt: null },
        select: { id: true },
      });
      if (!existing) throw AppError.notFound("That administrator");
      const revoked = await tx.refreshSession.updateMany({
        where: { userId: targetId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.audit(
        tx,
        actorId,
        "console.admin.sessions_revoked",
        "user",
        targetId,
        { revokedCount: revoked.count },
      );
      return { id: targetId, revokedCount: revoked.count };
    });
  }

  saveRole(
    id: string | null,
    input: { name: string; permissions: string[] },
    actorId: string,
  ) {
    const data = {
      name: input.name,
      permissions: [...new Set(input.permissions)],
    };
    return this.manageRoles(actorId, async (tx) => {
      const role = id
        ? await tx.consoleRole.update({ where: { id }, data })
        : await tx.consoleRole.create({ data });
      await this.audit(
        tx,
        actorId,
        id ? "console.role.update" : "console.role.create",
        "console_role",
        role.id,
        data,
      );
      return role;
    });
  }

  deleteRole(id: string, actorId: string) {
    return this.manageRoles(actorId, async (tx) => {
      await tx.consoleRole.delete({ where: { id } });
      await this.audit(
        tx,
        actorId,
        "console.role.delete",
        "console_role",
        id,
        {},
      );
      return { deleted: true };
    });
  }

  assign(id: string, roleId: string | null, actorId: string) {
    if (id === actorId)
      throw AppError.forbidden("You cannot change your own console role.");
    return this.manageRoles(actorId, async (tx) => {
      if (
        roleId &&
        !(await tx.consoleRole.findUnique({
          where: { id: roleId },
          select: { id: true },
        }))
      ) {
        throw AppError.notFound("That console role");
      }
      const { count } = await tx.user.updateMany({
        where: { id, role: "ADMIN", deletedAt: null },
        data: { consoleRoleId: roleId },
      });
      if (!count) throw AppError.notFound("That administrator");
      await this.audit(tx, actorId, "console.role.assign", "user", id, {
        roleId,
      });
      return { id, roleId };
    });
  }

  private async manageRoles<T>(
    actorId: string,
    action: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const actor = await tx.user.findFirst({
            where: {
              id: actorId,
              role: "ADMIN",
              status: "ACTIVE",
              deletedAt: null,
              consoleRoleId: null,
            },
            select: { id: true },
          });
          if (!actor)
            throw AppError.forbidden(
              "Unrestricted administrator access is required.",
            );
          return action(tx);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      if (error.code === "P2002")
        throw conflict("A role with that name already exists.");
      if (error.code === "P2003")
        throw conflict(
          "Remove this role from every administrator before deleting it.",
        );
      if (error.code === "P2025") throw AppError.notFound("That console role");
      if (error.code === "P2034")
        throw conflict("Roles changed concurrently. Reload and try again.");
      throw error;
    }
  }

  private audit(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    subjectType: string,
    subjectId: string | null,
    changes: Prisma.InputJsonObject,
  ) {
    return tx.auditLog.create({
      data: {
        actorId,
        actorRole: "admin",
        action,
        subjectType,
        subjectId,
        changes,
      },
    });
  }
}
