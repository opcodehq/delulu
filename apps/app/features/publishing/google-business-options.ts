import type { GoogleBusinessSettings } from "@delulu/core/publishing/google-business";
export const businessTopics: {
  value: GoogleBusinessSettings["topicType"];
  label: string;
}[] = [
  { value: "STANDARD", label: "Update" },
  { value: "EVENT", label: "Event" },
  { value: "OFFER", label: "Offer" },
];

export const businessButtons: {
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
