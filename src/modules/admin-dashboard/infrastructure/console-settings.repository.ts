import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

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
  constructor(private readonly prisma: PrismaService) {}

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
    const [roles, administrators] = await Promise.all([
      this.prisma.consoleRole.findMany({ orderBy: { name: "asc" } }),
      this.prisma.user.findMany({
        where: { role: "ADMIN", deletedAt: null },
        select: {
          id: true,
          displayName: true,
          phone: true,
          consoleRoleId: true,
        },
        orderBy: { id: "asc" },
      }),
    ]);
    return { roles, administrators };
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
