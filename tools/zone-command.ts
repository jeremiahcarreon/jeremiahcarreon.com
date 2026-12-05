// The zone command, as a function that is handed everything it uses. So
// the tests can run all of it against a stand-in for Cloudflare.
//
// zone.ts holds the rules. check-zone.ts runs this for real.

import { join } from "node:path";
import { cloudflareApi } from "./cloudflare-api.ts";
import { hideAddresses, hideValues } from "./hide-addresses.ts";
import { checkZone, readWanted } from "./zone.ts";

export interface CommandInput {
  /** The arguments after the command's name. */
  args: string[];
  /** The environment: the token and the zone's ID come from here. */
  env: Record<string, string | undefined>;
  /** Reads a file as text, or gives undefined. */
  readFile: (path: string) => string | undefined;
  fetchIt: typeof fetch;
  wait: (milliseconds: number) => Promise<void>;
  say: (line: string) => void;
}

const USAGE =
  "Say what to do, like: node tools/check-zone.ts report, or: node tools/check-zone.ts apply";

const NOT_SET_UP =
  "This job holds no Cloudflare token for the zone yet, so nothing was read. Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID as secrets of this job's environment, and then run it again.";

const SETTINGS = join(
  import.meta.dirname,
  "..",
  "infra",
  "zone",
  "settings.json",
);

/** Runs the command and gives its exit code. */
export async function runZoneCommand(input: CommandInput): Promise<number> {
  const { args, env } = input;
  const [mode] = args;
  if (args.length !== 1 || (mode !== "report" && mode !== "apply")) {
    input.say(USAGE);
    return 2;
  }

  // A secret that is not there reaches a job as an empty value.
  const token = env.CLOUDFLARE_API_TOKEN ?? "";
  const zoneId = env.CLOUDFLARE_ZONE_ID ?? "";
  if (token === "" || zoneId === "") {
    input.say(NOT_SET_UP);
    return 2;
  }
  if (!/^[0-9a-f]{32}$/.test(zoneId)) {
    input.say(
      "The zone ID this job was given is not in the form of one. Nothing was read or changed.",
    );
    return 2;
  }

  const read = readWanted(input.readFile(SETTINGS) ?? "");
  if (!read.ok) {
    input.say(read.why);
    input.say("Nothing was read or changed.");
    return 2;
  }

  // Where the site's mail goes. A secret that is not there reaches a job
  // as an empty value.
  const mailTo = env.MAIL_FORWARD_TO ?? "";
  // The site's one public address may be printed. It is on every page.
  const shown = read.wanted.mail?.address;
  const PLACE = "THE-SITES-PUBLIC-ADDRESS";

  return checkZone({
    wanted: read.wanted,
    mode,
    call: cloudflareApi(token, zoneId, input.fetchIt),
    wait: input.wait,
    mailTo,
    // The log is public. The token, the zone's ID, and the forwarding
    // address never reach it, even when Cloudflare's own words hold them.
    // No other email address does either, but for the site's own.
    say: (line) => {
      const hidden = hideValues(line, {
        "the Cloudflare token": token,
        "the zone ID": zoneId,
        "the forwarding address": mailTo,
      });
      const kept =
        shown === undefined ? hidden : hidden.split(shown).join(PLACE);
      const safe = hideAddresses(kept);
      input.say(shown === undefined ? safe : safe.split(PLACE).join(shown));
    },
  });
}
