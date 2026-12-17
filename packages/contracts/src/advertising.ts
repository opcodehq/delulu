import { Schema } from "effect";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
  ValidationErrorResponse,
} from "./errors";
export const AdvertisingAttemptId = Schema.String.check(Schema.isUUID(4));
export const ConversionEventId = AdvertisingAttemptId.check(
  Schema.makeFilter((value) => value === value.toLowerCase())
);
export const conversionFields = {
  occurredAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  value: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  adUserData: Schema.Literal("granted"),
};
export const nonce = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)
);
export const AdvertisingStart = Schema.Struct({
  attemptId: AdvertisingAttemptId,
  proof: nonce,
  url: Schema.NonEmptyString,
  expiresAt: Schema.NonEmptyString,
});
const attempt = { attemptId: AdvertisingAttemptId, proof: nonce };
export const AdvertisingProof = Schema.Struct(attempt);
export const AdvertisingCallback = Schema.Struct({
  ...attempt,
  state: nonce,
  code: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
});
export const cursor = Schema.NonEmptyString.check(Schema.isMaxLength(32_768));
export const common = {
  params: { workspaceId: Schema.NonEmptyString },
  error: [
    ConflictErrorResponse,
    ForbiddenErrorResponse,
    NotFoundErrorResponse,
    ValidationErrorResponse,
    ProviderUnavailableErrorResponse,
  ],
};
