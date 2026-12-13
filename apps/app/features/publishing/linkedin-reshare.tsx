import {
  linkedInContentIssue,
  linkedInPostUrl,
  linkedInPostUrn,
} from "@delulu/core/publishing/linkedin";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useId } from "react";

export function LinkedInSource({ urn }: { urn: string }) {
  const issue = linkedInContentIssue({ reshareOf: urn });
  if (issue) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {issue.message}
      </p>
    );
  }
  return (
    <a
      className="flex min-h-11 items-center text-sm underline [overflow-wrap:anywhere]"
      href={linkedInPostUrl(urn)}
      rel="noopener noreferrer"
      target="_blank"
    >
      Original LinkedIn post · {urn}
    </a>
  );
}

const feedLink =
  /^https:\/\/www\.linkedin\.com\/feed\/update\/([^/?#]+)\/?(?:[?#].*)?$/;
function sourceId(value: string) {
  const candidate = value.trim();
  const match = feedLink.exec(candidate);
  return match?.[1] && linkedInPostUrn.test(match[1]) ? match[1] : candidate;
}

export function LinkedInReshareEditor({
  urn,
  onChange,
}: {
  urn?: string;
  onChange: (value: string | undefined) => void;
}) {
  const id = useId();
  if (urn === undefined) {
    return (
      <Button
        className="max-sm:min-h-11"
        onClick={() => onChange("")}
        type="button"
        variant="outline"
      >
        Reshare a post
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Original LinkedIn post URN</Label>
      <Input
        aria-describedby={id + "-hint"}
        aria-invalid={!linkedInPostUrn.test(urn)}
        id={id}
        onChange={(event) => onChange(sourceId(event.target.value))}
        placeholder="urn:li:share:6957408550713184256"
        value={urn}
      />
      <p className="text-muted-foreground text-sm" id={id + "-hint"}>
        Paste a share or ugcPost URN or its LinkedIn feed link. Your post text
        appears above the original.
      </p>
      <LinkedInSource urn={urn} />
      <Button
        className="max-sm:min-h-11"
        onClick={() => onChange(undefined)}
        type="button"
        variant="outline"
      >
        Remove reshare
      </Button>
    </div>
  );
}
