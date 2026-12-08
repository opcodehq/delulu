"use client";

import { Logo } from "@delulu/design-system/components/logo";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@delulu/design-system/components/ui/avatar";
import { useTheme } from "next-themes";
import { useBrand } from "@/shell/providers/brand";

function BrandImage({
  url,
  name,
}: {
  readonly url: string;
  readonly name: string;
}) {
  return (
    <Avatar className="rounded-md">
      <AvatarImage
        alt=""
        className="object-contain"
        referrerPolicy="no-referrer"
        src={url}
      />
      <AvatarFallback className="rounded-md bg-primary font-semibold text-primary-foreground">
        {name.slice(0, 1)}
      </AvatarFallback>
    </Avatar>
  );
}

export function BrandIdentity({
  collapsed = false,
}: {
  readonly collapsed?: boolean;
}) {
  const brand = useBrand();
  const { resolvedTheme } = useTheme();
  if (!brand) {
    return <Logo showText={!collapsed} />;
  }
  const image =
    resolvedTheme === "dark"
      ? (brand.darkLogoUrl ?? brand.logoUrl)
      : brand.logoUrl;
  return (
    <span
      aria-label={brand.displayName}
      className="flex min-w-0 items-center gap-2"
      role="img"
    >
      {image ? (
        <BrandImage
          key={`${brand.id}:${image}`}
          name={brand.displayName}
          url={image}
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary font-semibold text-primary-foreground"
        >
          {brand.displayName.slice(0, 1)}
        </span>
      )}
      {!collapsed && (
        <span className="break-words font-medium text-base leading-tight">
          {brand.displayName}
        </span>
      )}
    </span>
  );
}

export function BrandLinks() {
  const brand = useBrand();
  if (!brand) {
    return null;
  }
  return (
    <nav
      aria-label="Brand information"
      className="flex flex-wrap gap-x-4 text-muted-foreground text-sm"
    >
      {[
        ["Support", brand.supportUrl],
        ["Privacy", brand.privacyUrl],
        ["Terms", brand.termsUrl],
      ].map(([label, href]) =>
        href ? (
          <a
            className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
            href={href}
            key={label}
            rel="noreferrer"
            target="_blank"
          >
            {label}
          </a>
        ) : null
      )}
    </nav>
  );
}
