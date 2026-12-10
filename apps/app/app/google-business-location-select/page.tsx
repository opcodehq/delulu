import { Suspense } from "react";
import { GoogleBusinessLocationSelect } from "@/app/google-business-location-select/google-business-location-select";

import { AuthorizationShell } from "@/shell/navigation/authorization-shell";

export const dynamic = "force-dynamic";

export default function GoogleBusinessLocationSelectPage() {
  return (
    <Suspense
      fallback={
        <AuthorizationShell>
          <output>Loading business locations…</output>
        </AuthorizationShell>
      }
    >
      <GoogleBusinessLocationSelect />
    </Suspense>
  );
}
