import { resolveApiBaseUrl } from "@/shell/public-api-client";

export async function registrationEnabled(): Promise<boolean> {
  try {
    const response = await fetch(`${resolveApiBaseUrl()}/v1/instance`, {
      cache: "no-store",
      redirect: "manual",
    });
    if (!response.ok) {
      return false;
    }
    const instance: unknown = await response.json();
    return (
      !!instance &&
      typeof instance === "object" &&
      "registrationEnabled" in instance &&
      instance.registrationEnabled === true
    );
  } catch {
    // Sign-in stays available when the deployment cannot confirm registration.
    return false;
  }
}
