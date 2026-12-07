import { cn } from "@/lib/utils";

/** A person's photo as a circle, or their initials when there isn't one.
 * `url` is a signed link (lib/profile-photos.ts). */
export function PersonAvatar({
  url,
  initials,
  size = 40,
  className,
}: {
  url: string | null | undefined;
  initials: string;
  size?: number;
  className?: string;
}) {
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) };
  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link, already sized on upload
      <img src={url} alt="" style={style} className={cn("shrink-0 rounded-full border object-cover", className)} />
    );
  }
  return (
    <span
      aria-hidden
      style={style}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full border bg-muted font-medium text-muted-foreground",
        className,
      )}
    >
      {initials}
    </span>
  );
}
