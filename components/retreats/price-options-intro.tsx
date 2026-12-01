/** Why there are several prices, and how to choose: above the price options
 * on the public page and the registration form. Written for the default
 * seven options (lib/retreat-builder.ts DEFAULT_PRICE_OPTIONS). */
export function PriceOptionsIntro() {
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      <p>
        We offer several registration price options because we believe cost shouldn&apos;t be a barrier to improving your
        mental health.
      </p>
      <p>Each option represents a different level of contribution:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          <span className="font-medium text-foreground">Options 1-4</span> are partially subsidized to make the retreat
          more accessible. Please choose these if it helps you attend. It doesn&apos;t matter who you are or what your
          background is. These options are for anyone and everyone.
        </li>
        <li>
          <span className="font-medium text-foreground">Option 5</span> is the closest to the true cost and covers the
          actual expenses of hosting your retreat (lodging, food, guides, gear, and facilitation).
        </li>
        <li>
          <span className="font-medium text-foreground">Options 6-7</span> include a built-in donation that helps keep
          retreats affordable for others.
        </li>
      </ul>
      <p>
        There&apos;s no right or wrong choice: every participant contributes meaningfully by showing up fully. We trust you
        to select the option that fits your circumstances, and we&apos;re grateful you&apos;re joining us on the water.
      </p>
      <p>
        If none of these options work for you, please email Tom Cramer at{" "}
        <a href="mailto:tcramer@fishingthegoodfight.org" className="underline underline-offset-4">
          tcramer@fishingthegoodfight.org
        </a>{" "}
        and we&apos;ll make a plan together.
      </p>
    </div>
  );
}
