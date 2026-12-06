# 23. A version gets traffic only after it matches the package on the real domain

Status: proposed with the pull request that adds it. It builds on records 21 and 22.

Note, 6 December 2026: the first deploy was not made by me. I made one Cloudflare token that lasted one day, and the AI session on my workstation ran the first deploy with it, with wrangler 4.166.0, from the package CI published for `7df1fe8`, after checking that package against its published hash. It also made the deploy's token. That token is for Workers Scripts on the whole account, and not for this one Worker with the role Editor, as this record says. It gets swapped. Then the failed deploy job ran again, and all five jobs passed.

## Context

The plan was to upload a new version with no traffic, check it on the real domain, and only then send it traffic. Cloudflare's docs say a request can ask for one version by header, but only for a version that is in the deployment. A share of 0% is enough. They also say a change to a deployment takes time to reach every location, and that a location ignores the header until it has heard of the version.

The deploy job is the one job that holds a secret, and its log is public. The agent read the code of Cloudflare's tool, wrangler 4.166.0, and found three places where it prints the email address of the Cloudflare account. It prints the address tied to the token when a login is refused. It prints a table of account names, and Cloudflare names a new account after its owner's address. And its answer about the live deployment names whoever made it. It also prints the account's ID in the address of a request that failed.

## Decision

- The job takes the package from the public release, with no login. It checks it against the published hash file and the published attestation before anything else. The attestation has to say that this workflow, on `main`, at this commit, made a file with the package's hash.
- The package is unpacked into a folder that was not there before. That folder has to hold exactly the files the package lists, or nothing is uploaded.
- One tool runs the steps, and its tests run them against a stand-in for Cloudflare: ask which version is live, upload, add the new version with no traffic, compare it with the package through the version header, send it all the traffic, and compare the live site again.
- A comparison that fails is tried again, six times over two minutes, because a change takes a moment to arrive.
- A site that gives no clear answer has not matched. That is never read as a pass.
- If anything fails after the upload, the old version gets all the traffic back and the run fails. If Cloudflare does not confirm that, the run ends with a code of its own and prints the command to run by hand.
- Every change at Cloudflare goes through wrangler. Wrangler warns and asks before it uploads over settings that were changed in the dashboard, and a job can't answer. So nobody changes this Worker there.
- Only the job's last step is handed the token. The token is for this one Worker, with the role Editor. It has no rights on the zone and can't read who I am.
- Nothing wrangler prints reaches the log before email addresses, the token, and the account's ID are taken out. Its answer about the live deployment is never printed.
- An upload sends the site's files. Wrangler's setting that also sends the names and versions of the repo's packages is off.

## What follows

- A version that does not match the package never gets traffic.
- A header that Cloudflare ignores can't pass by accident. Every page names its commit and its build time, so the old version's pages differ from the new package. If nothing differs, the bytes are the same anyway.
- The first deploy is by hand, and it comes before the token. Cloudflare can't make a token for one Worker before that Worker is there.
- Until the token is in place, the job fails and says what to add. The package is still published.
- A failed deploy can be tried again by running the failed job again. It fetches the same package.

## What it can't do

- The tests can't show that Cloudflare treats the header the way its docs say. Only the first real deploy can. If it doesn't, the deploy fails before the new version gets any traffic.
- It compares files. It does not compare headers. That is another of the six checks.
- If someone stops the job part-way, nothing puts the old version back. The site stays on whichever version had the traffic.
- Two parts of the plan are not built yet: the file of check results for the inspection stamp, and the run of every printed command from a clean container.
