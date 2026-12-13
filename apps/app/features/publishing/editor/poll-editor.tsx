"use client";

import {
  type LinkedInPoll,
  linkedInPollDurations,
  linkedInPollIssue,
  linkedInPollLabels,
  linkedInPollLimits,
} from "@delulu/core/publishing/linkedin";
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

interface PollProps<T> {
  poll?: T;
  onChange: (poll: T | undefined) => void;
}
export function PollEditor(
  props:
    | ({ platform: "X" } & PollProps<TwitterPoll>)
    | ({ platform: "LinkedIn" } & PollProps<LinkedInPoll>)
) {
  const linkedIn = props.platform === "LinkedIn";
  const limits = linkedIn ? linkedInPollLimits : xPollLimits;
  const { poll } = props;
  const [question, setQuestion] = useState("");
  const [duration, setDuration] =
    useState<LinkedInPoll["duration"]>("SEVEN_DAYS");
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<readonly string[]>([]);
  const [minutes, setMinutes] = useState("");
  const id = useId();
  const next = {
    options: choices.map((choice) => choice.trim()),
    durationMinutes: Number(minutes),
  };
  const linkedInPoll = {
    question: question.trim(),
    options: next.options,
    duration,
  };
  const issue = linkedIn
    ? linkedInPollIssue(linkedInPoll)
    : twitterPollIssue({ poll: next }, false);
  const save = (remove = false) => {
    if (linkedIn) {
      props.onChange(remove ? undefined : linkedInPoll);
    } else {
      props.onChange(remove ? undefined : next);
    }
    setOpen(false);
  };
  return (
    <Dialog
      onOpenChange={(value) => {
        if (value) {
          setChoices(poll?.options ?? ["", ""]);
          if (linkedIn) {
            setQuestion(props.poll?.question ?? "");
            setDuration(props.poll?.duration ?? "SEVEN_DAYS");
          } else {
            setMinutes(String(props.poll?.durationMinutes ?? 1440));
          }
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
          <DialogTitle>{props.platform} poll</DialogTitle>
          <DialogDescription>
            {linkedIn
              ? "The author or Page admins can see each vote. Do not ask about politics, health or other sensitive information."
              : "Use the first post as your question. Each choice can have up to 25 characters."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!issue) {
              save();
            }
          }}
        >
          {linkedIn && (
            <div className="space-y-2">
              <Label htmlFor={id + "-question"}>Poll question</Label>
              <Input
                id={id + "-question"}
                onChange={(event) => setQuestion(event.target.value)}
                required
                value={question}
              />
            </div>
          )}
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
                    {count}/{limits.maxLength}
                  </span>
                </div>
                <Input
                  aria-describedby={fieldId + "-count"}
                  aria-invalid={count > limits.maxLength}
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
            {choices.length < limits.maxChoices && (
              <Button
                className="max-sm:min-h-11"
                onClick={() => setChoices([...choices, ""])}
                type="button"
                variant="outline"
              >
                Add choice
              </Button>
            )}
            {choices.length > limits.minChoices && (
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
          {linkedIn ? (
            <div className="space-y-2">
              <Label htmlFor={id + "-days"}>Poll duration</Label>
              <select
                className="min-h-11 w-full rounded-md border bg-background px-3 text-sm"
                id={id + "-days"}
                onChange={(event) => {
                  const value = linkedInPollDurations.find(
                    (item) => item === event.target.value
                  );
                  if (value) {
                    setDuration(value);
                  }
                }}
                value={duration}
              >
                {linkedInPollDurations.map((value) => (
                  <option key={value} value={value}>
                    {linkedInPollLabels[value]}
                  </option>
                ))}
              </select>
              {issue && (
                <output className="text-muted-foreground text-sm">
                  {issue}
                </output>
              )}
            </div>
          ) : (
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
          )}
          <DialogFooter>
            {poll && (
              <Button
                className="max-sm:min-h-11"
                onClick={() => save(true)}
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
