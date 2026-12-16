# Gaussian splat tools for Perplexity Portable Computer

Four entries share one local MCP server. Setup includes the [sample scans and finished walk](sample/README.md), so you can start with any entry.

| Entry | Start with | Result |
| --- | --- | --- |
| [Walk Director](entries/walk-director/README.md) | A Gaussian scan and the visitor you have in mind | A checked 1080p walkthrough and share copy |
| [Sound Stage](entries/sound-stage/README.md) | A finished master with its project | Footsteps, room tone and optional narrated, captioned mixes |
| [Place Shifter](entries/place-shifter/README.md) | A surveyed walk with a master | Effects timed to subject stops or a doorway into a second scan |
| [Splat Doctor](entries/splat-doctor/README.md) | A scan, or a watched file and timestamp | A measured diagnosis and, for confirmed floaters, a clean PLY copy |

On a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), use Python 3.12, Node 22.13+ LTS, npm and FFmpeg with ffprobe. From the repo root run `py -3.12 perplexity/setup.py`. Setup needs internet access and 6 GB free for the samples. It installs the tools and voice models, builds four skill zips, renders a two-second clip and checks the server connection.

Add the Local (stdio) server using the three printed fields. Fully quit Perplexity and reopen it. Follow the entry README to upload its zip, start a new **Local → PPLX 27B** task and paste its request from `perplexity\dist\first-requests.txt`. Files are processed locally in `~/splat-projects`. For setup errors, check `perplexity/setup.log`.
