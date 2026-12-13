"use client";

import type { YouTubeSettings } from "@delulu/core/publishing/post";
import { youtubeRegionPattern } from "@delulu/core/publishing/youtube";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useState } from "react";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

type Category = YouTubeSettings["category"];

export function YouTubeCategory({
  providerId,
  category,
  onChange,
}: {
  providerId: string;
  category: Category;
  onChange: (value: Category) => void;
}) {
  const { resources } = useApiClient();
  const { workspaceId } = useWorkspace();
  const [regionCode, setRegionCode] = useState(category?.regionCode ?? "");
  const enabled = Boolean(workspaceId && youtubeRegionPattern.test(regionCode));
  const options = useResourceAtom({
    ...resources.connections.youtubeCategories(
      workspaceId ?? "",
      providerId,
      regionCode
    ),
    enabled,
    retry: 0,
    suspense: false,
    throwOnError: false,
  });
  const id = "youtube-category-" + providerId;
  const available = enabled && !options.isError ? options.data : undefined;
  const retained =
    category &&
    (category.regionCode !== regionCode ||
      !available?.some((item) => item.id === category.id));
  return (
    <div className="grid gap-2">
      <Label htmlFor={id + "-country"}>Category country</Label>
      <Input
        aria-describedby={id + "-hint"}
        autoComplete="off"
        id={id + "-country"}
        maxLength={2}
        onChange={(event) =>
          setRegionCode(event.currentTarget.value.toUpperCase())
        }
        placeholder="US"
        value={regionCode}
      />
      <p className="text-muted-foreground text-sm" id={id + "-hint"}>
        Enter a two-letter country code to browse categories. Choosing a country
        does not change who can watch.
      </p>
      <Label htmlFor={id}>Video category</Label>
      <select
        className="min-h-11 w-full rounded-md border bg-background px-3"
        id={id}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (!value) {
            onChange(undefined);
          } else if (available?.some((item) => item.id === value)) {
            onChange({ id: value, regionCode });
          }
        }}
        value={retained ? "saved" : (category?.id ?? "")}
      >
        <option value="">YouTube default</option>
        {retained && (
          <option value="saved">
            Saved category {category.id} ({category.regionCode})
          </option>
        )}
        {available?.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </select>
      {enabled && options.isPending && <output>Loading categories…</output>}
      {enabled && options.isError && (
        <div className="space-y-2">
          <p role="alert">
            Couldn’t load categories. Check the country code and connection.
          </p>
          <Button
            className="min-h-11"
            onClick={() => options.refetch()}
            variant="outline"
          >
            Retry categories
          </Button>
        </div>
      )}
      {available?.length === 0 && (
        <p>No assignable categories in this country.</p>
      )}
      {retained && category.regionCode === regionCode && available && (
        <p role="alert">
          Your saved category is unavailable. Choose another or select YouTube
          default.
        </p>
      )}
    </div>
  );
}
