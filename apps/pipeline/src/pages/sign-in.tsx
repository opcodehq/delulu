import { shadcn } from "@clerk/themes";
import { useEffect } from "react";
import { SignIn } from "../lib/clerk.ts";
import { deluluUrl } from "../lib/config.ts";
import { queryClient } from "../lib/queries.ts";

/** Already signed in to Delulu means never seeing this. */
export const SignInPage = () => {
  // The next person must not see anything the last one loaded.
  useEffect(() => queryClient.clear(), []);
  return (
    <main className="flex min-h-full items-center justify-center overflow-y-auto bg-background p-4">
      <SignIn
        appearance={{ baseTheme: shadcn }}
        routing="hash"
        signUpUrl={`${deluluUrl}/sign-up`}
        withSignUp={false}
      />
    </main>
  );
};
