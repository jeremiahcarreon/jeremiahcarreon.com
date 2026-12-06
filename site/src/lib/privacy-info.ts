// The check the privacy note prints for the live site.
//
// The note says no answer from this site sets a cookie, and that a page
// asks no other site for anything. The note's own tests hold that on the
// machine that builds the site. They can't see what Cloudflare adds to an
// answer on the live site, and a header is not part of any file the
// deploy compares.
//
// So the note prints one command. It asks the live site for each page
// and reads the headers of each answer. After each deploy, and every
// day, CI runs it exactly as printed, and so can anyone.
//
// The command is made here from plain values, so the tests can run it
// as printed. Every value is checked before it goes into the command.

export interface PrivacyCheck {
  /** The command, exactly as a visitor runs it. */
  command: string;
  /** The lines the command prints when the check holds, in order. */
  expect: string[];
}

/**
 * The headers of an answer that would break one of the note's sentences.
 * The first sets a cookie. The other three tell a browser where to send
 * reports, and Cloudflare's own such feature names another host.
 */
export const UNWANTED: readonly string[] = [
  "set-cookie",
  "report-to",
  "reporting-endpoints",
  "nel",
];

const FINE = "No page set a cookie, and none named a place to send reports.";

// An https address with a host and nothing after it.
const SITE =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
// A page's address on the site: small letters, digits, dashes, and single
// slashes. Nothing a shell reads as more than text.
const PAGE = /^\/([a-z0-9-]+(\/[a-z0-9-]+)*\/?)?$/;

// No line of a printed command is longer than this.
const WIDTH = 94;

/** The check for a site at this address, with these pages. */
export function describePrivacyCheck(input: {
  site: string;
  pages: readonly string[];
}): PrivacyCheck {
  const { site, pages } = input;
  if (!SITE.test(site)) {
    throw new Error("The site's address is not a plain https address.");
  }
  if (pages.length === 0) throw new Error("The check has no page to ask for.");
  for (const page of pages) {
    if (!PAGE.test(page)) {
      throw new Error(`The page ${JSON.stringify(page)} is not a plain path.`);
    }
  }
  if (new Set(pages).size !== pages.length) {
    throw new Error("The check names a page twice.");
  }

  // The list of pages, on as many lines as it needs.
  const list: string[] = [];
  let line = "for page in";
  for (const page of pages) {
    // Room for the page, and for the mark that the list goes on.
    if (`${line} ${page} \\`.length > WIDTH - 4) {
      list.push(`${line} \\`);
      line = `  ${page}`;
    } else {
      line = `${line} ${page}`;
    }
  }
  list.push(`${line}; do`);

  const command = [
    `site=${site}`,
    `bad=0`,
    ...list,
    `  if ! curl -fsS -o /dev/null -D headers -H 'Accept: text/html' "$site$page"; then`,
    `    echo "COULD NOT FETCH: $page"`,
    `    bad=1`,
    // Only the header's name is printed, never its value.
    `  elif grep -i -o -E '^(${UNWANTED.join("|")}):' headers; then`,
    `    echo "SENT BY: $page"`,
    `    bad=1`,
    `  fi`,
    `done`,
    `[ "$bad" -eq 0 ] && echo "${FINE}"`,
  ].join("\n");
  return { command, expect: [FINE] };
}
