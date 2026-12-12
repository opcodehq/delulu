export const apiUrl = (
  process.env.DELULU_API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "https://api.delulu.social"
).replace(/\/$/, "");
export const resource = process.env.API_RESOURCE || apiUrl;
