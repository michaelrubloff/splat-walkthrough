# Gaussian splat tools for Perplexity Portable Computer

Four entries share one local MCP server. Setup includes the [sample scans and finished walk](sample/README.md), so you can start with any entry.

| Entry | Start with | Result |
| --- | --- | --- |
| [Walk Director](entries/walk-director/README.md) | A Gaussian scan and the visitor you have in mind | A checked 1080p walkthrough and share copy |
| [Sound Stage](entries/sound-stage/README.md) | A finished master with its project | Footsteps, room tone and optional narrated, captioned mixes |
| [Place Shifter](entries/place-shifter/README.md) | A surveyed walk with a master | Effects timed to subject stops or a doorway into a second scan |
| [Splat Doctor](entries/splat-doctor/README.md) | A scan, or a watched file and timestamp | A measured diagnosis and, for confirmed floaters, a clean PLY copy |

On Windows, use Python 3.12, Node 24 LTS (or 22.18+ on Node 22), npm and FFmpeg with ffprobe. From the repo root run `py -3.12 perplexity/setup.py`. Setup needs internet access and 6 GB free for the samples. It installs the tools, review window and voice models, builds four skill zips, renders a two-second clip and checks the server connection.

The samples and new walks link to matching engine versions in `~/splat-engines`. HyperFrames takes about 170 MB once per version. Projects with private packages keep them. The Python tools share decoded scans in `~/splat-cache`. Leave extra space for the tools, models, caches and renders. Setup used about 7 GB on a clean install. Allow 16 GB for setup, all four first requests and the review window, plus PPLX 27B.

Add the Local (stdio) server using the three printed fields. Fully quit Perplexity and reopen it. Follow the entry README to upload its zip, start a new **Local → PPLX 27B** task and paste its request from `perplexity\dist\first-requests.txt`. Files are processed locally in `~/splat-projects`. For setup errors, check `perplexity/setup.log`.
