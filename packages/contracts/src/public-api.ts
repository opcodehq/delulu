import { HttpApi } from "effect/http-api";
import { selectPublicSdkGroups } from "./group-audience.mjs";
import { Api } from "./index";

// Filter before reflection so private schemas and tags cannot leak into public
// documents. Keep the complete Api for handler registration and internal clients.
export function publicApi() {
  const allowed = selectPublicSdkGroups(Object.keys(Api.groups));
  const [first, ...rest] = Object.values(Api.groups).filter((group) =>
    allowed.has(group.identifier)
  );
  if (!first) {
    throw new Error("Public API requires at least one published group");
  }
  return HttpApi.make(Api.identifier)
    .add(first, ...rest)
    .annotateMerge(Api.annotations);
}
