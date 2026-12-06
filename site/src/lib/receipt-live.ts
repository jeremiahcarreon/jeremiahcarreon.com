// The two fields of the build receipt that a browser measures.
//
// They can't be in the HTML, because they are not known when the site is
// built: how much the browser downloaded for the page, and which
// Cloudflare location answered. The script in Receipt.astro reads both
// in the browser and fills them in. These are its rules, kept apart so
// they can be tested with no browser.
//
// A value that can't be measured gives no answer, and its field stays
// off the label.

/** What the browser recorded for one file of a page. */
export interface Measured {
  transferSize?: unknown;
}

/**
 * The bytes the browser downloaded for a page: the sum of what each of
 * its files took to transfer. A file the browser took from its own cache
 * took nothing, or only the few bytes it took to ask whether the file
 * had changed. With nothing transferred, or a size that is not a size,
 * the weight is not known.
 */
export function weightOf(files: readonly Measured[]): number | undefined {
  let total = 0;
  for (const { transferSize } of files) {
    // The first check is for the type checker. The second already refuses
    // anything that is not a whole number.
    if (
      typeof transferSize !== "number" ||
      !Number.isInteger(transferSize) ||
      transferSize < 0
    ) {
      return undefined;
    }
    total += transferSize;
  }
  return total > 0 ? total : undefined;
}

/** A weight in the words the receipt shows, to one place after the point. */
export function showWeight(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  // Rounded to the nearest hundred bytes, which is one tenth of a KB.
  const tenths = Math.round(bytes / 100);
  if (tenths < 10_000) return `${(tenths / 10).toFixed(1)} KB`;
  return `${(Math.round(bytes / 100_000) / 10).toFixed(1)} MB`;
}

/**
 * The location code in Cloudflare's cf-ray header. Cloudflare ends that
 * header with the airport code of the data center that answered, as in
 * 8f1c2d3e4f5a6b7c-LAX. Anything in another shape gives no answer.
 */
export function routingOf(
  header: string | null | undefined,
): string | undefined {
  if (typeof header !== "string") return undefined;
  return /^[0-9a-f]+-([A-Z]{3})$/.exec(header)?.[1];
}

/** Where a page is: the two parts of its address that the script uses. */
export interface Place {
  origin: string;
  pathname: string;
}

/**
 * The one address the script asks for: the page's own, with nothing
 * after the path. This site's address is written out in front. A path
 * that starts with two slashes, read as an address of its own, names
 * another host. With the site's address in front it can't. A path that
 * does not start with a slash is no page's, and gives no address.
 */
export function ownAddress(place: Place): string | undefined {
  if (!place.pathname.startsWith("/")) return undefined;
  return `${place.origin}${place.pathname}`;
}
