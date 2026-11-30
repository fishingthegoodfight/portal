/**
 * The embed code for the public events list (app/embed/events), for pasting
 * into a WordPress "Custom HTML" block. The iframe holds the list; the
 * script resizes it to fit, from the height the list reports
 * (components/embed-height-reporter.tsx). Without the script it still
 * works, at the iframe's starting height with a scrollbar.
 */
export function eventsEmbedUrl(siteUrl: string, opts: { chapter?: string | null; filters?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (opts.chapter) params.set("chapter", opts.chapter);
  if (opts.filters === false) params.set("filters", "off");
  const query = params.toString();
  return `${siteUrl}/embed/events${query ? `?${query}` : ""}`;
}

export function eventsEmbedCode(siteUrl: string, embedUrl: string): string {
  const origin = new URL(siteUrl).origin;
  return `<iframe src="${embedUrl}" data-ftgf-events title="Upcoming Fishing the Good Fight events" loading="lazy" style="width:100%;height:900px;border:0;display:block;"></iframe>
<script>
(function () {
  if (window.__ftgfEventsEmbed) return;
  window.__ftgfEventsEmbed = true;
  window.addEventListener("message", function (e) {
    if (e.origin !== "${origin}" || !e.data || e.data.type !== "ftgf-events-height") return;
    var frames = document.querySelectorAll("iframe[data-ftgf-events]");
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === e.source) frames[i].style.height = e.data.height + "px";
    }
  });
})();
</script>`;
}
