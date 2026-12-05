# 29. The build receipt is at the foot of every page, and our code draws its QR code

Status: proposed with the pull request that adds it. Its number is 29 because records 20 to 28 are in pull requests 37, 40, 42, 43, 44, 45, 47, 48, and 49.

Note, 5 December 2026: the page's weight and the Cloudflare location are on the label now. The site's one script fills them in. The inspection stamp is still not built. [Record 37](0037-the-sites-one-script-fills-in-two-fields-of-the-build-receipt.md) has it.

## Context

The brief asks for a build receipt in the footer of every page. Every page has to show the commit it was built from and the build time. The design plan draws the receipt as a small shipping label with a QR code, and says every barcode on the site must scan.

Until now only the home page showed the build's facts, in the strip at the bottom of its label.

Record 10 said a second kind of barcode would need its own encoder or a package, and the same kind of test as the first.

## Decision

- Every page ends with the build receipt. It is a label with the origin, the ship date, the CI run when there is one, a QR code, and the tracking number: the commit as a barcode, as its short ID, and whole.
- Next to the label are a few words on what it is, the words on review from the top of `CLAUDE.md`, and links to the site's pages and my two profiles.
- The short version takes the receipt as one line, because that page has to stay one screen. The page behind the link preview picture has none. On paper there is none, so the resume prints as the resume.
- The home page keeps the strip in its label. Its old footer, which held only the repo's address, gives way to the receipt.
- The QR code holds the whole address of the verify page.
- Our own code draws the QR code, as it draws the barcode. It knows the small part of the standard this site needs: text as bytes, the error correction level named M, and the three smallest sizes. That holds 42 characters. No package ships to the browser. The picture is one SVG path in the page.
- Each module is 3 whole pixels, with 4 blank modules on every side inside the picture, and the picture is never scaled.
- The tests don't trust the encoder to check itself. A real reader, `zxing-wasm`, has to read back a text of every length from 1 to 42, and it has to need none of the code's error correction to do so. A real writer from the same package, asked for the same code, has to draw the very same modules.
- Browser tests take a picture of the page and scan the QR code and the barcode at several screen setups.

## What follows

- A visitor on any page can see which commit they are looking at, and open the verify page from a phone.
- An address longer than 42 characters stops the build. The verify page's address is 34.
- The other writer may pick a different mask than ours for the same text. The standard's rule on what looks like a corner square can be read in more than one way, and any of the eight masks gives a good code. So the test holds that the other writer's code is ours with one of the eight masks, for every length.
- The plan's label has three more fields: the page's weight, the Cloudflare location, and the inspection stamp. They are filled in by the page itself, so they need a script, and they are not built yet.

## What it can't do

- A program scanned the codes, from pictures of the page. No phone's camera has scanned them from a real screen yet. That is a check for a person.
- The label does not say "No cookies" yet. That line comes with the privacy note, when a test holds it.
- The mask rule is the last thing a reader cares about. The encoder's choice is its own reading of the standard.
