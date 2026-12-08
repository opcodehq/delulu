import { ArticlesClient } from "@/features/articles/articles-client";
export const dynamic = "force-dynamic";
export default function WordPressCallbackPage() {
  return <ArticlesClient />;
}
