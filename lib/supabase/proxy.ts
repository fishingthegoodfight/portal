import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "../safe-next";
import { resolvePublicEventRoute } from "../public-event-route";

/** Carries the refreshed session cookies over onto a response other than
 * supabaseResponse — see the IMPORTANT note at the end of updateSession. */
function withSessionCookies(response: NextResponse, supabaseResponse: NextResponse) {
  supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
  return response;
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  // With Fluid compute, don't put this client in a global environment
  // variable. Always create a new one on each request.
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not run code between createServerClient and
  // supabase.auth.getClaims(). A simple mistake could make it very hard to debug
  // issues with users being randomly logged out.

  // IMPORTANT: If you remove getClaims() and you use server-side rendering
  // with the Supabase client, your users may be randomly logged out.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims;

  // A signed-in visitor hitting the marketing landing page belongs on the
  // events list instead — redirect here (before any rendering) rather than
  // in the page itself, so there's no logged-in flash of the hero.
  if (user && request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/protected/events";
    return NextResponse.redirect(url);
  }

  // Public event pages: settle "is there such an event" here, before the
  // page streams — the only way to answer with a real 404, or a real 308
  // for an old numeric-id URL / retired slug (see lib/public-event-route.ts).
  // Only the page itself (/events/<x>), not its preview-image routes.
  const publicEvent = request.nextUrl.pathname.match(/^\/events\/([^/]+)\/?$/);
  if (publicEvent) {
    const route = await resolvePublicEventRoute(publicEvent[1]);
    if (route.kind !== "current") {
      const url = request.nextUrl.clone();
      if (route.kind === "redirect") {
        url.pathname = `/events/${route.slug}`;
        return withSessionCookies(NextResponse.redirect(url, 308), supabaseResponse);
      }
      // No route matches this path, so Next renders the not-found page with
      // a 404 status.
      url.pathname = "/events/not-found/404";
      return withSessionCookies(NextResponse.rewrite(url, { status: 404 }), supabaseResponse);
    }
  }

  if (
    request.nextUrl.pathname !== "/" &&
    !user &&
    !request.nextUrl.pathname.startsWith("/login") &&
    !request.nextUrl.pathname.startsWith("/auth") &&
    // Public, shareable event pages (and their preview images) — what they
    // can read is limited by the database, not this check (see
    // lib/public-events.ts).
    !request.nextUrl.pathname.startsWith("/events/") &&
    // …and the public list of upcoming ones (app/events/page.tsx).
    request.nextUrl.pathname !== "/events" &&
    // …and its embeddable copy for the WordPress site (app/embed/events).
    request.nextUrl.pathname !== "/embed/events" &&
    // …and the retreats one (app/embed/retreats), same anon reads as /retreats.
    request.nextUrl.pathname !== "/embed/retreats" &&
    // …and the public list of retreats (app/retreats/page.tsx), same anon
    // reads.
    request.nextUrl.pathname !== "/retreats" &&
    // The printable weekly bulletin and the public volunteer page its QR
    // code opens: published events and open volunteer roles only (see
    // lib/bulletin.ts).
    request.nextUrl.pathname !== "/bulletin" &&
    request.nextUrl.pathname !== "/volunteer" &&
    // The SMS program's public opt-in page (app/sms): static, no data.
    request.nextUrl.pathname !== "/sms" &&
    // A therapist's invite landing page (app/therapists/join): static
    // wording and sign-up / sign-in links. The invite itself is read only
    // once they're signed in.
    request.nextUrl.pathname !== "/therapists/join" &&
    // Calendar feeds (app/calendar/[feed]): published events only, read
    // as anon, the same as the public pages.
    !request.nextUrl.pathname.startsWith("/calendar/") &&
    // Reference forms: the link's one-use token is the only key, checked
    // server-side with the service role (lib/reference-form.ts).
    !request.nextUrl.pathname.startsWith("/reference/") &&
    // Walk-up self check-in from the roster's QR code: the token is the
    // key, checked with the service role along with the event's check-in
    // window (lib/self-checkin.ts).
    !request.nextUrl.pathname.startsWith("/check-in/") &&
    // A plus-one's waiver link (no account): the token is the only key,
    // checked with the service role (lib/event-guests-server.ts), and all
    // it can do is sign that guest's waiver for that event.
    !request.nextUrl.pathname.startsWith("/guest-waiver/") &&
    // Unsubscribe links (the page, and mail clients' one-click POST): the
    // token is the only key, checked with the service role
    // (lib/email-preferences.ts), and all it can do is turn an email off
    // or back on.
    !request.nextUrl.pathname.startsWith("/unsubscribe/") &&
    !request.nextUrl.pathname.startsWith("/api/unsubscribe/") &&
    // Machine-called endpoints authenticate themselves (CRON_SECRET).
    !request.nextUrl.pathname.startsWith("/api/cron") &&
    // Twilio's webhooks: every request must carry Twilio's signature
    // (lib/twilio.ts readTwilioWebhook).
    !request.nextUrl.pathname.startsWith("/api/twilio/") &&
    // Stripe's webhook: every request must carry Stripe's signature
    // (app/api/stripe/webhook/route.ts).
    !request.nextUrl.pathname.startsWith("/api/stripe/")
  ) {
    // no user, potentially respond by redirecting the user to the login page
    // — remembering where they were headed, so signing in (or up) brings
    // them back (see lib/safe-next.ts).
    const url = request.nextUrl.clone();
    url.pathname = "/auth/login";
    url.search = "";
    const destination = safeNext(`${request.nextUrl.pathname}${request.nextUrl.search}`);
    if (destination) url.searchParams.set("next", destination);
    return NextResponse.redirect(url);
  }

  // IMPORTANT: You *must* return the supabaseResponse object as it is.
  // If you're creating a new response object with NextResponse.next() make sure to:
  // 1. Pass the request in it, like so:
  //    const myNewResponse = NextResponse.next({ request })
  // 2. Copy over the cookies, like so:
  //    myNewResponse.cookies.setAll(supabaseResponse.cookies.getAll())
  // 3. Change the myNewResponse object to fit your needs, but avoid changing
  //    the cookies!
  // 4. Finally:
  //    return myNewResponse
  // If this is not done, you may be causing the browser and server to go out
  // of sync and terminate the user's session prematurely!

  return supabaseResponse;
}
