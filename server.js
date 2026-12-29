"use strict";

const express = require("express");
const multer = require("multer");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { randomUUID } = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "public");
const ENGINE_DIR = process.env.ENGINE_DIR || "/opt/luraph-engine";
const ENGINE_ENTRY = path.join(ENGINE_DIR, "deob.js");
const MAX_UPLOAD_MB = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 8));
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const MAX_CONCURRENT_JOBS = Math.max(1, Number(process.env.MAX_CONCURRENT_JOBS || 2));
const JOB_TIMEOUT_MS = Math.max(60000, Number(process.env.MAX_JOB_RUNTIME_MS || 20 * 60 * 1000));
const ENGINE_TIMEOUT_SECONDS = Math.max(30, Number(process.env.DEOB_TIMEOUT_SECONDS || 1200));
const ENGINE_BUDGET_SECONDS = Math.max(10, Number(process.env.DEOB_BUDGET_SECONDS || 1200));
const DOWNLOAD_TTL_MS = 30 * 60 * 1000;

const downloads = new Map();
let activeJobs = 0;

app.disable("x-powered-by");
app.use(express.static(PUBLIC_DIR, { extensions: ["html"] }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (req, file, callback) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (![".lua", ".luau", ".txt"].includes(ext)) {
      return callback(new Error("Unsupported file type. Upload a .lua, .luau, or .txt file."));
    }
    callback(null, true);
  }
});

function engineReady() {
  return fs.existsSync(ENGINE_ENTRY) &&
    fs.existsSync(path.join(ENGINE_DIR, "bin", "luau.exe")) &&
    fs.existsSync(path.join(ENGINE_DIR, "bin", "luau-ast.exe")) &&
    fs.existsSync(path.join(ENGINE_DIR, "runtime", "envlog.luau"));
}

function safeBaseName(filename) {
  const raw = path.parse(path.basename(filename || "script")).name;
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || "script";
}

function emit(res, payload) {
  if (!res.destroyed && !res.writableEnded) {
    res.write(JSON.stringify(payload) + "\n");
  }
}

function saveDownload(filePath, filename) {
  const id = randomUUID();
  const timer = setTimeout(() => {
    const entry = downloads.get(id);
    if (entry) {
      downloads.delete(id);
      fs.rm(entry.directory, { recursive: true, force: true }, () => {});
    }
  }, DOWNLOAD_TTL_MS);
  if (typeof timer.unref === "function") timer.unref();
  downloads.set(id, {
    filePath,
    filename,
    directory: path.dirname(filePath),
    timer
  });
  return id;
}

app.get("/health", (req, res) => {
  const ready = engineReady();
  res.status(ready ? 200 : 503).json({
    status: ready ? "ok" : "engine_missing",
    service: "Sttar Deobfuscator"
  });
});

app.post("/api/deobfuscate", upload.single("file"), (req, res) => {
  if (!engineReady()) {
    return res.status(503).json({ error: "The deobfuscation engine is not installed in this deployment." });
  }
  if (!req.file) {
    return res.status(400).json({ error: "Choose a .lua, .luau, or .txt file first." });
  }
  if (activeJobs >= MAX_CONCURRENT_JOBS) {
    return res.status(429).json({ error: "The server is busy. Try again when the current jobs finish." });
  }

  activeJobs += 1;

  const originalName = path.basename(req.file.originalname || "script.lua");
  const safeName = safeBaseName(originalName);
  const jobDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "sttar-deob-"));
  const inputPath = path.join(jobDirectory, safeName + path.extname(originalName).toLowerCase());
  const outputPath = path.join(jobDirectory, safeName + ".deobfuscated.lua");
  fs.writeFileSync(inputPath, req.file.buffer);

  res.status(200);
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");

  let child = null;
  let finished = false;
  let logTail = "";
  let timeoutHandle = null;
  let heartbeatHandle = null;
  let killHandle = null;
  const startedAt = Date.now();

  const finish = (payload) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeoutHandle);
    clearInterval(heartbeatHandle);
    clearTimeout(killHandle);
    emit(res, payload);
    if (!res.writableEnded) res.end();
    activeJobs = Math.max(0, activeJobs - 1);
  };

  const pushOutput = (streamName, chunk) => {
    const text = chunk.toString("utf8");
    logTail = (logTail + text).slice(-24000);
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (line.trim()) emit(res, { type: "log", stream: streamName, message: line.slice(0, 3000) });
    }
  };

  emit(res, {
    type: "started",
    filename: originalName,
    size: req.file.size,
    message: "File received. Starting the Luraph analysis engine."
  });

  heartbeatHandle = setInterval(() => {
    emit(res, {
      type: "heartbeat",
      elapsedSeconds: Math.floor((Date.now() - startedAt) / 1000),
      message: "The engine is still working."
    });
  }, 10000);

  timeoutHandle = setTimeout(() => {
    if (child && !finished) {
      emit(res, { type: "log", stream: "system", message: "Server runtime limit reached; stopping this job." });
      child.kill("SIGTERM");
      killHandle = setTimeout(() => {
        if (child && !finished) child.kill("SIGKILL");
      }, 5000);
    }
  }, JOB_TIMEOUT_MS);

  res.on("close", () => {
    if (!finished && child) {
      child.kill("SIGTERM");
      killHandle = setTimeout(() => {
        if (!finished && child) child.kill("SIGKILL");
      }, 3000);
    }
  });

  const childArgs = [
    ENGINE_ENTRY,
    inputPath,
    "-o",
    outputPath,
    "--timeout",
    String(ENGINE_TIMEOUT_SECONDS),
    "--budget",
    String(ENGINE_BUDGET_SECONDS),
    "--max-runs",
    "12"
  ];

  child = spawn(process.execPath, childArgs, {
    cwd: ENGINE_DIR,
    env: {
      ...process.env,
      PYTHON_BIN: process.env.PYTHON_BIN || "python3",
      WINEDEBUG: process.env.WINEDEBUG || "-all"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  child.stdout.on("data", (chunk) => pushOutput("stdout", chunk));
  child.stderr.on("data", (chunk) => pushOutput("stderr", chunk));

  child.on("error", (error) => {
    fs.rm(jobDirectory, { recursive: true, force: true }, () => {});
    finish({
      type: "error",
      error: "Could not start the deobfuscation process.",
      detail: error.message
    });
  });

  child.on("close", (code, signal) => {
    if (finished) return;

    if (code === 0 && fs.existsSync(outputPath)) {
      const stat = fs.statSync(outputPath);
      if (stat.size > 0) {
        const downloadId = saveDownload(outputPath, safeName + ".deobfuscated.lua");
        finish({
          type: "done",
          downloadUrl: "/api/download/" + downloadId,
          filename: safeName + ".deobfuscated.lua",
          bytes: stat.size,
          elapsedSeconds: Math.floor((Date.now() - startedAt) / 1000),
          message: "Deobfuscation completed."
        });
        return;
      }
    }

    const detail = logTail.trim() || "The engine exited without producing an output file.";
    fs.rm(jobDirectory, { recursive: true, force: true }, () => {});
    finish({
      type: "error",
      error: code === 0 ? "The engine did not generate an output file." : "Deobfuscation failed.",
      detail: (detail + (signal ? "\nProcess signal: " + signal : "")).slice(-12000)
    });
  });
});

app.get("/api/download/:id", (req, res) => {
  const entry = downloads.get(req.params.id);
  if (!entry || !fs.existsSync(entry.filePath)) {
    return res.status(404).json({ error: "This download has expired. Run the deobfuscation again." });
  }
  res.download(entry.filePath, entry.filename);
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "API route not found." });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "File is too large. Maximum upload size is " + MAX_UPLOAD_MB + " MB." });
  }
  return res.status(400).json({ error: error.message || "Request failed." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Sttar Deobfuscator listening on port " + PORT);
  console.log("Engine status: " + (engineReady() ? "ready" : "missing"));
});
