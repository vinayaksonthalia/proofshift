// Answers one question about any npm project: if this line broke, would the tests notice?
import { execFile, spawn } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

const RUN_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 200_000;
const SHOWN_OUTPUT = 1_500;
const run = promisify(execFile);

async function projectFiles(root) {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const { stdout } = await run("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(stdout.split("\0"))].filter(file => file && !file.split("/").includes("node_modules") && lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile());
}

function refuseLinkedPackages(root) {
  // A package linked back into the project would load the unedited source and give a false "missed".
  const modules = join(root, "node_modules");
  if (!existsSync(modules)) return;
  const names = readdirSync(modules).flatMap(name => name.startsWith("@") ? readdirSync(join(modules, name)).map(child => `${name}/${child}`) : [name]);
  const realRoot = realpathSync(root);
  for (const name of names) {
    const path = join(modules, name);
    if (!lstatSync(path).isSymbolicLink() || !existsSync(path)) continue;
    const target = realpathSync(path);
    const inside = target === realRoot || target.startsWith(realRoot + sep);
    if (inside && !relative(realRoot, target).split(sep).includes("node_modules")) throw new Error(`node_modules/${name} links back into this project. Linked workspace packages are not supported yet, because the check would load the unedited source`);
  }
}

function npmCommand() {
  const bundled = [
    join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js")
  ].find(path => existsSync(path));
  return bundled ? [process.execPath, bundled] : ["npm"];
}

function testEnvironment() {
  const inherited = Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name) && name !== "NODE_TEST_CONTEXT");
  return { ...Object.fromEntries(inherited), CI: "1" };
}

function stop(child) {
  if (process.platform === "win32") spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  // A helper that left the process group can hold the output open; stop waiting for it.
  child.stdout.destroy();
  child.stderr.destroy();
}

function runTests(copy, script) {
  const [command, ...args] = [...npmCommand(), "run", script];
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: copy, env: testEnvironment(), detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    const collect = chunk => { output = (output + chunk).slice(-MAX_OUTPUT); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => { timedOut = true; stop(child); }, RUN_TIMEOUT_MS);
    child.on("error", error => { clearTimeout(timer); fail(error); });
    child.on("close", code => {
      clearTimeout(timer);
      const shown = stripVTControlCharacters(output).replaceAll(copy, ".").trim().slice(-SHOWN_OUTPUT);
      done({ passed: code === 0 && !timedOut, timedOut, output: shown });
    });
  });
}

function editedSource(source, before, after) {
  if (before === after) throw new Error("before and after are the same");
  const matchLines = text => source.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
  const parts = source.split(matchLines(before));
  if (parts.length !== 2) throw new Error(`The "before" text must appear exactly once in the file; it appears ${parts.length - 1} times`);
  return parts.join(matchLines(after));
}

function copyProject(root, files, copy) {
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    copyFileSync(join(root, file), join(copy, file));
  }
  if (existsSync(join(root, "node_modules"))) symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "junction");
}

function removeCopy(copy) {
  // Remove the link first, so clean-up can never reach the project's own node_modules.
  const link = join(copy, "node_modules");
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(link);
  rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function checkChange(root, { file, before, after, script = "test" }) {
  const files = await projectFiles(root);
  const wanted = file.replaceAll("\\", "/").replace(/^\.\//, "");
  const target = files.find(known => known === wanted);
  if (!target) throw new Error(`${file} is not a file in this project (git-ignored files are left out)`);
  const { scripts = {} } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const chosen = Object.keys(scripts).find(name => name === script);
  if (!chosen) throw new Error(`package.json has no script called "${script}"`);
  const changed = editedSource(readFileSync(join(root, target), "utf8"), before, after);

  refuseLinkedPackages(root);

  const copy = mkdtempSync(join(tmpdir(), "falsegreen-check-"));
  try {
    copyProject(root, files, copy);
    const original = await runTests(copy, chosen);
    if (!original.passed) return { result: original.timedOut ? "timed_out" : "tests_already_fail", meaning: "The tests must pass on the original code first.", output: original.output };
    writeFileSync(join(copy, target), changed);
    const broken = await runTests(copy, chosen);
    if (broken.timedOut) return { result: "timed_out", meaning: "The tests did not finish on the changed code.", output: broken.output };
    return broken.passed
      ? { result: "missed", meaning: "The tests still pass with this change. If the change is a real bug, this is a blind spot.", output: broken.output }
      : { result: "caught", meaning: "The tests pass on the original code and fail on the change. Check that the failure below is about this change.", output: broken.output };
  } finally {
    removeCopy(copy);
  }
}
