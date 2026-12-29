# Sttar Deobfuscator

A dark, mobile-friendly web interface for the Luraph Lua deobfuscation engine.

## Features

- Upload one .lua, .luau, or .txt file (8 MB limit by default).
- Run the upstream Luraph deobfuscator from a web request.
- Stream real engine output to the browser while processing.
- Download the generated .lua file when the engine finishes.
- Show the process error and engine output when a job fails.
- Temporary uploads and results are stored only in the container's temporary directory. Download links expire after 30 minutes.

## Engine

The container fetches the upstream engine from caomod2077/Deobfuscator-Luraph-V15 at commit d941f25ccc8c6d0cd519aeaf00433dbba96c554b. The upstream repository provides the deobfuscation implementation and Windows Luau runtime binaries. The Docker image installs Wine and creates Linux launch wrappers for those binaries.

The upstream project documents Luraph v15 support and experimental v14.7-v14.9 support. Results depend on the input. Some files may only be partially recovered or may fail; the interface displays the engine's actual logs and error output rather than claiming every script will deobfuscate successfully.

## Railway deployment

This repository includes a Dockerfile and railway.json. Connect the repository to a Railway service and deploy from the repository root. Railway supplies PORT automatically.

## Configuration

| Variable | Default | Purpose |
| --- | ---: | --- |
| MAX_UPLOAD_MB | 8 | Maximum upload size |
| MAX_CONCURRENT_JOBS | 2 | Maximum simultaneous deobfuscation jobs |
| MAX_JOB_RUNTIME_MS | 1200000 | Maximum process runtime in milliseconds |
| DEOB_TIMEOUT_SECONDS | 1200 | Upstream engine runtime timeout |
| DEOB_BUDGET_SECONDS | 1200 | Upstream engine execution budget |

## Local development

Requires Node.js 20+, Python 3, Git and Wine. Install dependencies with npm install, ensure the upstream engine is available at ENGINE_DIR, and create the same bin/luau and bin/luau-ast wrappers used in the Dockerfile. Start with npm start.

## Attribution

The deobfuscation engine is maintained in [caomod2077/Deobfuscator-Luraph-V15](https://github.com/caomod2077/Deobfuscator-Luraph-V15). Refer to its LICENSE and README for engine details and limitations.
