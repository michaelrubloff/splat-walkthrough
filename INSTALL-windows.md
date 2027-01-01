# Installing on Windows

The skill was built and tested on Windows 11 with an NVIDIA graphics card.

## For the assistant

Read this block first, then follow the steps below in order.

- **Ask before installing system programs** (the `winget` lines in step 2). Say what each is for in one line.
  **Don't ask** before cloning the skill or running `setup.py`: that is the setup the user asked for.
- **Offer the voiceover tools once, default no:** "Do you want voiceovers in your films? Most first films don't
  need one, and you can add it later." On yes, add `--voice` to setup.
- **Include `--review`** for interactive walkthroughs when installs are allowed. Omit it for headless or no-browser setup.
- **Don't search the disk for scans.** Use `--scan` during setup only for a requested two-second test render.
  It installs the default engine (about 700 MB once in `~/splat-engines`). Scans other than plain PLY also need
  a converter (about 250 MB once). For a walkthrough request use the named scan in Stage 0 after setup.
- **The user may have to allow an installer** in a Windows prompt. You can't click it; tell them to expect it.
- **Restart only if you installed something with winget in this session.** A program that is new on the PATH is not
  seen by a shell that was already open. Until the user restarts you, put this in front of each command:
  `$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User');`
  Nothing needs activating: the tools are run with the Python that `setup.py` writes into `projects.local.md`.
- **At the end, report setup's verdict** in plain words, in its three parts: what works, what will cause trouble
  and how to fix it, and what is not yet tested. Say how much disk it used: about 270 MB for the tools'
  environment, about 470 MB more with `--voice`, and the test project's size if a scan was given.

## Opening PowerShell

Click Start, type **PowerShell**, press **Enter**. To run a line, paste it (right-click pastes) and press Enter.

## 1. See what is installed

```powershell
git --version
py -3.12 --version
node --version
ffmpeg -version
```

`python` is not enough: a PC can have several, and the tools were tested on 3.12, so this setup uses `py -3.12`
(the Python launcher that comes with Python from python.org or winget) throughout.

## 2. Install what is missing

Only the lines for what step 1 found missing:

```powershell
winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
winget install --id Python.Python.3.12 -e --source winget --accept-package-agreements --accept-source-agreements
winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
winget install --id Gyan.FFmpeg -e --source winget --accept-package-agreements --accept-source-agreements
```

Gyan's build of ffmpeg has everything the scripts use, subtitles included (checked with `tools/check_env.py`).

## 3. Get the skill

```powershell
git clone https://github.com/michaelrubloff/splat-walkthrough "$HOME\.claude\skills\splat-walkthrough"
```

If that folder already exists: `git -C "$HOME\.claude\skills\splat-walkthrough" pull`.

## 4. Run setup

```powershell
py -3.12 "$HOME\.claude\skills\splat-walkthrough\tools\setup.py" --review
```

If `py` is not found right after installing Python, use its full path instead:
`& "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"`.

Add `--voice` for the voiceover tools, and `--scan D:\path\to\scan.ply` to render 2 seconds from a scan. It makes
`$HOME\splat-venv`, installs the Python packages, writes where everything is into the skill's `projects.local.md`,
checks ffmpeg, Node and the free disk space, and ends with the verdict. It asks no questions, and it is safe to run
again.

New Remotion and HyperFrames projects draw with Radix. Windows Chrome and both engines' own browsers used
WebGPU on the tested graphics card without extra flags. In the render log, look for `[splat] gpu: webgpu`
and `software=false`. A browser without WebGPU uses the slower WebGL2 path.

`--review` installs the interactive timeline (about 100 MB). The assistant opens it when you ask for a walkthrough.

## Voiceover extras

Only with `--voice`:

- **ElevenLabs** (paid): put the key in a user environment variable named `ELEVENLABS_API_KEY` (Start, type
  "environment variables", "Edit environment variables for your account"). Never put it in a project file.
- **Kokoro** (free, local): put `kokoro-v1.0.onnx` and `voices-v1.0.bin` from the
  [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) releases into each project's `tts/models/` folder.
- **Whisper** downloads its `small.en` model the first time a voice is checked. The voice checks assume English.

## Then

Close the assistant and open it again **only if** something was installed in step 2 in this session. Then open it
in the folder that holds your scan and ask for a walkthrough (`README.md`, "Then make a video").
