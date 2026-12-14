// Review URLs can contain bearer aliases. Agency pages must also keep
// authentication steps and return identifiers out of third-party telemetry.
export function privatePage(pathname: string | null) {
  if (!pathname) {
    return true;
  }
  const root = pathname.split("/", 2)[1];
  return root === "share" || root === "b";
}
