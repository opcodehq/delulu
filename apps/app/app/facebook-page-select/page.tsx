import { Suspense } from "react";
import { FacebookPageSelect } from "@/app/facebook-page-select/facebook-page-select";

import { AuthorizationShell } from "@/shell/navigation/authorization-shell";

export const dynamic = "force-dynamic";

export default function FacebookPageSelectPage() {
  return (
    <Suspense
      fallback={
        <AuthorizationShell>
          <output>Loading Facebook Pages…</output>
        </AuthorizationShell>
      }
    >
      <FacebookPageSelect />
    </Suspense>
  );
}
