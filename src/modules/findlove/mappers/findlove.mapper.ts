import type { AgeVerification, LoveConnection } from "@prisma/client";

import type { LoveProfileWithPhotos } from "../infrastructure/findlove.repository.js";

export function ageFromDate(
  dateOfBirth: Date,
  // eslint-disable-next-line no-restricted-syntax -- Default only; callers inject `now` for testability.
  now = new Date(),
): number {
  let age = now.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const month = now.getUTCMonth() - dateOfBirth.getUTCMonth();
  if (
    month < 0 ||
    (month === 0 && now.getUTCDate() < dateOfBirth.getUTCDate())
  ) {
    age -= 1;
  }
  return age;
}

/** Turns a stored photo key into a URL the app can load. */
export type PhotoUrlResolver = (key: string) => string | null;

const noPhotoUrl: PhotoUrlResolver = () => null;

function latestDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (a && b) return a.getTime() >= b.getTime() ? a : b;
  return a ?? b ?? null;
}

export function toLoveProfileResponse(
  profile: LoveProfileWithPhotos,
  photoUrl: PhotoUrlResolver = noPhotoUrl,
) {
  const effectiveLastActiveAt = latestDate(
    profile.lastActiveAt,
    profile.user?.lastSeenAt,
  );
  return {
    id: profile.id,
    userId: profile.userId,
    username: profile.username,
    gender: profile.gender,
    interestedIn: profile.interestedIn,
    dateOfBirth: profile.dateOfBirth.toISOString().slice(0, 10),
    age: ageFromDate(profile.dateOfBirth),
    country: profile.country,
    city: profile.city,
    neighborhood: profile.neighborhood,
    occupation: profile.occupation,
    bio: profile.bio,
    interests: profile.interests,
    relationshipGoal: profile.relationshipGoal,
    lookingFor: profile.lookingFor,
    isHidden: profile.isHidden,
    lastActiveAt: effectiveLastActiveAt?.toISOString() ?? null,
    photos: profile.photos.map((photo) => ({
      id: photo.id,
      key: photo.key,
      url: photoUrl(photo.key),
      position: photo.position,
      role:
        photo.position === 0
          ? "PROFILE"
          : photo.position === 1
            ? "BACKGROUND"
            : "EXTRA",
      isPrimary: photo.isPrimary,
    })),
    createdAt: profile.createdAt.toISOString(),
  };
}

export function toAgeVerificationResponse(row: AgeVerification) {
  return {
    id: row.id,
    documentType: row.documentType,
    status: row.status,
    rejectionReason: row.rejectionReason,
    // Only the member's own verification is returned, so they may see their date of birth.
    dateOfBirth: row.dateOfBirth?.toISOString().slice(0, 10) ?? null,
    submittedAt: row.submittedAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    termsVersion: row.termsVersion,
    termsAcceptedAt: row.termsAcceptedAt?.toISOString() ?? null,
  };
}

export function toConnectionResponse(
  row: LoveConnection & {
    fromProfile?: LoveProfileWithPhotos | null;
    toProfile?: LoveProfileWithPhotos | null;
  },
  viewerProfileId: string,
  photoUrl: PhotoUrlResolver = noPhotoUrl,
) {
  const other =
    row.fromProfileId === viewerProfileId ? row.toProfile : row.fromProfile;
  return {
    id: row.id,
    status: row.status,
    message: row.message,
    conversationId: row.conversationId,
    direction: row.fromProfileId === viewerProfileId ? "outgoing" : "incoming",
    otherProfile: other ? toLoveProfileResponse(other, photoUrl) : null,
    createdAt: row.createdAt.toISOString(),
    respondedAt: row.respondedAt?.toISOString() ?? null,
  };
}
