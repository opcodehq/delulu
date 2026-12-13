import { createMetaConsentClient } from "@delulu/client";
import { MetaConnect } from "@/features/advertising/meta-connect";

const client = createMetaConsentClient({
  baseUrl: location.origin,
  getToken: () => "fixture",
});
export function MetaPreview() {
  return (
    <MetaConnect
      client={client}
      redirectUri={location.origin + "/__meta"}
      sessionId={sessionStorage.getItem("fixtureSession") ?? "session"}
      userId="owner"
      workspaceId="workspace_a"
    />
  );
}
