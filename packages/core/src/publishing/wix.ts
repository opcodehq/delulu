export const wixGuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const wixTermFields = [
  {
    field: "categoryIds",
    name: "categories",
    label: "Wix category IDs",
    limit: 10,
  },
  { field: "tagIds", name: "tags", label: "Wix tag IDs", limit: 30 },
] as const;

export function wixTermIssue(ids: readonly string[], limit: number) {
  if (ids.length > limit) {
    return `Choose at most ${limit} IDs.`;
  }
  if (!(ids.length && ids.every((id) => wixGuidPattern.test(id)))) {
    return "Enter existing Wix IDs separated by commas.";
  }
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
    return "Enter each Wix ID once.";
  }
  return null;
}
