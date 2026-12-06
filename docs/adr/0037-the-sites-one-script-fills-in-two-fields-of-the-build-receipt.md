# 37. The site's one script fills in two fields of the build receipt

Status: proposed with the pull request that adds it. Its number is 37 because records 30, 31, and 34 are in pull requests 52, 53, and 57.

## Context

The brief gives the build receipt a weight and a routing code. The weight is what the browser downloaded for the page. The routing code is the Cloudflare location that answered. Neither is known when the site is built, so the page has to find them in the browser. Record 29 left both out until the site had a script.

Until now the site had no script, and its policy allowed none. Record 11 said the first script would have to change the policy. Record 35 said the privacy note's sentence on scripts would change with it.

## Decision

- One small script, on every page that ends with the receipt's label. It is the site's only script.
- The weight is the sum of the transfer sizes the browser recorded for the page and its files. A file the browser kept from an earlier page counts as nothing, or as the few bytes it took to ask whether the file had changed.
- For the routing, the script asks this site once for the page's own headers, and reads the three letters at the end of `cf-ray`. A page can't read the headers it came with.
- The weight is taken first, so the script's own request is not part of it.
- The script asks for the page's path alone, with this site's address written out in front. Nothing that came after the path in the page's address is sent again. And a page address that starts with two slashes can't send the request to another host. The test server, which is Cloudflare's own runtime, sends such an address on to one with a single slash, and the policy would refuse the request. The script leans on neither.
- A value that can't be measured has no field. With JavaScript off neither field shows. That is the first principle in the design plan.
- The two fields are on the receipt at the foot of the page, in one row. They are not in the strip of the home page's label, though the plan draws them there too. A cell that appears after the page has drawn would push the others aside on the first screen.
- The script is a file of its own, never written into a page. The build is set to keep it that way, however small the script is. The policy in the site's headers now lets scripts and requests come from this site, and from nowhere else. Nothing inline is allowed, as before.
- The rules for both values are in a file with no browser in it, with unit tests. The script only reads and shows.
- The print step does not fetch scripts. What goes on paper and into the link preview picture is the page as it is built.
- The privacy note changes with it: "Its pages run one small script, from this site." Its tests hold that it is one file, that it asks for one thing, and that nothing is sent along or kept.

## What follows

- The short version and the page behind the link preview picture have no label, so they have no script.
- Each page's test that held "no JavaScript" now holds "one script, the receipt's".
- A second script, or a request to anywhere else, fails the privacy note's tests.
- The script counts toward the home page's two budgets. The budget test also sees the script's one request, as an answer with nothing in it.
- Records 11, 29, 33, and 35 each get a note that points here.

## What it can't do

- The routing can't show on the machine that builds the site, because only Cloudflare sends the header. The tests add the header to the answer on its way to the page. The first look at the live site shows the real thing.
- The weight is this page view's. The second page of a visit shows far less than the first, because the browser kept the fonts and the styles.
- With JavaScript off, a visitor does not see the two fields.
- The inspection stamp is not part of this. It needs a results file from the deploy.
