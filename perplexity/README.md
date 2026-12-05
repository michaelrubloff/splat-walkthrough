# Gaussian splat tools for Perplexity Portable Computer

Four entries share one local MCP server. Choose the entry that matches the file you have.

| Entry | Start with | Result |
| --- | --- | --- |
| [Walk Director](entries/walk-director/README.md) | A Gaussian scan and the visitor you have in mind | A checked 1080p walkthrough and share copy |
| [Sound Stage](entries/sound-stage/README.md) | A finished master with its project | Footsteps, room tone and optional narrated, captioned mixes |
| [Place Shifter](entries/place-shifter/README.md) | A surveyed walk with a master | Effects timed to subject stops or a doorway into a second scan |
| [Splat Doctor](entries/splat-doctor/README.md) | A scan, or a watched file and timestamp | A measured diagnosis and, for confirmed floaters, a clean PLY copy |

On a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), use Python 3.12, Node 22.13+ LTS, npm and FFmpeg. From the repo root run `py -3.12 perplexity/setup.py`. It installs the tools and voice models, builds the four skill zips, prints the three Local (stdio) server fields and tests a connection.

Select PPLX 27B under Local in the app. Open the chosen entry's README for the upload, first request and expected output. The project workspace defaults to `~/splat-projects`. Each README works with your own local material while the [sample release](sample/README.md) is pending. Setup and first-time engine installation need internet access. The demo processes your files locally.
