import {
  Affiliate,
  Analytics,
  ApiKey,
  Calendar,
  CreditCard,
  Draft,
  Home,
  Network,
  Robot,
} from "@delulu/design-system/icons";

export const navigationItems = [
  {
    title: "Dashboard",
    url: "/",
    icon: Home,
    dataTour: undefined, // Stats will be marked separately
  },
  {
    title: "Posts",
    url: "/posts",
    icon: Draft,
    dataTour: "posts-nav",
  },
  {
    title: "Calendar",
    url: "/calendar",
    icon: Calendar,
    dataTour: "calendar-nav",
  },
  {
    title: "Articles",
    url: "/articles",
    icon: Draft,
    dataTour: undefined,
  },
  {
    title: "Channel messages",
    url: "/channel-messages",
    icon: Draft,
    dataTour: undefined,
    flag: "channelMessages" as const,
  },
  {
    title: "Connected Accounts",
    url: "/socials",
    icon: Network,
    dataTour: "accounts-nav",
  },
  {
    title: "Analytics",
    url: "/analytics",
    icon: Analytics,
    dataTour: "analytics-nav",
    flag: "analytics" as const,
  },
  {
    title: "Advertising",
    url: "/advertising",
    icon: Analytics,
    dataTour: undefined,
  },
  {
    title: "DM Automations",
    url: "/automations",
    icon: Robot,
    dataTour: "automations-nav",
  },
  {
    title: "API Keys",
    url: "/api-keys",
    icon: ApiKey,
    dataTour: undefined,
  },
  {
    title: "Billing",
    url: "/billing",
    icon: CreditCard,
    dataTour: undefined,
  },
  {
    title: "Agency",
    url: "/agency",
    icon: Network,
    dataTour: undefined,
  },
  {
    title: "Refer & Earn",
    url: "/affiliates",
    icon: Affiliate,
    dataTour: undefined,
    flag: "affiliates" as const,
  },
];
