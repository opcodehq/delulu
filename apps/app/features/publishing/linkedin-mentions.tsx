import {
  type LinkedInMention,
  linkedInMentionIssue,
} from "@delulu/core/publishing/linkedin";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useId, useState } from "react";
import { useStore } from "./store";

export function LinkedInMentions({
  text,
  mentions,
  onChange,
}: {
  text: string;
  mentions: readonly LinkedInMention[];
  onChange?: (mentions?: readonly LinkedInMention[]) => void;
}) {
  return (
    <ul className="space-y-2 text-sm [overflow-wrap:anywhere]">
      {mentions.map((item) => (
        <li className="rounded-md border p-2" key={item.start}>
          <p className="font-medium">Mention · {item.name}</p>
          <p>{item.urn}</p>
          {text.slice(item.start, item.start + item.name.length) ===
            item.name && (
            <p className="whitespace-pre-wrap text-muted-foreground">
              {item.start > 20 ? "…" : ""}
              {text.slice(Math.max(0, item.start - 20), item.start)}
              <mark>{item.name}</mark>
              {text.slice(
                item.start + item.name.length,
                item.start + item.name.length + 20
              )}
              {text.length > item.start + item.name.length + 20 ? "…" : ""}
            </p>
          )}
          {onChange && (
            <Button
              aria-label={"Remove mention " + item.name + " at " + item.start}
              className="max-sm:min-h-11"
              onClick={() =>
                onChange(
                  mentions.length === 1
                    ? undefined
                    : mentions.filter((current) => current !== item)
                )
              }
              type="button"
              variant="ghost"
            >
              Remove
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function positions(text: string, name: string) {
  const offsets: number[] = [];
  if (name) {
    for (
      let start = text.indexOf(name);
      start >= 0;
      start = text.indexOf(name, start + 1)
    ) {
      offsets.push(start);
    }
  }
  return offsets;
}

export function LinkedInMentionEditor({
  providerId,
  mentions = [],
  onChange,
}: {
  providerId: string;
  mentions?: readonly LinkedInMention[];
  onChange: (mentions?: readonly LinkedInMention[]) => void;
}) {
  const id = useId();
  const text = useStore(
    (state) =>
      (state.post.alternativeContent.find(
        (item) => item.socialProvider.socialId === providerId
      )?.content ?? state.post.content)[0]?.text ?? ""
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [urn, setUrn] = useState("");
  const [chosen, setChosen] = useState<number>();
  const offsets = positions(text, name);
  const start = offsets.length === 1 ? offsets[0] : chosen;
  const next = [...mentions, { name, urn, start: start ?? -1 }].sort(
    (a, b) => a.start - b.start
  );
  const issue = linkedInMentionIssue(
    mentions.length ? mentions : undefined,
    text
  );
  const error =
    issue ??
    (offsets.length
      ? start === undefined
        ? "Select which occurrence to mention."
        : linkedInMentionIssue(next, text)
      : "Enter the exact name from this caption.");
  const close = () => {
    setOpen(false);
    setName("");
    setChosen(undefined);
    setUrn("");
  };
  return (
    <div className="space-y-3">
      {mentions.length > 0 && (
        <LinkedInMentions mentions={mentions} onChange={onChange} text={text} />
      )}
      {issue && (
        <p className="text-destructive text-sm" role="alert">
          {issue}
        </p>
      )}
      {open ? (
        <fieldset className="min-w-0 space-y-3">
          <legend className="font-medium text-sm">
            Mention a LinkedIn member or Page
          </legend>
          <p className="whitespace-pre-wrap rounded-md border p-2 text-sm [overflow-wrap:anywhere]">
            {text || "Write a caption before adding a mention."}
          </p>
          <Label htmlFor={id}>Name in caption</Label>
          <Input
            id={id}
            onChange={(event) => {
              setName(event.target.value);
              setChosen(undefined);
            }}
            value={name}
          />
          {offsets.length > 1 && (
            <>
              <Label htmlFor={id + "-which"}>Name occurrence</Label>
              <select
                className="min-h-11 w-full rounded-md border bg-background px-3 text-sm"
                id={id + "-which"}
                onChange={(event) => setChosen(Number(event.target.value))}
                value={chosen ?? ""}
              >
                <option disabled value="">
                  Choose a match
                </option>
                {offsets.map((offset, index) => (
                  <option key={offset} value={offset}>
                    {index + 1} ·{" "}
                    {text.slice(
                      Math.max(offset - 12, 0),
                      offset + name.length + 12
                    )}
                  </option>
                ))}
              </select>
            </>
          )}
          <Label htmlFor={id + "-urn"}>Member or Page URN</Label>
          <Input
            id={id + "-urn"}
            onChange={(event) => setUrn(event.target.value.trim())}
            placeholder="urn:li:organization:123"
            value={urn}
          />
          <p className="text-muted-foreground text-sm">
            Use the full Page name or a member’s first or last name. Match
            LinkedIn’s spelling and capitalization.
          </p>
          {error && !issue && (
            <output className="text-muted-foreground text-sm">{error}</output>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              className="max-sm:min-h-11"
              disabled={Boolean(error)}
              onClick={() => {
                onChange(next);
                close();
              }}
              type="button"
            >
              Save mention
            </Button>
            <Button
              className="max-sm:min-h-11"
              onClick={close}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          className="max-sm:min-h-11"
          disabled={Boolean(issue)}
          onClick={() => setOpen(true)}
          type="button"
          variant="outline"
        >
          Add mention
        </Button>
      )}
    </div>
  );
}
