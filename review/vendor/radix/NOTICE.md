# Radix

`sparkjsdev-radix-0.0.2-ee98236.tgz` is a build of Radix (https://github.com/sparkjsdev/radix) at its release tag `v0.0.2` (commit ee98236), packed with `npm pack`.
Radix is MIT licensed, copyright its authors. The package's own `LICENSE` and `THIRD_PARTY_NOTICES.txt` are inside the archive.

It is kept here so that every project installs the exact build the engine was checked with.
Before building a newer version, compare the phone projection in `core/src/phone.ts` with Radix's built-in `ewa` projection, as `CONTRIBUTING.md` ("Updating Radix") describes. Build that version, run `npm pack`, and include its short commit hash in the archive name. Update the archive, notice, `file:` dependency and lockfile together in both adapters and the review window.
