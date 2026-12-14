import {
  type BrandPresentation,
  reviewAliasPattern,
} from "@delulu/core/domain/brand";

const prefix = "delulu:review:";
const ttl = 15 * 60 * 1000;
const identifier =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export const reviewRoot = (brand: BrandPresentation, id: string) =>
  `/b/${brand.publicSlug}/review/${id}`;
export function reviewStep(steps: readonly string[] | undefined) {
  const [id, action] = steps ?? [];
  if (
    !(id && identifier.test(id)) ||
    (action !== "sign-in" && action !== "sign-up")
  ) {
    return null;
  }
  return { id, action } as const;
}

// Keep the bearer alias out of authentication URLs. A separate tab or an
// unrelated sign-in must never consume a pending review.
export function startReview(brand: BrandPresentation, token: string) {
  if (!reviewAliasPattern.test(token)) {
    return null;
  }
  try {
    const id = crypto.randomUUID();
    sessionStorage.setItem(
      prefix + id,
      JSON.stringify({
        token,
        brandId: brand.id,
        revision: brand.revision,
        started: Date.now(),
      })
    );
    return reviewRoot(brand, id) + "/sign-in";
  } catch {
    return null;
  }
}
export function pendingReview(
  brand: BrandPresentation,
  id: string,
  consume: boolean
) {
  if (!identifier.test(id)) {
    return null;
  }
  const key = prefix + id;
  try {
    const record = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      !record ||
      record.brandId !== brand.id ||
      record.revision !== brand.revision ||
      typeof record.token !== "string" ||
      !reviewAliasPattern.test(record.token)
    ) {
      return null;
    }
    const age = Date.now() - record.started;
    if (!Number.isSafeInteger(record.started) || age < 0 || age >= ttl) {
      sessionStorage.removeItem(key);
      return null;
    }
    if (consume) {
      sessionStorage.removeItem(key);
    }
    return {
      destination: consume ? "/share/" + record.token : null,
      expiresAt: record.started + ttl,
    };
  } catch {
    return null;
  }
}
