"use client";

import { Button } from "@delulu/design-system/components/ui/button";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useMutationAtom } from "@/shell/state/resources";

export function AgencyInvitationClient() {
  const { resources } = useApiClient();
  const workspace = useWorkspace();
  const router = useRouter();
  const token = useSearchParams().get("token") ?? "";
  const accept = useMutationAtom(resources.agencyCustomers.accept());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      await accept.mutateAsync(token);
      await workspace.refetch();
      setAccepted(true);
      router.replace("/agency/invitations");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not accept this invitation. Try again."
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <PageShell
      description="Join the customer workspaces assigned to you."
      page="Customer invitation"
      pages={["Agency"]}
    >
      <section className="max-w-xl space-y-4 rounded-lg border p-6">
        {accepted ? (
          <>
            <h2 className="font-semibold text-lg">Invitation accepted</h2>
            <p>
              Your assigned customers are now available in the workspace
              selector.
            </p>
            <Button className="min-h-11" onClick={() => router.push("/posts")}>
              Open publishing
            </Button>
          </>
        ) : (
          <>
            <p>
              Accept with the verified email address the agency invited. Your
              personal subscription stays separate.
            </p>
            <Button
              className="min-h-11"
              disabled={pending || !token}
              onClick={submit}
            >
              {pending ? "Accepting invitation…" : "Accept invitation"}
            </Button>
            {!token && (
              <output>
                Open the complete invitation link shared by your agency.
              </output>
            )}
          </>
        )}
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
      </section>
    </PageShell>
  );
}
