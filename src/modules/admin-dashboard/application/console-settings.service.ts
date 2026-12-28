import { Injectable } from "@nestjs/common";

import { ConsoleSettingsRepository } from "../infrastructure/console-settings.repository.js";

type Settings = {
  displayName: string;
  supportEmail: string | null;
  announcement: string | null;
  coinsEnabled?: boolean | undefined;
  giftsEnabled?: boolean | undefined;
  liveEnabled?: boolean | undefined;
  storiesEnabled?: boolean | undefined;
  maintenanceMode?: boolean | undefined;
  revision: number;
};

type RoleInput = { name: string; permissions: string[] };

@Injectable()
export class ConsoleSettingsService {
  constructor(private readonly settings: ConsoleSettingsRepository) {}

  async publicSettings() {
    const {
      displayName,
      supportEmail,
      announcement,
      coinsEnabled,
      giftsEnabled,
      liveEnabled,
      storiesEnabled,
      maintenanceMode,
    } = await this.settings.read();
    return {
      displayName,
      supportEmail,
      announcement,
      coinsEnabled,
      giftsEnabled,
      liveEnabled,
      storiesEnabled,
      maintenanceMode,
    };
  }

  read() {
    return this.settings.read();
  }

  save(body: Settings, actorId: string) {
    return this.settings.save(body, actorId);
  }

  listRoles() {
    return this.settings.listRoles();
  }

  saveRole(id: string | null, body: RoleInput, actorId: string) {
    return this.settings.saveRole(id, body, actorId);
  }

  deleteRole(id: string, actorId: string) {
    return this.settings.deleteRole(id, actorId);
  }

  assign(id: string, roleId: string | null, actorId: string) {
    return this.settings.assign(id, roleId, actorId);
  }

  getMyAccount(actorId: string) {
    return this.settings.getMyAccount(actorId);
  }

  changeMyPassword(actorId: string, currentPassword: string, newPassword: string) {
    return this.settings.changeMyPassword(actorId, currentPassword, newPassword);
  }

  revokeMySessions(actorId: string) {
    return this.settings.revokeMySessions(actorId);
  }

  createAdministrator(
    body: {
      displayName: string;
      email: string;
      phone: string | null;
      password: string;
      roleId: string | null;
    },
    actorId: string,
  ) {
    return this.settings.createAdministrator(body, actorId);
  }

  resetAdministratorPassword(targetId: string, newPassword: string, actorId: string) {
    return this.settings.resetAdministratorPassword(targetId, newPassword, actorId);
  }

  setAdministratorStatus(
    targetId: string,
    status: "ACTIVE" | "INACTIVE",
    actorId: string,
  ) {
    return this.settings.setAdministratorStatus(targetId, status, actorId);
  }

  revokeAdministratorSessions(targetId: string, actorId: string) {
    return this.settings.revokeAdministratorSessions(targetId, actorId);
  }
}
