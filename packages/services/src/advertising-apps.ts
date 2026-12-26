import { Context } from "effect";
import type { GoogleAdsApp } from "./google-ads-oauth";
import type { MetaApp } from "./meta-advertising";

/** Platform-owned ad apps offered to workspaces that have not installed their own. */
export class AdvertisingApps extends Context.Service<
  AdvertisingApps,
  { readonly meta?: MetaApp; readonly google?: GoogleAdsApp }
>()("@delulu/services/AdvertisingApps") {}
