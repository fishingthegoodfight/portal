"use client";

import { useEffect } from "react";

/** The message the embed code's script listens for (lib/events-embed.ts). */
export const EMBED_HEIGHT_MESSAGE = "ftgf-events-height";

/**
 * Inside the embedded events list: tells the host page how tall the list
 * is, every time that changes, so its iframe can fit it without a
 * scrollbar. Watches the element marked data-embed. Sends only a height.
 */
export function EmbedHeightReporter() {
  useEffect(() => {
    if (window.parent === window) return;
    const el = document.querySelector<HTMLElement>("[data-embed]");
    if (!el) return;
    let last = 0;
    const send = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      window.parent.postMessage({ type: EMBED_HEIGHT_MESSAGE, height }, "*");
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(el);
    window.addEventListener("load", send);
    return () => {
      observer.disconnect();
      window.removeEventListener("load", send);
    };
  }, []);
  return null;
}
