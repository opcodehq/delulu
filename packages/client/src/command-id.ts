const pathId = /^[a-zA-Z0-9_-]+$/;
export function identifier(value: string) {
  if (!pathId.test(value)) {
    throw new Error("Invalid resource ID");
  }
  return value;
}
