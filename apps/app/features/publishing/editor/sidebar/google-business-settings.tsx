"use client";

import {
  DEFAULT_GOOGLE_BUSINESS_SETTINGS,
  GOOGLE_BUSINESS_COUPON_LIMIT,
  GOOGLE_BUSINESS_TERMS_LIMIT,
  GOOGLE_BUSINESS_TITLE_LIMIT,
  type GoogleBusinessSettings,
} from "@delulu/core/publishing/google-business";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@delulu/design-system/components/ui/select";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import type { ReactNode } from "react";
import { useStore } from "@/features/publishing/store";

const POST_TYPES: {
  value: GoogleBusinessSettings["topicType"];
  label: string;
}[] = [
  { value: "STANDARD", label: "Update" },
  { value: "EVENT", label: "Event" },
  { value: "OFFER", label: "Offer" },
];

const NO_BUTTON = "NONE";
const BUTTONS: {
  value: NonNullable<GoogleBusinessSettings["callToActionType"]>;
  label: string;
}[] = [
  { value: "LEARN_MORE", label: "Learn more" },
  { value: "BOOK", label: "Book" },
  { value: "ORDER", label: "Order online" },
  { value: "SHOP", label: "Buy" },
  { value: "SIGN_UP", label: "Sign up" },
  { value: "CALL", label: "Call now" },
];

type TextKey = Exclude<
  keyof GoogleBusinessSettings,
  "topicType" | "callToActionType"
>;

function Field({
  id,
  label,
  description,
  children,
}: {
  id: string;
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {description ? (
        <p className="text-muted-foreground text-sm" id={`${id}-description`}>
          {description}
        </p>
      ) : null}
    </div>
  );
}

/** Post type, button, event schedule and offer terms for one location. */
export function GoogleBusinessSettingsDisplay({
  providerId,
}: {
  providerId: string;
}) {
  const setProviderSettings = useStore((state) => state.setProviderSettings);
  const stored = useStore((state) => state.providerSettings[providerId]);
  const settings =
    stored?.type === "GOOGLE_BUSINESS"
      ? stored.settings
      : DEFAULT_GOOGLE_BUSINESS_SETTINGS;
  const update = (changes: Partial<GoogleBusinessSettings>) => {
    const next: Record<string, unknown> = { ...settings, ...changes };
    // Cleared inputs are unset, not empty strings, so strict validation only
    // sees values the user actually entered.
    for (const [key, value] of Object.entries(next)) {
      if (value === "" || value === undefined) {
        delete next[key];
      }
    }
    setProviderSettings(providerId, {
      socialProviderId: providerId,
      type: "GOOGLE_BUSINESS",
      settings: next as GoogleBusinessSettings,
    });
  };
  const id = (key: string) => `google-business-${key}-${providerId}`;
  const text = (
    key: TextKey,
    props: { type?: string; maxLength?: number; inputMode?: "url" } = {}
  ) => (
    <Input
      aria-describedby={`${id(key)}-description`}
      id={id(key)}
      onChange={(event) => update({ [key]: event.target.value })}
      type={props.type ?? "text"}
      value={settings[key] ?? ""}
      {...(props.maxLength ? { maxLength: props.maxLength } : {})}
      {...(props.inputMode ? { inputMode: props.inputMode } : {})}
    />
  );
  const isOffer = settings.topicType === "OFFER";
  const hasSchedule = settings.topicType !== "STANDARD";

  return (
    <div className="space-y-5">
      <Field id={id("topicType")} label="Post type">
        <Select
          onValueChange={(topicType) =>
            update({
              topicType: topicType as GoogleBusinessSettings["topicType"],
            })
          }
          value={settings.topicType}
        >
          <SelectTrigger className="w-full" id={id("topicType")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {POST_TYPES.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {hasSchedule ? (
        <>
          <Field
            description={`Required. Up to ${GOOGLE_BUSINESS_TITLE_LIMIT} characters.`}
            id={id("eventTitle")}
            label={isOffer ? "Offer title" : "Event title"}
          >
            {text("eventTitle", { maxLength: GOOGLE_BUSINESS_TITLE_LIMIT })}
          </Field>
          <Field
            description="In the location's local time."
            id={id("eventStart")}
            label="Starts"
          >
            {text("eventStart", { type: "datetime-local" })}
          </Field>
          <Field id={id("eventEnd")} label="Ends">
            {text("eventEnd", { type: "datetime-local" })}
          </Field>
        </>
      ) : null}

      {isOffer ? (
        <>
          <Field
            description="Optional code customers show or enter."
            id={id("offerCouponCode")}
            label="Coupon code"
          >
            {text("offerCouponCode", {
              maxLength: GOOGLE_BUSINESS_COUPON_LIMIT,
            })}
          </Field>
          <Field
            description="Optional page where customers redeem the offer."
            id={id("offerRedeemUrl")}
            label="Redeem link"
          >
            {text("offerRedeemUrl", { type: "url", inputMode: "url" })}
          </Field>
          <Field id={id("offerTerms")} label="Terms and conditions">
            <Textarea
              id={id("offerTerms")}
              maxLength={GOOGLE_BUSINESS_TERMS_LIMIT}
              onChange={(event) => update({ offerTerms: event.target.value })}
              value={settings.offerTerms ?? ""}
            />
          </Field>
        </>
      ) : (
        <>
          <Field id={id("callToActionType")} label="Button">
            <Select
              onValueChange={(value) =>
                update({
                  callToActionType:
                    value === NO_BUTTON
                      ? undefined
                      : (value as GoogleBusinessSettings["callToActionType"]),
                  ...(value === "CALL" ? { callToActionUrl: undefined } : {}),
                })
              }
              value={settings.callToActionType ?? NO_BUTTON}
            >
              <SelectTrigger className="w-full" id={id("callToActionType")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_BUTTON}>No button</SelectItem>
                {BUTTONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {settings.callToActionType && settings.callToActionType !== "CALL" ? (
            <Field
              description="Required. The page the button opens."
              id={id("callToActionUrl")}
              label="Button link"
            >
              {text("callToActionUrl", { type: "url", inputMode: "url" })}
            </Field>
          ) : null}
        </>
      )}

      <Field
        description="Optional language tag such as en or en-US."
        id={id("languageCode")}
        label="Language"
      >
        {text("languageCode")}
      </Field>
    </div>
  );
}
