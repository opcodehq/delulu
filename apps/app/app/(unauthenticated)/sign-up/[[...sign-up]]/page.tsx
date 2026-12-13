import { SignUp } from "@delulu/auth";
import { redirect } from "next/navigation";
import { registrationEnabled } from "@/shell/registration";

export default async function Page() {
  if (!(await registrationEnabled())) {
    redirect("/sign-in?registration=disabled");
  }
  return <SignUp />;
}
