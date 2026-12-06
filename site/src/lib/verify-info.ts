// The six checks on the verify page: what each proves, what it doesn't,
// the command a visitor runs, and what that command prints when the check
// holds.
//
// A command is printed only when this build has something of that kind to
// check. A copy of the site that was not built from a merge on the main
// line has no package and no pull request, so four checks have no command
// there, and each says why.
//
// Every value that goes into a command is checked first. A value that
// could change what the command does stops the build.
//
// How a command is written:
//
// - It is plain sh, so it can be pasted into sh, bash, or zsh. It sets no
//   name that one of those keeps for itself. In zsh, "path" is the list
//   of folders that programs are found in.
// - Its steps are joined with "&&" where a later step needs an earlier
//   one, so it stops at the first step that fails.
// - It never follows a redirect on this site, and it never takes a
//   failed download for an empty file.
// - No line is longer than 94 characters. That is what fits the page's
//   column on a desktop, so a command there never scrolls sideways.

import { createHash } from "node:crypto";

export interface VerifyInput {
  /** Where the site is served, such as https://jeremiahcarreon.com. */
  site: string;
  /** The address of this site's repo on GitHub. */
  repo: string;
  /** The agent's account on GitHub. */
  agent: string;
  /** The commit the site was built from. */
  commit: string;
  /**
   * Set when the built commit is the merge of a pull request from the
   * agent's account, and the built files hold nothing but that commit.
   * `head` is the pull request's last commit, the merge's second parent.
   */
  merge: { number: number; head: string } | undefined;
  /** The owner's public signing key: one line, as in data/signing-key.pub. */
  signingKey: string;
  /** What the signed statement was signed for. */
  purpose: string;
  /** The text of the site's _headers file. */
  headersFile: string;
}

export type CheckId =
  "source" | "build" | "live-files" | "identity" | "review" | "headers";

export interface Check {
  id: CheckId;
  title: string;
  /** What the check proves. */
  proves: string;
  /** What it doesn't. */
  doesNot: string;
  /** The command, exactly as a visitor runs it. */
  command: string | undefined;
  /** The lines the command prints when the check holds, in order. */
  expect: string[];
  /** Why this build has no command for the check. */
  missing: string | undefined;
}

export interface KeyFacts {
  /** The kind of key, as ssh-keygen names it, such as ED25519. */
  kind: string;
  /** The key's SHA-256 fingerprint, as ssh-keygen prints it. */
  fingerprint: string;
}

// The name ssh-keygen prints for each type of key.
const KINDS = new Map([
  ["ssh-ed25519", "ED25519"],
  ["ssh-rsa", "RSA"],
  ["ecdsa-sha2-nistp256", "ECDSA"],
  ["ecdsa-sha2-nistp384", "ECDSA"],
  ["ecdsa-sha2-nistp521", "ECDSA"],
  ["sk-ssh-ed25519@openssh.com", "ED25519-SK"],
  ["sk-ecdsa-sha2-nistp256@openssh.com", "ECDSA-SK"],
]);

/**
 * The kind and the fingerprint of one public key line. The contents of a
 * key start with the key's own type, so a line where the two disagree is
 * not a key.
 */
export function keyFacts(publicKey: string): KeyFacts {
  const refuse = new Error("That is not one public key.");
  const lines = publicKey.split("\n").filter((line) => line.trim() !== "");
  if (lines.length !== 1) throw refuse;
  const [type, encoded = ""] = lines[0].trim().split(/\s+/);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw refuse;
  const contents = Buffer.from(encoded, "base64");
  if (contents.length < 4) throw refuse;
  const length = contents.readUInt32BE(0);
  if (contents.subarray(4, 4 + length).toString("latin1") !== type) {
    throw refuse;
  }
  const kind = KINDS.get(type);
  if (kind === undefined) {
    throw new Error(`The page has no name for a key of the type ${type}.`);
  }
  const hash = createHash("sha256").update(contents).digest("base64");
  return { kind, fingerprint: `SHA256:${hash.replace(/=+$/, "")}` };
}

/** The headers the _headers file sets for every path, in the file's order. */
export function headersIn(headersFile: string): [string, string][] {
  const badLine = new Error(
    "A line in the headers file is not a name, a colon, and a value.",
  );
  const headers: [string, string][] = [];
  let inBlock = false;
  for (const line of headersFile.split("\n")) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    // A line that starts at the edge names the paths its block is for.
    if (!/^\s/.test(line)) {
      if (text !== "/*") {
        throw new Error(
          `The headers file has a block for ${text}. The page can only speak for headers that every path gets.`,
        );
      }
      inBlock = true;
      continue;
    }
    const found = /^([^\s:]+):\s*(\S.*)$/.exec(text);
    if (found === null || !inBlock) throw badLine;
    const [, name, value] = found;
    const first = headers.find(
      ([seen]) => seen.toLowerCase() === name.toLowerCase(),
    );
    if (first !== undefined) {
      throw new Error(`The headers file sets ${first[0]} twice.`);
    }
    headers.push([name, value]);
  }
  if (headers.length === 0) {
    throw new Error("The headers file sets no header for every path.");
  }
  return headers;
}

export interface BuiltFrom {
  /** The commit the site was built from. */
  commit: string;
  /** True when the built files hold changes that are not in that commit. */
  dirty: boolean;
  /** The newest commit on the main line, with its parents. */
  newest: { id: string; parents: string[] };
  /** The newest merged pull request from the agent, if the history is known. */
  lastMerged: { number: number; commit: string } | undefined;
}

/**
 * The pull request a build is the merge of, with that pull request's
 * last commit. Undefined unless the built commit is that merge, it is the
 * newest commit on the main line, and the files hold nothing else. A
 * build with changes that are not in the commit is not a build of it.
 */
export function mergeOf(
  built: BuiltFrom,
): { number: number; head: string } | undefined {
  const { commit, dirty, newest, lastMerged } = built;
  if (dirty || lastMerged === undefined) return undefined;
  if (lastMerged.commit !== commit || newest.id !== commit) return undefined;
  // A merge has two parents. The second is what was merged in.
  if (newest.parents.length !== 2) return undefined;
  return { number: lastMerged.number, head: newest.parents[1] };
}

/** The tools a visitor needs to run every command. */
export const TOOLS: readonly string[] = [
  "curl",
  "jq",
  "tar",
  "ssh-keygen",
  "gh",
];

const HEX40 = /^[0-9a-f]{40}$/;
const SITE =
  /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/;
const REPO =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const PURPOSE = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const HEADER_NAME = /^[A-Za-z0-9-]+$/;

const OFF_MAIN =
  "This copy of the site was not built from a merge on the main line, so it has nothing of this kind to check. The live site is built from the main line.";

// The words at the top of CLAUDE.md. A test holds this against the file.
const HOW_I_REVIEW =
  "I set the direction and approve every change. I review the tests in detail, because they define what correct means. For the rest, a second AI session reads each diff and gives me a summary before I approve.";

/** The six checks, in the page's order. */
export function describeChecks(input: VerifyInput): Check[] {
  const { site, repo, agent, commit, merge, purpose } = input;
  if (!HEX40.test(commit)) {
    throw new Error("The commit is not 40 hex characters.");
  }
  const siteParts = SITE.exec(site);
  if (siteParts === null) {
    throw new Error("The site is not a plain https address.");
  }
  const repoParts = REPO.exec(repo);
  if (repoParts === null) {
    throw new Error("The repo is not a plain GitHub address.");
  }
  if (!ACCOUNT.test(agent)) {
    throw new Error("The agent's account is not a plain name.");
  }
  if (!PURPOSE.test(purpose)) {
    throw new Error("The signature's purpose is not a plain name.");
  }
  if (merge !== undefined) {
    if (!Number.isInteger(merge.number) || merge.number <= 0) {
      throw new Error(
        "The pull request's number is not a whole number above zero.",
      );
    }
    if (!HEX40.test(merge.head)) {
      throw new Error(
        "The pull request's last commit is not 40 hex characters.",
      );
    }
  }
  const headers = headersIn(input.headersFile);
  for (const [name] of headers) {
    if (!HEADER_NAME.test(name)) {
      throw new Error(
        `The header name ${name} is more than letters, digits, and dashes.`,
      );
    }
  }
  const key = keyFacts(input.signingKey);

  const host = siteParts[1];
  const owner = repoParts[1];
  const slug = `${owner}/${repoParts[2]}`;
  const api = `https://api.github.com/repos/${slug}`;
  const workflow = `${slug}/.github/workflows/deploy.yml`;

  /** A check that needs a build from the main line. */
  const onMain = (
    make: (merged: { number: number; head: string }) => {
      command: string;
      expect: string[];
    },
  ) =>
    merge === undefined
      ? { command: undefined, expect: [], missing: OFF_MAIN }
      : { ...make(merge), missing: undefined };

  return [
    {
      id: "source",
      title: "Source",
      proves:
        "This site names the commit it was built from, and that commit is on the main line of the public repo.",
      doesNot: "That the code is good.",
      ...onMain(() => ({
        command: [
          `commit=${commit}`,
          `api=${api}`,
          `curl -fsS ${site}/verify | grep -o -m 1 "commit/$commit" &&`,
          `  curl -fsS "$api/compare/main...$commit" |`,
          `  jq -r 'if .ahead_by == 0 then "on main" else "NOT on main" end'`,
        ].join("\n"),
        expect: [`commit/${commit}`, "on main"],
      })),
    },
    {
      id: "build",
      title: "Build",
      proves:
        "The package for that commit was built by this repo's own workflow, on the main branch, at that commit, on a machine that GitHub runs. The check uses the attestation file published next to the package, so it needs no GitHub login.",
      doesNot: "That someone else can rebuild it bit for bit.",
      ...onMain(() => ({
        command: [
          `commit=${commit}`,
          `package=${host}-$commit.tar.gz`,
          `release=${repo}/releases/download/site-$commit`,
          `curl -fsSL -O "$release/$package" -O "$release/$package.sigstore.json" &&`,
          `  gh attestation verify "$package" --repo ${slug} \\`,
          `    --bundle "$package.sigstore.json" \\`,
          `    --signer-workflow ${workflow} \\`,
          `    --source-ref refs/heads/main --source-digest "$commit" \\`,
          `    --deny-self-hosted-runners --format json |`,
          `  jq -r '.[].verificationResult.signature.certificate |`,
          `    "Built by \\(.buildSignerURI) from commit \\(.sourceRepositoryDigest)" +`,
          `    " on a \\(.runnerEnvironment) runner."'`,
        ].join("\n"),
        expect: [
          `Built by https://github.com/${workflow}@refs/heads/main from commit ${commit} on a github-hosted runner.`,
        ],
      })),
    },
    {
      id: "live-files",
      title: "Live files",
      proves:
        "Every file in the package is what the live site serves, byte for byte.",
      doesNot:
        "That the site serves nothing more. The check asks only for the files the package holds.",
      ...onMain(() => ({
        command: [
          `commit=${commit}`,
          `site=${site}`,
          `mkdir -p package && tar -xzf "${host}-$commit.tar.gz" -C package &&`,
          `  find package -type f ! -name SHA256SUMS | sort | {`,
          `    different=0`,
          `    while read -r file; do`,
          `      name=\${file#package/}`,
          `      case $name in`,
          `        _headers | _redirects | 404.html) continue ;;`,
          `        index.html) address=/ ;;`,
          `        */index.html) address=/\${name%/index.html} ;;`,
          `        *.html) address=/\${name%.html} ;;`,
          `        *) address=/$name ;;`,
          `      esac`,
          // A plain curl at the site's front door gets the text card. So
          // each request asks for HTML, and gets the page there.
          `      if ! curl -fsS -H 'Accept: text/html' -o live "$site$address" ||`,
          `         ! cmp -s live "$file"; then`,
          `        echo "DIFFERENT: $address"`,
          `        different=1`,
          `      fi`,
          `    done`,
          `    [ "$different" -eq 0 ] && echo "Every file in the package is what the site serves."`,
          `  }`,
        ].join("\n"),
        expect: ["Every file in the package is what the site serves."],
      })),
    },
    {
      id: "identity",
      title: "Identity",
      proves:
        "The statement at /proof.txt is signed by a key that GitHub lists as a signing key on my account. The statement ties together this site, my GitHub account, and my signing key.",
      doesNot: "That the key holder is me in person.",
      command: [
        `site=${site}`,
        `curl -fsS -O "$site/proof.txt" -O "$site/proof.txt.sig" &&`,
        `  curl -fsS https://api.github.com/users/${owner}/ssh_signing_keys |`,
        `  jq -r '.[] | "${owner} \\(.key)"' > allowed_signers &&`,
        `  ssh-keygen -Y verify -f allowed_signers -I ${owner} -n ${purpose} \\`,
        `    -s proof.txt.sig < proof.txt`,
      ].join("\n"),
      expect: [
        `Good "${purpose}" signature for ${owner} with ${key.kind} key ${key.fingerprint}`,
      ],
      missing: undefined,
    },
    {
      id: "review",
      title: "Review",
      proves:
        "The commit this site was built from is the merge of a pull request from the agent's account, and my account approved the exact commit that merged. CI asks the same of every merge before it deploys, and those runs are public.",
      doesNot: `What I read. ${HOW_I_REVIEW} Who pressed approve. Also, GitHub shows the rules on the main branch to everyone but hides the list of who may bypass them. The record for each change is the proof, not the rules.`,
      ...onMain((merged) => ({
        command: [
          `api=${api}`,
          `curl -fsS -o pull.json "$api/pulls/${String(merged.number)}" &&`,
          `  curl -fsS -o reviews.json "$api/pulls/${String(merged.number)}/reviews" &&`,
          `  jq -r 'if .merged then`,
          `    "\\(.user.login) opened it. Its last commit is \\(.head.sha). " +`,
          `    "It merged as \\(.merge_commit_sha)." else "It has not merged." end' pull.json &&`,
          `  jq -r '.[] | select(.state == "APPROVED") | "\\(.user.login) approved \\(.commit_id)."' \\`,
          `    reviews.json`,
        ].join("\n"),
        expect: [
          `${agent} opened it. Its last commit is ${merged.head}. It merged as ${commit}.`,
          `${owner} approved ${merged.head}.`,
        ],
      })),
    },
    {
      id: "headers",
      title: "Headers",
      proves: "Which security headers this site sends with a page.",
      doesNot: "That the site has no bugs.",
      command: [
        `curl -fsS -o /dev/null -D - ${site}/verify | tr -d '\\r' |`,
        `  grep -i \\`,
        ...headers.map(
          ([name], at) =>
            `    -e '^${name.toLowerCase()}:' ${at === headers.length - 1 ? "|" : "\\"}`,
        ),
        `  sort`,
      ].join("\n"),
      expect: headers
        .map(([name, value]) => `${name.toLowerCase()}: ${value}`)
        .sort(),
      missing: undefined,
    },
  ];
}
