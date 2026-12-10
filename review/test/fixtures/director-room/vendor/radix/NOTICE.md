# Radix

`sparkjsdev-radix-0.0.1-f8a3c62.tgz` is a build of Radix (https://github.com/sparkjsdev/radix) at commit f8a3c62, packed with `npm pack`.
Radix is MIT licensed, copyright its authors. The package's own `LICENSE` and `THIRD_PARTY_NOTICES.txt` are inside the archive.

It is kept here because Radix has no tagged releases yet and the copy on npm is older than this commit.
Before building a newer commit, check that `SplatRenderer.encodeLinear` still controls sRGB blending into a half-float target. If the field changes, the phone renderer stops with `Radix splat output color uniform changed`. Build that commit, run `npm pack`, and include its short hash in the archive name. Update the archive, notice, `file:` dependency and lockfile together in both adapters and the review window.
