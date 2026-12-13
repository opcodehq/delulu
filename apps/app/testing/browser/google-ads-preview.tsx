import { createGoogleAdsClient } from "@delulu/client";
import { GoogleConnect } from "@/features/advertising/google-connect";

const client = createGoogleAdsClient({
  baseUrl: location.origin,
  getToken: () => "fixture",
});
export function GoogleAdsPreview() {
  return (
    <GoogleConnect
      client={client}
      redirectUri={location.origin + "/__google-ads"}
      sessionId={sessionStorage.getItem("fixtureSession") ?? "session"}
      userId="owner"
      workspaceId="workspace_a"
    />
  );
}
