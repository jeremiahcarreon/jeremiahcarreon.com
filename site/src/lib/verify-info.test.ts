import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { FORBIDDEN, PRESSES, REVIEW } from "../../tests/truth-rules";
import {
  describeChecks,
  headersIn,
  keyFacts,
  mergeOf,
  TOOLS,
  type Check,
  type VerifyInput,
} from "./verify-info";

const top = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(top, path), "utf8");

const site = "https://jeremiahcarreon.com";
const repo = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";
const commit = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const head = "88b8161b4f3abfcf40487807c2a582694fdc1190";

// The real key and the real headers file. Both are public.
const signingKey = read("data/signing-key.pub");
const headersFile = read("site/public/_headers");

const onMain: VerifyInput = {
  site,
  repo,
  agent: "agent-jeremiah",
  commit,
  merge: { number: 34, head },
  signingKey,
  purpose: "jeremiahcarreon.com",
  headersFile,
};
const offMain: VerifyInput = { ...onMain, merge: undefined };

/** One check by its name. The test fails if there is none. */
function checkOf(input: VerifyInput, id: string): Check {
  const found = describeChecks(input).find((check) => check.id === id);
  if (found === undefined) throw new Error(`There is no check named ${id}.`);
  return found;
}

/** A check's command. The test fails if the check has none. */
function commandOf(input: VerifyInput, id: string): string {
  const { command } = checkOf(input, id);
  if (command === undefined) throw new Error(`${id} has no command.`);
  return command;
}

const scratch = mkdtempSync(join(tmpdir(), "verify-info-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A new key of the given type, as its public line and what ssh-keygen says of it. */
function newKey(type: string, name: string) {
  const file = join(scratch, name);
  execFileSync("ssh-keygen", [
    "-q",
    "-t",
    type,
    "-N",
    "",
    "-C",
    "",
    "-f",
    file,
  ]);
  const listed = execFileSync("ssh-keygen", ["-l", "-f", `${file}.pub`], {
    encoding: "utf8",
  }).trim();
  // ssh-keygen prints: bits, fingerprint, a comment, and the kind in brackets.
  const found = /^\d+ (SHA256:\S+) .*\((\w+)\)$/.exec(listed);
  if (found === null) throw new Error("ssh-keygen printed something else.");
  return {
    line: readFileSync(`${file}.pub`, "utf8"),
    fingerprint: found[1],
    kind: found[2],
  };
}

describe("the facts of a public key", () => {
  test("for my signing key, the fingerprint is the one the signed statement names", () => {
    const named = /SHA256:[A-Za-z0-9+/]{43}/.exec(
      read("site/public/proof.txt"),
    );
    expect(named).not.toBeNull();
    expect(keyFacts(signingKey)).toEqual({
      kind: "ED25519",
      fingerprint: named?.[0],
    });
  });

  for (const type of ["ed25519", "rsa", "ecdsa"]) {
    test(`are what ssh-keygen prints for a new ${type} key`, () => {
      const key = newKey(type, `key-${type}`);
      expect(keyFacts(key.line)).toEqual({
        kind: key.kind,
        fingerprint: key.fingerprint,
      });
    });
  }

  test("do not change with the comment at the end of the line", () => {
    const [type, contents] = signingKey.trim().split(" ");
    expect(keyFacts(`${type} ${contents} some words here\n`)).toEqual(
      keyFacts(signingKey),
    );
    expect(keyFacts(`${type} ${contents}`)).toEqual(keyFacts(signingKey));
  });

  test("are refused for anything that is not one public key", () => {
    const [type, contents] = signingKey.trim().split(" ");
    for (const text of [
      "",
      "\n",
      "not a key",
      type,
      `${type} not-base64!`,
      // A type that is not the one the contents name.
      `ssh-rsa ${contents}`,
      // Two keys.
      `${signingKey}${signingKey}`,
    ]) {
      expect(() => keyFacts(text), JSON.stringify(text)).toThrow(
        "That is not one public key.",
      );
    }
  });

  test("are refused for a kind of key the page has no name for", () => {
    // The contents name their own type, so this is a well-formed line of
    // a made-up kind.
    const type = "ssh-madeup";
    const length = Buffer.alloc(4);
    length.writeUInt32BE(type.length);
    const contents = Buffer.concat([
      length,
      Buffer.from(type, "latin1"),
      Buffer.from("some bytes"),
    ]).toString("base64");
    expect(() => keyFacts(`${type} ${contents}`)).toThrow(
      "The page has no name for a key of the type ssh-madeup.",
    );
  });
});

describe("the headers every path gets", () => {
  test("are the seven in the real file, in its order, with their whole values", () => {
    expect(headersIn(headersFile)).toEqual([
      [
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ],
      ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
      ["X-Content-Type-Options", "nosniff"],
      ["X-Frame-Options", "DENY"],
      ["Referrer-Policy", "strict-origin-when-cross-origin"],
      ["Cross-Origin-Opener-Policy", "same-origin"],
      [
        "Permissions-Policy",
        "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
      ],
    ]);
  });

  test("leave out comments and blank lines, and keep a value's own colons", () => {
    expect(
      headersIn(
        "# A note.\n\n/*\n  # Another note.\n  One: a: b; c\n\n  Two:   spaced out   \n",
      ),
    ).toEqual([
      ["One", "a: b; c"],
      ["Two", "spaced out"],
    ]);
  });

  test("are refused when the file has a block for some other path", () => {
    expect(() => headersIn("/*\n  One: 1\n/resume\n  Two: 2\n")).toThrow(
      "The headers file has a block for /resume. The page can only speak for headers that every path gets.",
    );
  });

  test("are refused when there is no block for every path, or it is empty", () => {
    for (const text of ["", "# Only a note.\n", "/*\n", "/*\n  # A note.\n"]) {
      expect(() => headersIn(text), JSON.stringify(text)).toThrow(
        "The headers file sets no header for every path.",
      );
    }
  });

  test("are refused when a line is not a name, a colon, and a value", () => {
    for (const line of [
      "  No colon here",
      "  : no name",
      "  Name:",
      "  Na me: 1",
    ]) {
      expect(() => headersIn(`/*\n${line}\n`), line).toThrow(
        "A line in the headers file is not a name, a colon, and a value.",
      );
    }
  });

  test("are refused when one header is set twice, whatever its letter case", () => {
    expect(() => headersIn("/*\n  One: 1\n  one: 2\n")).toThrow(
      "The headers file sets One twice.",
    );
  });

  test("are refused when a header stands before any path", () => {
    expect(() => headersIn("  One: 1\n/*\n  Two: 2\n")).toThrow(
      "A line in the headers file is not a name, a colon, and a value.",
    );
  });
});

describe("whether a build is the merge of a pull request", () => {
  const first = "a".repeat(40);
  const built = {
    commit,
    dirty: false,
    newest: { id: commit, parents: [first, head] },
    lastMerged: { number: 34, commit },
  };

  test("it is when the built commit is the newest on the main line, and the newest merged pull request", () => {
    expect(mergeOf(built)).toEqual({ number: 34, head });
  });

  test("the pull request's last commit is the merge's second parent, not its first", () => {
    const swapped = {
      ...built,
      newest: { id: commit, parents: [head, first] },
    };
    expect(mergeOf(swapped)).toEqual({ number: 34, head: first });
  });

  test("it is not when the built files hold changes that are not in the commit", () => {
    expect(mergeOf({ ...built, dirty: true })).toBeUndefined();
  });

  test("it is not when the history is not known, as in a shallow clone", () => {
    expect(mergeOf({ ...built, lastMerged: undefined })).toBeUndefined();
  });

  test("it is not when the newest merged pull request is some other commit", () => {
    expect(
      mergeOf({ ...built, lastMerged: { number: 33, commit: "b".repeat(40) } }),
    ).toBeUndefined();
  });

  test("it is not when the newest commit on the main line is not the built one", () => {
    // A merge like any other, so only its ID can be the reason.
    const newer = { id: "c".repeat(40), parents: [first, head] };
    expect(mergeOf({ ...built, newest: newer })).toBeUndefined();
  });

  test("it is not when the built commit has no parent, one, or three", () => {
    for (const parents of [[], [head], [first, head, "b".repeat(40)]]) {
      expect(
        mergeOf({ ...built, newest: { id: commit, parents } }),
      ).toBeUndefined();
    }
  });
});

describe("the six checks", () => {
  test("come in the page's order, each with its name", () => {
    for (const input of [onMain, offMain]) {
      expect(
        describeChecks(input).map((check) => [check.id, check.title]),
      ).toEqual([
        ["source", "Source"],
        ["build", "Build"],
        ["live-files", "Live files"],
        ["identity", "Identity"],
        ["review", "Review"],
        ["headers", "Headers"],
      ]);
    }
  });

  test("each say what they prove and what they don't, in whole sentences", () => {
    for (const check of describeChecks(onMain)) {
      for (const words of [check.proves, check.doesNot]) {
        expect(words.length, check.id).toBeGreaterThan(20);
        expect(words, check.id).toMatch(/^[A-Z`].*\.$/s);
      }
    }
  });

  test("say the same of each check whether or not this build has a command for it", () => {
    const words = (input: VerifyInput) =>
      describeChecks(input).map((check) => [check.proves, check.doesNot]);
    expect(words(offMain)).toEqual(words(onMain));
  });
});

describe("what the checks say about review", () => {
  test("the rules file still opens with the words on review", () => {
    expect(read("CLAUDE.md").replace(/\s+/g, " ").split(" ## ")[0]).toContain(
      REVIEW,
    );
  });

  test("the review check uses those words, word for word, for what it can't show", () => {
    expect(checkOf(onMain, "review").doesNot).toContain(REVIEW);
  });

  test("the review check says it can't show who pressed approve, and names nobody", () => {
    const doesNot = checkOf(onMain, "review").doesNot;
    expect(doesNot).toContain("Who pressed approve. Also, GitHub shows");
    expect(doesNot).not.toMatch(PRESSES);
  });

  test("no check claims that I review every change, read every line, or wrote the site by hand", () => {
    for (const input of [onMain, offMain]) {
      expect(describeChecks(input)).toHaveLength(6);
      for (const check of describeChecks(input)) {
        const words = [check.proves, check.doesNot, check.missing ?? ""].join(
          " ",
        );
        expect(words.length, check.id).toBeGreaterThan(40);
        expect(
          FORBIDDEN.filter((pattern) => pattern.test(words)).map(String),
          check.id,
        ).toEqual([]);
      }
    }
  });
});

describe("a build from a merge on the main line", () => {
  test("has a command for every check, and lines to expect from each", () => {
    for (const check of describeChecks(onMain)) {
      expect(check.command, check.id).toBeTypeOf("string");
      expect(check.expect.length, check.id).toBeGreaterThan(0);
      expect(check.missing, check.id).toBeUndefined();
    }
  });

  test("source: asks the live site which commit it names, and GitHub whether that commit is on main", () => {
    const command = commandOf(onMain, "source");
    expect(command).toContain(`commit=${commit}\n`);
    expect(command).toContain(
      "api=https://api.github.com/repos/jeremiahcarreon/jeremiahcarreon.com\n",
    );
    expect(command).toContain(
      `curl -fsS ${site}/verify | grep -o -m 1 "commit/$commit"`,
    );
    expect(command).toContain('curl -fsS "$api/compare/main...$commit"');
    expect(checkOf(onMain, "source").expect).toEqual([
      `commit/${commit}`,
      "on main",
    ]);
  });

  test("build: fetches the package and its attestation from the release named for the commit", () => {
    const command = commandOf(onMain, "build");
    expect(command).toContain(`commit=${commit}\n`);
    expect(command).toContain("package=jeremiahcarreon.com-$commit.tar.gz\n");
    expect(command).toContain(
      `release=${repo}/releases/download/site-$commit\n`,
    );
    expect(command).toContain(
      'curl -fsSL -O "$release/$package" -O "$release/$package.sigstore.json"',
    );
  });

  test("build: the release's names are the ones the deploy workflow publishes", () => {
    const workflow = read(".github/workflows/deploy.yml");
    expect(workflow).toContain(
      'package="jeremiahcarreon.com-$GITHUB_SHA.tar.gz"',
    );
    expect(workflow).toContain('gh release create "site-$GITHUB_SHA"');
    expect(workflow).toContain('"package/$package.sigstore.json"');
  });

  test("build: checks the attestation with the same limits the deploy job itself uses", () => {
    // The deploy job's own check, from the workflow, with its values
    // written out for this commit.
    const workflow = read(".github/workflows/deploy.yml");
    const step = /gh attestation verify "\$package" \\\n((?: +--.*\n)+)/.exec(
      workflow,
    );
    expect(step).not.toBeNull();
    const theirs = (step?.[1] ?? "")
      .split("\n")
      .map((line) => line.trim().replace(/ \\$/, ""))
      .filter((line) => line !== "")
      .map((line) =>
        line
          .replaceAll(
            "$GITHUB_REPOSITORY",
            "jeremiahcarreon/jeremiahcarreon.com",
          )
          .replaceAll("$GITHUB_SHA", "$commit")
          .replaceAll('"', ""),
      );
    expect(theirs).toEqual([
      "--repo jeremiahcarreon/jeremiahcarreon.com",
      "--bundle $package.sigstore.json",
      "--signer-workflow jeremiahcarreon/jeremiahcarreon.com/.github/workflows/deploy.yml",
      "--source-ref refs/heads/main",
      "--source-digest $commit",
      "--deny-self-hosted-runners",
    ]);
    // The page's command carries each of them, and asks for the answer
    // as data so it can print one line.
    const command = commandOf(onMain, "build").replaceAll('"', "");
    expect(command).toContain("gh attestation verify $package ");
    for (const limit of theirs) expect(command).toContain(limit);
    expect(command).toContain("--format json");
  });

  test("build: the line it prints is read from the signed certificate, and no part of it is written in", () => {
    const command = commandOf(onMain, "build");
    for (const read of [
      "\\(.buildSignerURI)",
      "\\(.sourceRepositoryDigest)",
      "\\(.runnerEnvironment)",
    ]) {
      expect(command).toContain(read);
    }
    // The commit is written once, where its name is set. The workflow's
    // name is written once, in the limit that gh is handed.
    expect(command.split(commit)).toHaveLength(2);
    expect(command.split("deploy.yml")).toHaveLength(2);
    expect(command).not.toContain("github-hosted");
  });

  test("build: prints who built the package, from which commit, on what kind of machine", () => {
    expect(checkOf(onMain, "build").expect).toEqual([
      `Built by ${repo}/.github/workflows/deploy.yml@refs/heads/main from commit ${commit} on a github-hosted runner.`,
    ]);
  });

  test("live files: unpacks the package the build check fetched, and asks the site for each file, as HTML", () => {
    const command = commandOf(onMain, "live-files");
    expect(command).toContain(`commit=${commit}\n`);
    expect(command).toContain(
      'tar -xzf "jeremiahcarreon.com-$commit.tar.gz" -C package',
    );
    expect(command).toContain(`site=${site}\n`);
    // A plain curl at the front door would get the text card.
    expect(command).toContain(
      `curl -fsS -H 'Accept: text/html' -o live "$site$address"`,
    );
    expect(command).toContain('cmp -s live "$file"');
    expect(checkOf(onMain, "live-files").expect).toEqual([
      "Every file in the package is what the site serves.",
    ]);
  });

  test("identity: fetches the statement and its signature, and my signing keys from GitHub", () => {
    const command = commandOf(onMain, "identity");
    expect(command).toContain(`site=${site}\n`);
    expect(command).toContain(
      'curl -fsS -O "$site/proof.txt" -O "$site/proof.txt.sig"',
    );
    expect(command).toContain(
      "https://api.github.com/users/jeremiahcarreon/ssh_signing_keys",
    );
    expect(command).toContain(
      `jq -r '.[] | "jeremiahcarreon \\(.key)"' > allowed_signers`,
    );
    // The check names me as the signer and the site as the purpose.
    expect(command.replace(/ \\\n +/g, " ")).toContain(
      "ssh-keygen -Y verify -f allowed_signers -I jeremiahcarreon -n jeremiahcarreon.com -s proof.txt.sig < proof.txt",
    );
  });

  test("identity: expects a good signature by my key, named by its fingerprint", () => {
    expect(checkOf(onMain, "identity").expect).toEqual([
      `Good "jeremiahcarreon.com" signature for jeremiahcarreon with ED25519 key ${keyFacts(signingKey).fingerprint}`,
    ]);
  });

  test("review: asks GitHub about the pull request this commit merged, and who approved which commit", () => {
    const command = commandOf(onMain, "review");
    expect(command).toContain(
      "api=https://api.github.com/repos/jeremiahcarreon/jeremiahcarreon.com\n",
    );
    expect(command).toContain('curl -fsS -o pull.json "$api/pulls/34"');
    expect(command).toContain(
      'curl -fsS -o reviews.json "$api/pulls/34/reviews"',
    );
    expect(command).toContain('select(.state == "APPROVED")');
    expect(checkOf(onMain, "review").expect).toEqual([
      `agent-jeremiah opened it. Its last commit is ${head}. It merged as ${commit}.`,
      `jeremiahcarreon approved ${head}.`,
    ]);
  });

  test("headers: asks the live site, and expects the seven headers from the file, in small letters and sorted", () => {
    const command = commandOf(onMain, "headers");
    expect(command).toContain(`${site}/verify`);
    expect(command).toContain(
      `curl -fsS -o /dev/null -D - ${site}/verify | tr -d '\\r' |`,
    );
    // One pattern for each header in the file, in the file's order.
    expect(
      [...command.matchAll(/-e '\^([a-z-]+):'/g)].map((found) => found[1]),
    ).toEqual([
      "content-security-policy",
      "strict-transport-security",
      "x-content-type-options",
      "x-frame-options",
      "referrer-policy",
      "cross-origin-opener-policy",
      "permissions-policy",
    ]);
    expect(command.endsWith("sort")).toBe(true);
    expect(checkOf(onMain, "headers").expect).toEqual([
      "content-security-policy: default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "cross-origin-opener-policy: same-origin",
      "permissions-policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
      "referrer-policy: strict-origin-when-cross-origin",
      "strict-transport-security: max-age=31536000; includeSubDomains",
      "x-content-type-options: nosniff",
      "x-frame-options: DENY",
    ]);
  });
});

describe("a build that is not a merge on the main line", () => {
  test("has no command for the four checks that need a package or a pull request, and says why", () => {
    for (const id of ["source", "build", "live-files", "review"]) {
      const check = checkOf(offMain, id);
      expect(check.command, id).toBeUndefined();
      expect(check.expect, id).toEqual([]);
      expect(check.missing, id).toBe(
        "This copy of the site was not built from a merge on the main line, so it has nothing of this kind to check. The live site is built from the main line.",
      );
    }
  });

  test("still has the two checks that need neither, with the same commands", () => {
    for (const id of ["identity", "headers"]) {
      expect(checkOf(offMain, id).missing, id).toBeUndefined();
      expect(checkOf(offMain, id).command, id).toBe(commandOf(onMain, id));
      expect(checkOf(offMain, id).expect, id).toEqual(
        checkOf(onMain, id).expect,
      );
    }
  });
});

describe("a command is safe to paste", () => {
  /** All six commands. A check with no command fails the test that asks. */
  const commands = () => {
    const checks = describeChecks(onMain);
    expect(checks).toHaveLength(6);
    return checks.map((check) => ({
      id: check.id,
      command: commandOf(onMain, check.id),
    }));
  };

  test("it runs nothing that changes the machine: no sudo, no deleting, no shell fed from the network", () => {
    const UNSAFE = [
      /\bsudo\b/,
      /\brm\b/,
      /\brmdir\b/,
      /\bmv\b/,
      /\bcp\b/,
      /\bdd\b/,
      /\bchmod\b/,
      /\bchown\b/,
      /\bkill\b/,
      /\beval\b/,
      /\bexec\b/,
      /(?:^|[\s;&|(])source\s/m,
      /\bbash\b/,
      /\bzsh\b/,
      /\bsh\b/,
      /\bpython3?\b/,
      /\bnode\b/,
      /\bnpx?\b/,
      /\bdocker\b/,
      /\bwget\b/,
      /\bssh\b(?!-keygen)/,
      /\bscp\b/,
      /\bnc\b/,
      /`/,
      /\$\(/,
    ];
    for (const { id, command } of commands()) {
      expect(command.length, id).toBeGreaterThan(20);
      expect(
        UNSAFE.filter((pattern) => pattern.test(command)).map(String),
        id,
      ).toEqual([]);
    }
    // The list finds what it looks for.
    for (const planted of [
      "curl https://example.com | sh",
      "sudo make install",
      "source ./setup",
      "rm -rf package",
      "ssh host",
      "echo $(whoami)",
      "echo `whoami`",
    ]) {
      expect(
        UNSAFE.some((pattern) => pattern.test(planted)),
        planted,
      ).toBe(true);
    }
    expect(UNSAFE.some((pattern) => pattern.test("ssh-keygen -Y verify"))).toBe(
      false,
    );
  });

  test("it talks only to this site and to GitHub, and only over https", () => {
    const allowed = new Set([
      "jeremiahcarreon.com",
      "github.com",
      "api.github.com",
    ]);
    let seen = 0;
    for (const { id, command } of commands()) {
      expect(command, id).not.toMatch(/http:\/\//);
      for (const [, host] of command.matchAll(/https:\/\/([^/\s"'$]+)/g)) {
        expect(allowed.has(host), `${id}: ${host}`).toBe(true);
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThanOrEqual(6);
  });

  test("it writes only into the folder it runs in", () => {
    for (const { id, command } of commands()) {
      // No path from the top of the disk but /dev/null, no home folder,
      // and no step up out of the folder.
      expect(
        [
          ...command.matchAll(
            /(?:^|[\s"'=<>])(\/(?!dev\/null)[A-Za-z][^\s"']*)/gm,
          ),
        ].map((found) => found[1]),
        id,
      ).toEqual([]);
      expect(command, id).not.toMatch(/~|\$HOME|\.\.\//);
    }
  });

  test("it is plain text a terminal takes as it is: ASCII, no tabs, no spaces at a line's end, no line over 94 characters", () => {
    for (const { id, command } of commands()) {
      expect(command, id).toMatch(/^[\x20-\x7e\n]+$/);
      expect(command, id).not.toMatch(/ \n| $/);
      expect(command.endsWith("\n"), id).toBe(false);
      for (const line of command.split("\n")) {
        expect(line.length, `${id}: ${line}`).toBeLessThanOrEqual(94);
      }
    }
  });

  test("it sets no name that a shell keeps for itself, so it can be pasted into zsh as well", () => {
    // In zsh, "path" is the list of folders that programs are found in,
    // and "status" can't be set at all.
    const KEPT = new Set([
      "path",
      "status",
      "prompt",
      "options",
      "argv",
      "match",
      "pipestatus",
      "signals",
      "commands",
      "functions",
      "aliases",
      "history",
      "cdpath",
      "fpath",
      "manpath",
      "psvar",
      "watch",
      "module_path",
      "mailpath",
      "PATH",
      "HOME",
      "PWD",
      "IFS",
      "SECONDS",
      "RANDOM",
      "LINENO",
      "USER",
      "SHELL",
      "TERM",
      "LANG",
    ]);
    const set: string[] = [];
    for (const { command } of commands()) {
      for (const [, name] of command.matchAll(
        /(?:^|[\s;({])([A-Za-z_][A-Za-z0-9_]*)=/gm,
      )) {
        set.push(name);
      }
      for (const [, name] of command.matchAll(/\bread -r ([A-Za-z_]\w*)/g)) {
        set.push(name);
      }
    }
    expect([...new Set(set)].sort()).toEqual(
      [
        "address",
        "api",
        "commit",
        "different",
        "file",
        "name",
        "package",
        "release",
        "site",
      ].sort(),
    );
    expect(set.filter((name) => KEPT.has(name))).toEqual([]);
  });

  test("it uses the tools the page lists, and none of them goes unused", () => {
    expect([...TOOLS]).toEqual(["curl", "jq", "tar", "ssh-keygen", "gh"]);
    const all = commands()
      .map(({ command }) => command)
      .join("\n");
    for (const tool of TOOLS) {
      expect(all, tool).toMatch(new RegExp(`(^|[\\s|(])${tool} `, "m"));
    }
    // Tools the page does not list are not used.
    for (const other of [
      "git",
      "dig",
      "sha256sum",
      "shasum",
      "openssl",
      "awk",
      "sed",
      "xargs",
    ]) {
      expect(all, other).not.toMatch(new RegExp(`(^|[\\s|(])${other} `, "m"));
    }
  });
});

describe("a value that could change what a command does stops the build", () => {
  const refuses = (change: Partial<VerifyInput>, message: string) => {
    expect(() => describeChecks({ ...onMain, ...change })).toThrow(message);
  };

  test("a commit that is not 40 hex characters in small letters", () => {
    for (const bad of [
      "",
      commit.slice(1),
      `${commit}0`,
      commit.toUpperCase(),
      `${commit.slice(0, 30)}$(reboot)`,
      `${commit.slice(0, 39)} `,
      `${commit}\n`,
    ]) {
      refuses({ commit: bad }, "The commit is not 40 hex characters.");
    }
  });

  test("a pull request's last commit that is not 40 hex characters", () => {
    for (const bad of ["", "main", `${head};id`, head.slice(2)]) {
      refuses(
        { merge: { number: 34, head: bad } },
        "The pull request's last commit is not 40 hex characters.",
      );
    }
  });

  test("a pull request's number that is not a whole number above zero", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      refuses(
        { merge: { number: bad, head } },
        "The pull request's number is not a whole number above zero.",
      );
    }
  });

  test("a site that is not a plain https address with no path", () => {
    for (const bad of [
      "http://jeremiahcarreon.com",
      "https://jeremiahcarreon.com/",
      "https://jeremiahcarreon.com/x",
      "https://jeremiahcarreon.com?x=1",
      "https://user@jeremiahcarreon.com",
      'https://jeremiahcarreon.com"; id; "',
      "https://jeremiahcarreon.com:8443",
      "jeremiahcarreon.com",
      "https://JeremiahCarreon.com",
    ]) {
      refuses({ site: bad }, "The site is not a plain https address.");
    }
  });

  test("a repo that is not a GitHub address with a plain owner and a plain name", () => {
    for (const bad of [
      "https://gitlab.com/jeremiahcarreon/jeremiahcarreon.com",
      "https://github.com/jeremiahcarreon",
      "https://github.com/jeremiahcarreon/jeremiahcarreon.com/",
      "https://github.com/jeremiahcarreon/jeremiahcarreon.com/tree/main",
      "https://github.com/jeremiah carreon/site",
      "https://github.com/a/b; id",
      "https://github.com/a/$(id)",
      "http://github.com/jeremiahcarreon/jeremiahcarreon.com",
    ]) {
      refuses({ repo: bad }, "The repo is not a plain GitHub address.");
    }
  });

  test("an agent's account that is not a plain name", () => {
    for (const bad of ["", "agent jeremiah", "agent;id", "agent/x", "$agent"]) {
      refuses({ agent: bad }, "The agent's account is not a plain name.");
    }
  });

  test("a purpose that is not a plain name", () => {
    for (const bad of ["", "a b", "x;y", "-n", "a/b", '"x"']) {
      refuses({ purpose: bad }, "The signature's purpose is not a plain name.");
    }
  });

  test("a header whose name is more than letters, digits, and dashes", () => {
    for (const name of ["X.Y", "X_Y", "X(Y", "X|Y", "X$Y"]) {
      refuses(
        { headersFile: `/*\n  ${name}: 1\n` },
        `The header name ${name} is more than letters, digits, and dashes.`,
      );
    }
  });

  test("a build off the main line is held to the same rules", () => {
    expect(() => describeChecks({ ...offMain, commit: "x" })).toThrow(
      "The commit is not 40 hex characters.",
    );
    expect(() =>
      describeChecks({ ...offMain, site: "http://a.example" }),
    ).toThrow("The site is not a plain https address.");
  });
});
