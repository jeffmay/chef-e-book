// Installs the developer tools (uv, then graphify) on any system.
// Linux, WSL and macOS run scripts/setup.sh. Windows has no usable `bash` (it is the WSL launcher,
// which fails without a distro), so it does the same two steps with winget and uv directly.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const GRAPHIFY_PYTHON = process.env.GRAPHIFY_PYTHON ?? "3.12";

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  return result.status ?? 1;
}

function exists(command) {
  return spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function setupWindows() {
  const localBin = join(homedir(), ".local", "bin");
  const wingetLinks = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links");
  process.env.PATH = [localBin, wingetLinks, process.env.PATH].join(";");

  if (!exists("uv")) {
    console.log("Installing uv...");
    const status = run("winget", [
      "install",
      "--id",
      "astral-sh.uv",
      "-e",
      "--accept-package-agreements",
      "--accept-source-agreements",
    ]);
    // winget's alias may not be on this process's PATH until a new terminal opens.
    if (status !== 0 && !exists("uv")) {
      fail("Could not install uv. Install it from https://docs.astral.sh/uv/ and run this again.");
    }
  }
  if (!exists("uv")) {
    fail("uv was installed but is not on PATH yet. Open a new terminal and run this again.");
  }

  console.log("Installing graphify...");
  const status = run("uv", [
    "tool",
    "install",
    "--python",
    GRAPHIFY_PYTHON,
    "--upgrade",
    "graphifyy",
  ]);
  if (status !== 0) {
    fail("Installing graphify failed.");
  }
  if (!exists("graphify") && !existsSync(join(localBin, "graphify.exe"))) {
    fail("graphify was installed but cannot be found.");
  }
  if (!exists("graphify")) {
    run("uv", ["tool", "update-shell"]);
    console.log("Open a new terminal so that `graphify` is on your PATH.");
  }
  console.log("Developer tools installed.");
}

if (process.platform === "win32") {
  setupWindows();
} else {
  process.exit(run("bash", ["scripts/setup.sh"]));
}
