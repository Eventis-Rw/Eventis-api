import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";
import type {
  AgeDocumentType,
  AgeVerificationStatus,
  LoveGender,
  LoveInterestedIn,
  LoveRelationshipGoal,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";
import {
  adult,
  defaultPermissions,
  type Permissions,
} from "../domain/admin-membership.js";
import type { LoveProfileWithPhotos } from "../infrastructure/findlove.repository.js";
import { FindLoveRepository } from "../infrastructure/findlove.repository.js";
import {
  ageFromDate,
  toAgeVerificationResponse,
  toConnectionResponse,
  toLoveProfileResponse,
} from "../mappers/findlove.mapper.js";

import { FindLoveNotificationService } from "./findlove-notification.service.js";

const MIN_AGE = 18;

@Injectable()
export class FindLoveService {
  /** Called when permanently deleting an account. */
  async revokeActiveSubscriptions(userId: string, now: Date): Promise<void> {
    await this.findlove.revokeActiveSubscriptions(userId, now);
  }

  async ageVerificationDocument(id: string, side: "front" | "back") {
    const verification = await this.findlove.ageVerificationDocument(id);
    const key =
      side === "front" ? verification?.frontKey : verification?.backKey;
    if (!key) throw AppError.notFound("Verification document");
    const file = await this.storage.getPrivateObject(key);
    if (!file) throw AppError.notFound("Verification document");
    return file;
  }
  constructor(
    private readonly findlove: FindLoveRepository,
    private readonly clock: Clock,
    private readonly storage: StorageService,
    private readonly notifications: FindLoveNotificationService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private readonly photoUrl = (key: string) => this.storage.getPublicUrl(key);

  private present(profile: LoveProfileWithPhotos) {
    return toLoveProfileResponse(profile, this.photoUrl);
  }

  private presentConnection(
    row: Parameters<typeof toConnectionResponse>[0],
    viewerProfileId: string,
  ) {
    return toConnectionResponse(row, viewerProfileId, this.photoUrl);
  }

  async submitAgeVerification(
    userId: string,
    input: {
      documentType: AgeDocumentType;
      frontKey: string;
      backKey?: string | null | undefined;
      dateOfBirth?: Date | undefined;
      adultConfirmed: boolean;
      termsVersion?: string | undefined;
    },
  ) {
    if (!input.adultConfirmed) {
      throw AppError.validation({
        adultConfirmed: ["Confirm that you are at least 18 years old"],
      });
    }
    if (input.dateOfBirth && ageFromDate(input.dateOfBirth) < MIN_AGE) {
      throw AppError.validation({
        dateOfBirth: ["You must be at least 18 years old"],
      });
    }
    const now = this.clock.now();
    const row = await this.findlove.createAgeVerification({
      userId,
      documentType: input.documentType,
      frontKey: input.frontKey.trim(),
      backKey: input.backKey?.trim() || null,
      dateOfBirth: input.dateOfBirth ?? null,
      adultConfirmedAt: now,
      termsVersion: input.termsVersion ?? null,
      termsAcceptedAt: input.termsVersion ? now : null,
    });
    if (
      this.env.FINDLOVE_AGE_AUTO_APPROVE &&
      this.env.NODE_ENV !== "production"
    ) {
      // DEV ONLY: stand in for the admin reviewer so the flow can be tested end to end.
      const approved = await this.findlove.reviewAgeVerification({
        id: row.id,
        status: "VERIFIED",
        reviewerId: userId,
        rejectionReason: null,
        dateOfBirth: input.dateOfBirth ?? null,
        now: this.clock.now(),
      });
      if (approved) return toAgeVerificationResponse(approved);
    }
    return toAgeVerificationResponse(row);
  }

  async getAgeVerification(userId: string) {
    const row = await this.findlove.getLatestAgeVerification(userId);
    const approved = await this.autoApproveIfEligible(userId, row);
    return approved ? toAgeVerificationResponse(approved) : null;
  }

  /**
   * DEV ONLY: a verification already sitting in PROCESSING/MANUAL_REVIEW (for
   * example because it was submitted before FINDLOVE_AGE_AUTO_APPROVE was
   * turned on) never resolves on its own otherwise, since "Check again" only
   * re-reads the row. Standing in for the admin reviewer here too, so the only
   * real check stays "is the recorded date of birth 18+", the same one
   * submitAgeVerification already runs.
   */
  private async autoApproveIfEligible(
    userId: string,
    row: Awaited<ReturnType<FindLoveRepository["getLatestAgeVerification"]>>,
  ) {
    if (!row) return row;
    if (row.status !== "PROCESSING" && row.status !== "MANUAL_REVIEW")
      return row;
    if (
      !this.env.FINDLOVE_AGE_AUTO_APPROVE ||
      this.env.NODE_ENV === "production"
    )
      return row;
    if (!row.dateOfBirth || ageFromDate(row.dateOfBirth) < MIN_AGE) return row;
    const approved = await this.findlove.reviewAgeVerification({
      id: row.id,
      status: "VERIFIED",
      reviewerId: userId,
      rejectionReason: null,
      dateOfBirth: row.dateOfBirth,
      now: this.clock.now(),
    });
    return approved ?? row;
  }

  async listAgeVerifications(input: {
    page: number;
    limit: number;
    status?: AgeVerificationStatus | undefined;
  }) {
    const { items, total } = await this.findlove.listAgeVerifications({
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      status: input.status,
    });
    return {
      items: items.map(toAgeVerificationResponse),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async reviewAgeVerification(
    adminUserId: string,
    id: string,
    input: {
      status: AgeVerificationStatus;
      rejectionReason?: string | null | undefined;
      dateOfBirth?: Date | undefined;
    },
  ) {
    if (input.status === "REJECTED" && !input.rejectionReason?.trim()) {
      throw AppError.validation({
        rejectionReason: ["Explain why the verification was rejected"],
      });
    }
    if (
      input.status === "VERIFIED" &&
      input.dateOfBirth &&
      ageFromDate(input.dateOfBirth) < MIN_AGE
    ) {
      throw AppError.validation({
        dateOfBirth: ["The verified date of birth is under 18"],
      });
    }
    const row = await this.findlove.reviewAgeVerification({
      id,
      status: input.status,
      reviewerId: adminUserId,
      rejectionReason:
        input.status === "REJECTED"
          ? (input.rejectionReason?.trim() ?? null)
          : null,
      dateOfBirth: input.dateOfBirth ?? null,
      now: this.clock.now(),
    });
    if (!row) throw AppError.notFound("That age verification");
    return toAgeVerificationResponse(row);
  }

  async getOnboarding(userId: string) {
    const facts = await this.findlove.accessFacts(userId, this.clock.now());
    if (facts.user?.status !== "ACTIVE" || facts.user.deletedAt)
      throw AppError.forbidden("This account is not active");
    return { step: await this.onboardingStep(userId, facts) };
  }

  private async onboardingStep(
    userId: string,
    facts: Awaited<ReturnType<FindLoveRepository["accessFacts"]>>,
  ) {
    if (
      !facts.verification ||
      !["PROCESSING", "MANUAL_REVIEW", "VERIFIED"].includes(
        facts.verification.status,
      )
    )
      return "verification" as const;
    const profile = await this.findlove.getProfile(userId);
    if (!profile) return "profile" as const;
    if (!facts.subscription) {
      const hasSubmittedPayment =
        typeof this.findlove.hasSubmittedMembershipPayment === "function"
          ? await this.findlove.hasSubmittedMembershipPayment(userId)
          : await this.findlove.hasSubmittedPrivatePayment(userId);
      if (!hasSubmittedPayment) return "payment" as const;
    }
    return "complete" as const;
  }

  async getMyProfile(userId: string) {
    const profile = await this.findlove.getProfile(userId);
    return profile ? this.present(profile) : null;
  }

  async getProfileById(userId: string, profileId: string) {
    const viewerFacts = await this.assertCanBrowse(userId);
    const profile = await this.findlove.findProfileById(profileId);
    if (!profile || profile.isHidden) {
      throw AppError.notFound("That Love profile");
    }
    const targetFacts = await this.assertVerified(profile.userId);
    const viewerTier =
      (viewerFacts.subscription?.accountType ??
        viewerFacts.user?.findLoveProfileType) === "PRIVATE"
        ? "PRIVATE"
        : "PUBLIC";
    const targetTier =
      (targetFacts.subscription?.accountType ??
        targetFacts.user?.findLoveProfileType) === "PRIVATE"
        ? "PRIVATE"
        : "PUBLIC";
    if (
      viewerTier !== "PRIVATE" &&
      targetTier === "PRIVATE" &&
      profile.userId !== userId
    ) {
      // Allow viewing a Private member only if they already have an open/accepted connection with this Public viewer.
      const viewerProfile = await this.findlove.getProfile(userId);
      const existingConnection = viewerProfile
        ? await this.findlove.findConnectionBetween(viewerProfile.id, profile.id)
        : null;
      if (
        !existingConnection ||
        !["PENDING", "ACCEPTED"].includes(existingConnection.status)
      ) {
        throw AppError.notFound("That Love profile");
      }
    }
    return this.present(profile);
  }

  async createProfile(
    userId: string,
    input: {
      accountType?: "PUBLIC" | "PRIVATE";
      username: string;
      gender: LoveGender;
      interestedIn: LoveInterestedIn;
      dateOfBirth: Date;
      country: string;
      city?: string | undefined;
      neighborhood?: string | undefined;
      occupation?: string | null | undefined;
      bio?: string | null | undefined;
      interests?: string[] | undefined;
      relationshipGoal?: LoveRelationshipGoal | null | undefined;
      lookingFor?: string | null | undefined;
      photoKeys?: string[] | undefined;
    },
  ) {
    if (ageFromDate(input.dateOfBirth) < MIN_AGE) {
      throw AppError.validation({
        dateOfBirth: ["You must be at least 18 years old"],
      });
    }
    const verification = await this.findlove.getLatestAgeVerification(userId);
    if (
      !verification ||
      !["PROCESSING", "MANUAL_REVIEW", "VERIFIED"].includes(verification.status)
    ) {
      throw AppError.forbidden(
        "Submit age verification before creating a Love profile",
      );
    }
    const dateOfBirth = verification.dateOfBirth ?? input.dateOfBirth;
    if (ageFromDate(dateOfBirth) < MIN_AGE)
      throw AppError.forbidden("FindLove is for adults 18 and older");
    const existing = await this.findlove.getProfile(userId);
    if (existing) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "You already have a Love profile",
      );
    }
    const username = normalizeUsername(input.username);
    if (await this.findlove.usernameExists(username)) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "That username is already taken",
      );
    }
    assertPhotos(input.photoKeys ?? []);
    const profile = await this.findlove.createProfile({
      userId,
      accountType: input.accountType ?? "PUBLIC",
      username,
      gender: input.gender,
      interestedIn: input.interestedIn,
      dateOfBirth,
      country: input.country.trim(),
      city: input.city?.trim() ?? "",
      neighborhood: input.neighborhood?.trim() ?? "",
      occupation: input.occupation?.trim() || null,
      bio: input.bio?.trim() || null,
      interests: unique(input.interests ?? []),
      relationshipGoal: input.relationshipGoal ?? null,
      lookingFor: input.lookingFor?.trim() || null,
      photoKeys: input.photoKeys ?? [],
    });
    return this.present(profile);
  }

  async updateProfile(
    userId: string,
    input: {
      username?: string | undefined;
      gender?: LoveGender | undefined;
      interestedIn?: LoveInterestedIn | undefined;
      dateOfBirth?: Date | undefined;
      country?: string | undefined;
      city?: string | undefined;
      neighborhood?: string | undefined;
      occupation?: string | null | undefined;
      bio?: string | null | undefined;
      interests?: string[] | undefined;
      relationshipGoal?: LoveRelationshipGoal | null | undefined;
      lookingFor?: string | null | undefined;
      isHidden?: boolean | undefined;
    },
  ) {
    if (input.dateOfBirth && ageFromDate(input.dateOfBirth) < MIN_AGE) {
      throw AppError.validation({
        dateOfBirth: ["You must be at least 18 years old"],
      });
    }
    const profile = await this.findlove.getProfile(userId);
    if (!profile) throw AppError.notFound("Your Love profile");

    let nextUsername: string | undefined;
    if (input.username !== undefined) {
      const normalized = normalizeUsername(input.username);
      if (normalized !== profile.username) {
        if (await this.findlove.usernameExists(normalized)) {
          throw AppError.conflict(
            ERROR_CODES.VALIDATION_FAILED,
            "That username is already taken",
          );
        }
        nextUsername = normalized;
      }
    }

    try {
      const updated = await this.findlove.updateProfile(userId, {
        ...(nextUsername !== undefined ? { username: nextUsername } : {}),
        ...(input.gender !== undefined ? { gender: input.gender } : {}),
        ...(input.interestedIn !== undefined
          ? { interestedIn: input.interestedIn }
          : {}),
        ...(input.dateOfBirth !== undefined
          ? { dateOfBirth: input.dateOfBirth }
          : {}),
        ...(input.country !== undefined ? { country: input.country.trim() } : {}),
        ...(input.city !== undefined ? { city: input.city.trim() } : {}),
        ...(input.neighborhood !== undefined
          ? { neighborhood: input.neighborhood.trim() }
          : {}),
        ...(input.occupation !== undefined
          ? { occupation: input.occupation?.trim() || null }
          : {}),
        ...(input.bio !== undefined ? { bio: input.bio?.trim() || null } : {}),
        ...(input.interests !== undefined
          ? { interests: unique(input.interests) }
          : {}),
        ...(input.relationshipGoal !== undefined
          ? { relationshipGoal: input.relationshipGoal }
          : {}),
        ...(input.lookingFor !== undefined
          ? { lookingFor: input.lookingFor?.trim() || null }
          : {}),
        ...(input.isHidden !== undefined ? { isHidden: input.isHidden } : {}),
        lastActiveAt: this.clock.now(),
      });
      return this.present(updated);
    } catch (error) {
      if (
        nextUsername !== undefined &&
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "P2002"
      ) {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "That username is already taken",
        );
      }
      throw error;
    }
  }

  async replacePhotos(userId: string, photoKeys: string[]) {
    assertPhotos(photoKeys);
    const profile = await this.findlove.getProfile(userId);
    if (!profile) throw AppError.notFound("Your Love profile");
    const updated = await this.findlove.replacePhotos(
      userId,
      profile.id,
      photoKeys,
    );
    return this.present(updated);
  }

  async discover(
    userId: string,
    input: {
      page: number;
      limit: number;
      country?: string | undefined;
      city?: string | undefined;
      gender?: LoveGender | undefined;
      minAge?: number | undefined;
      maxAge?: number | undefined;
    },
  ) {
    const viewerFacts = await this.assertCanBrowse(userId);
    const profile = await this.findlove.getProfile(userId);
    if (
      input.minAge !== undefined &&
      input.maxAge !== undefined &&
      input.minAge > input.maxAge
    ) {
      throw AppError.validation({ minAge: ["minAge must be below maxAge"] });
    }
    if (profile) await this.findlove.touchProfile(profile.id, this.clock.now());
    const viewerTier =
      (viewerFacts.subscription?.accountType ??
        viewerFacts.user?.findLoveProfileType) === "PRIVATE"
        ? "PRIVATE"
        : "PUBLIC";
    const { items, total } = await this.findlove.discover({
      requesterId: userId,
      viewerTier,
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      city: input.city,
      gender: input.gender,
      minAge: input.minAge,
      maxAge: input.maxAge,
    });
    return {
      items: items.map((item) => this.present(item)),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async like(userId: string, targetProfileId: string) {
    const profile = await this.requireEligibleProfile(userId);
    if (profile.id === targetProfileId) {
      throw AppError.validation({ profileId: ["You cannot like yourself"] });
    }
    const target = await this.findlove.findProfileById(targetProfileId);
    if (!target || target.isHidden) {
      throw AppError.notFound("That Love profile");
    }
    const actorAccess = await this.assertEligible(userId);
    const targetAccess = await this.assertVerified(target.userId);
    const permissions =
      (actorAccess.subscription
        ?.permissionsSnapshot as unknown as Permissions | null) ??
      defaultPermissions();
    const actorTier =
      (actorAccess.subscription?.accountType ??
        actorAccess.user?.findLoveProfileType) === "PRIVATE"
        ? "private"
        : "public";
    const targetTier =
      (targetAccess.subscription?.accountType ??
        targetAccess.user?.findLoveProfileType) === "PRIVATE"
        ? "private"
        : "public";
    if (!permissions[actorTier][targetTier])
      throw AppError.forbidden(
        "Your membership cannot initiate this connection",
      );
    await this.findlove.createLike(profile.id, target.id);
    const reciprocal = await this.findlove.findLike(target.id, profile.id);
    if (!reciprocal) {
      return { liked: true, matched: false, connectionId: null };
    }
    const before = await this.findlove.findConnectionBetween(
      profile.id,
      target.id,
    );
    const connection = await this.findlove.upsertAcceptedConnection(
      profile.id,
      target.id,
    );
    // The liker sees the match in the reply; tell the other member.
    if (before?.status !== "ACCEPTED") {
      await this.notifications.matched({
        userId: target.userId,
        other: profile,
        connectionId: connection.id,
      });
    }
    return {
      liked: true,
      matched: true,
      connectionId: connection.id,
    };
  }

  async sendConnection(
    userId: string,
    input: { profileId: string; message?: string | null | undefined },
  ) {
    const profile = await this.requireEligibleProfile(userId);
    if (profile.id === input.profileId) {
      throw AppError.validation({
        profileId: ["You cannot connect with yourself"],
      });
    }
    const target = await this.findlove.findProfileById(input.profileId);
    if (!target || target.isHidden) {
      throw AppError.notFound("That Love profile");
    }
    const actorAccess = await this.assertEligible(userId);
    const targetAccess = await this.assertVerified(target.userId);
    const permissions =
      (actorAccess.subscription
        ?.permissionsSnapshot as unknown as Permissions | null) ??
      defaultPermissions();
    const actorTier =
      (actorAccess.subscription?.accountType ??
        actorAccess.user?.findLoveProfileType) === "PRIVATE"
        ? "private"
        : "public";
    const targetTier =
      (targetAccess.subscription?.accountType ??
        targetAccess.user?.findLoveProfileType) === "PRIVATE"
        ? "private"
        : "public";
    if (!permissions[actorTier][targetTier])
      throw AppError.forbidden(
        "Your membership cannot initiate this connection",
      );
    const existing = await this.findlove.findConnectionBetween(
      profile.id,
      target.id,
    );
    if (existing) {
      if (existing.status === "ACCEPTED") {
        return { connection: this.presentConnection(existing, profile.id) };
      }
      if (existing.status === "PENDING") {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "A connection request already exists",
        );
      }
    }
    const connection = await this.findlove.createConnection({
      fromProfileId: profile.id,
      toProfileId: target.id,
      message: input.message?.trim() || null,
    });
    await this.notifications.requestReceived({
      recipientUserId: target.userId,
      sender: profile,
      connectionId: connection.id,
      note: connection.message,
    });
    return {
      connection: this.presentConnection(
        { ...connection, fromProfile: profile, toProfile: target },
        profile.id,
      ),
    };
  }

  async listConnections(
    userId: string,
    direction: "incoming" | "outgoing" | "accepted",
  ) {
    const profile = await this.requireEligibleProfile(userId);
    const rows = await this.findlove.listConnections({
      profileId: profile.id,
      direction,
    });
    return {
      items: rows.map((row) => this.presentConnection(row, profile.id)),
    };
  }

  async respondToConnection(
    userId: string,
    id: string,
    status: "ACCEPTED" | "DECLINED" | "CANCELLED" | "REMOVED",
  ) {
    const profile = await this.requireEligibleProfile(userId);
    const connection = await this.findlove.findConnection(id);
    if (!connection) throw AppError.notFound("That connection");
    const involved =
      connection.fromProfileId === profile.id ||
      connection.toProfileId === profile.id;
    if (!involved) throw AppError.forbidden();
    if (status === "ACCEPTED" || status === "DECLINED") {
      if (connection.toProfileId !== profile.id) {
        throw AppError.forbidden("Only the recipient can respond");
      }
      if (connection.status !== "PENDING") {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "This connection is no longer pending",
        );
      }
    }
    if (status === "CANCELLED") {
      if (connection.fromProfileId !== profile.id) {
        throw AppError.forbidden("Only the sender can cancel this request");
      }
      if (connection.status !== "PENDING") {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "This connection is no longer pending",
        );
      }
    }
    if (status === "REMOVED" && connection.status !== "ACCEPTED") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Only accepted connections can be removed",
      );
    }
    const row = await this.findlove.updateConnectionStatus(
      id,
      status,
      status === "REMOVED" ? null : this.clock.now(),
    );
    if (status === "ACCEPTED") {
      await this.notifications.requestAccepted({
        senderUserId: connection.fromProfile.userId,
        accepter: profile,
        connectionId: connection.id,
      });
    }
    return { connection: this.presentConnection(row, profile.id) };
  }

  /** Strict cancel: only the sender, only while still PENDING. Conflicts otherwise. */
  async cancelConnection(userId: string, id: string) {
    return this.respondToConnection(userId, id, "CANCELLED");
  }

  /**
   * Unified removal for the mobile client's single "Cancel"/"Disconnect"
   * button: cancels a still-PENDING request the caller sent, or removes an
   * ACCEPTED connection either side can walk away from.
   */
  async removeConnection(userId: string, id: string) {
    const profile = await this.requireEligibleProfile(userId);
    const connection = await this.findlove.findConnection(id);
    if (!connection) throw AppError.notFound("That connection");
    const isSender = connection.fromProfileId === profile.id;
    const isRecipient = connection.toProfileId === profile.id;
    if (!isSender && !isRecipient) throw AppError.forbidden();
    if (connection.status === "ACCEPTED") {
      return this.respondToConnection(userId, id, "REMOVED");
    }
    if (connection.status === "PENDING") {
      if (!isSender) {
        throw AppError.forbidden("Only the sender can cancel this request");
      }
      return this.respondToConnection(userId, id, "CANCELLED");
    }
    throw AppError.conflict(
      ERROR_CODES.VALIDATION_FAILED,
      "This connection cannot be removed",
    );
  }

  private async assertCanBrowse(userId: string) {
    const facts = await this.findlove.accessFacts(userId, this.clock.now());
    if (facts.user?.status !== "ACTIVE" || facts.user.deletedAt) {
      throw AppError.forbidden("This account is not active");
    }
    if (
      facts.verification?.dateOfBirth &&
      !adult(
        facts.verification.dateOfBirth.toISOString().slice(0, 10),
        this.clock.nowMs(),
      )
    )
      throw AppError.forbidden("FindLove is for adults 18 and older");
    const step = await this.onboardingStep(userId, facts);
    if (step !== "complete")
      throw AppError.forbidden(
        "Complete your FindLove onboarding submissions before browsing",
      );
    return facts;
  }

  private async assertVerified(userId: string) {
    const facts = await this.findlove.accessFacts(userId, this.clock.now());
    if (facts.user?.status !== "ACTIVE" || facts.user.deletedAt)
      throw AppError.forbidden("This account is not active");
    if (
      facts.verification?.status !== "VERIFIED" ||
      !facts.verification.dateOfBirth ||
      !adult(
        facts.verification.dateOfBirth.toISOString().slice(0, 10),
        this.clock.nowMs(),
      )
    )
      throw AppError.forbidden("Verified adult eligibility is required");
    return facts;
  }

  private async assertEligible(userId: string) {
    const facts = await this.assertVerified(userId);
    if (!facts.subscription)
      throw AppError.forbidden(
        "An active FindLove membership is required",
      );
    return facts;
  }

  private async requireEligibleProfile(userId: string) {
    await this.assertEligible(userId);
    return this.requireProfile(userId);
  }

  private async requireProfile(userId: string) {
    const profile = await this.findlove.getProfile(userId);
    if (!profile) throw AppError.notFound("Your Love profile");
    return profile;
  }
}

function normalizeUsername(value: string): string {
  const username = value.trim().replace(/^@+/, "").toLowerCase();
  if (!/^[a-z0-9._]{3,20}$/.test(username)) {
    throw AppError.validation({
      username: ["Use 3-20 lowercase letters, numbers, dots or underscores"],
    });
  }
  return username;
}

function assertPhotos(photoKeys: string[]): void {
  if (photoKeys.length < 2 || photoKeys.length > 4) {
    throw AppError.validation({
      photoKeys: [
        "Add a profile picture and a background picture, with up to two optional extra pictures",
      ],
    });
  }
  if (photoKeys.some((key) => !key.trim())) {
    throw AppError.validation({ photoKeys: ["Photo keys cannot be empty"] });
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
