import {
  type LinkCard,
  linkCardIssue,
} from "@delulu/core/publishing/link-card";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useId } from "react";

type Platform = "Bluesky" | "LinkedIn";
export function LinkCardPreview({
  card,
  platform,
}: {
  card: LinkCard;
  platform: Platform;
}) {
  const issue = linkCardIssue(card, platform);
  if (issue) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {issue}
      </p>
    );
  }
  return (
    <div className="rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{card.title}</p>
      {card.description && <p>{card.description}</p>}
      <a
        className="flex min-h-11 items-center underline"
        href={card.uri}
        rel="noopener noreferrer"
        target="_blank"
      >
        {card.uri}
      </a>
    </div>
  );
}

export function LinkCardEditor({
  card,
  platform,
  setCard,
}: {
  card?: LinkCard;
  platform: Platform;
  setCard: (value?: LinkCard) => void;
}) {
  const id = useId();
  return card ? (
    <fieldset className="space-y-3">
      <legend className="font-medium text-sm">
        {platform === "LinkedIn"
          ? "LinkedIn article card"
          : "Link card for the first post"}
      </legend>
      {(
        [
          ["uri", "Card URL"],
          ["title", "Card title"],
          ["description", "Card description (optional)"],
        ] as const
      ).map(([key, label]) => (
        <div className="space-y-2" key={key}>
          <Label htmlFor={id + key}>{label}</Label>
          <Input
            id={id + key}
            onChange={(event) =>
              setCard({ ...card, [key]: event.currentTarget.value })
            }
            type={key === "uri" ? "url" : "text"}
            value={card[key] ?? ""}
          />
        </div>
      ))}
      {platform === "LinkedIn" && (
        <p className="text-muted-foreground text-sm">
          Attach one image to the post to use it as the article thumbnail. Its
          alt text describes the thumbnail.
        </p>
      )}
      <LinkCardPreview card={card} platform={platform} />
      <Button
        className="min-h-11"
        onClick={() => setCard()}
        type="button"
        variant="outline"
      >
        Remove link card
      </Button>
    </fieldset>
  ) : (
    <Button
      className="min-h-11"
      onClick={() => setCard({ uri: "", title: "" })}
      type="button"
      variant="outline"
    >
      Add link card
    </Button>
  );
}
