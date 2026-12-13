"use client";

import {
  type TwitterPoll,
  twitterPollIssue,
  xPollLimits,
} from "@delulu/core/publishing/twitter";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@delulu/design-system/components/ui/dialog";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useId, useState } from "react";

export function TwitterPollEditor({
  poll,
  onChange,
}: {
  poll?: TwitterPoll;
  onChange: (poll: TwitterPoll | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<readonly string[]>([]);
  const [minutes, setMinutes] = useState("");
  const id = useId();
  const next = {
    options: choices.map((choice) => choice.trim()),
    durationMinutes: Number(minutes),
  };
  const issue = twitterPollIssue({ poll: next }, false);
  const save = (value?: TwitterPoll) => {
    onChange(value);
    setOpen(false);
  };
  return (
    <Dialog
      onOpenChange={(value) => {
        if (value) {
          setChoices(poll?.options ?? ["", ""]);
          setMinutes(String(poll?.durationMinutes ?? 1440));
        }
        setOpen(value);
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button className="max-sm:min-h-11" type="button" variant="outline">
          {poll ? `Edit poll (${poll.options.length})` : "Add poll"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>X poll</DialogTitle>
          <DialogDescription>
            Use the first post as your question. Each choice can have up to 25
            characters.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!issue) {
              save(next);
            }
          }}
        >
          {choices.map((choice, index) => {
            const fieldId = `${id}-choice-${index}`;
            const count = [...choice.trim()].length;
            return (
              <div className="space-y-2" key={fieldId}>
                <div className="flex justify-between gap-2">
                  <Label htmlFor={fieldId}>Choice {index + 1}</Label>
                  <span
                    className="text-muted-foreground text-sm"
                    id={fieldId + "-count"}
                  >
                    {count}/{xPollLimits.maxLength}
                  </span>
                </div>
                <Input
                  aria-describedby={fieldId + "-count"}
                  aria-invalid={count > xPollLimits.maxLength}
                  id={fieldId}
                  onChange={(event) =>
                    setChoices(
                      choices.map((current, i) =>
                        i === index ? event.target.value : current
                      )
                    )
                  }
                  required
                  value={choice}
                />
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            {choices.length < xPollLimits.maxChoices && (
              <Button
                className="max-sm:min-h-11"
                onClick={() => setChoices([...choices, ""])}
                type="button"
                variant="outline"
              >
                Add choice
              </Button>
            )}
            {choices.length > xPollLimits.minChoices && (
              <Button
                className="max-sm:min-h-11"
                onClick={() => setChoices(choices.slice(0, -1))}
                type="button"
                variant="ghost"
              >
                Remove last choice
              </Button>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={id + "-minutes"}>Duration in minutes</Label>
            <Input
              id={id + "-minutes"}
              max={xPollLimits.maxMinutes}
              min={xPollLimits.minMinutes}
              onChange={(event) => setMinutes(event.target.value)}
              required
              step={1}
              type="number"
              value={minutes}
            />
            <p className="text-muted-foreground text-sm">
              Choose 5 minutes to 7 days (10,080 minutes).
            </p>
          </div>
          <DialogFooter>
            {poll && (
              <Button
                className="max-sm:min-h-11"
                onClick={() => save()}
                type="button"
                variant="ghost"
              >
                Remove poll
              </Button>
            )}
            <Button
              className="max-sm:min-h-11"
              onClick={() => setOpen(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              className="max-sm:min-h-11"
              disabled={Boolean(issue)}
              type="submit"
            >
              Save poll
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
