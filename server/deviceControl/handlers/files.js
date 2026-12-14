const fs = require("fs/promises");
const path = require("path");

/**
 * Filesystem actions are confined to SIA_DEVICE_ROOT (data/device/files by
 * default). Resolve existing paths through realpath so symlinks cannot escape.
 */
function getDeviceRoot() {
  return path.resolve(process.env.SIA_DEVICE_ROOT || path.join(process.cwd(), "data", "device", "files"));
}

function resolvePath(inputPath) {
  if (typeof inputPath !== "string" || !inputPath.trim()) throw new Error("A file path is required.");
  const root = getDeviceRoot();
  const requested = path.resolve(root, inputPath.trim());
  if (requested !== root && !requested.startsWith(root + path.sep)) {
    throw new Error("Path is outside SIA_DEVICE_ROOT.");
  }
  return requested;
}

async function assertInsideRoot(target, { allowMissing = false } = {}) {
  await fs.mkdir(getDeviceRoot(), { recursive: true });
  const root = await fs.realpath(getDeviceRoot());
  let resolved;
  try {
    resolved = await fs.realpath(target);
  } catch (err) {
    if (!allowMissing || err.code !== "ENOENT") throw err;
    const parent = await fs.realpath(path.dirname(target));
    resolved = path.join(parent, path.basename(target));
  }
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error("Resolved path is outside SIA_DEVICE_ROOT.");
  }
  return resolved;
}

async function listDir({ dir = "." }) {
  try {
    const target = await assertInsideRoot(resolvePath(dir));
    const entries = await fs.readdir(target, { withFileTypes: true });
    return { dir: target, entries: entries.map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "dir" : "file" })) };
  } catch (err) { return { error: err.message, entries: [] }; }
}

async function readFile({ file }) {
  try {
    const target = await assertInsideRoot(resolvePath(file));
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error("Only files can be read.");
    if (stat.size > 1_000_000) throw new Error("File exceeds the 1 MB read limit.");
    const content = await fs.readFile(target, "utf8");
    return { file: target, content };
  } catch (err) { return { error: err.message }; }
}

async function writeFile({ file, content = "" }) {
  try {
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > 1_000_000) throw new Error("Content must be text no larger than 1 MB.");
    const target = resolvePath(file);
    const parent = await createSafeParentDirectory(target);
    const safeTarget = await assertInsideRoot(path.join(parent, path.basename(target)), { allowMissing: true });
    await fs.writeFile(safeTarget, content, { encoding: "utf8", flag: "w" });
    return { file: safeTarget, success: true, bytesWritten: Buffer.byteLength(content, "utf8") };
  } catch (err) { return { error: err.message }; }
}

async function createFolder({ dir }) {
  try {
    const target = resolvePath(dir);
    await fs.mkdir(getDeviceRoot(), { recursive: true });
    const root = await fs.realpath(getDeviceRoot());
    const relative = path.relative(getDeviceRoot(), target);
    let current = root;

    for (const segment of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      try {
        await fs.mkdir(current);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const resolved = await fs.realpath(current);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        throw new Error("Resolved path is outside SIA_DEVICE_ROOT.");
      }
      if (!(await fs.stat(resolved)).isDirectory()) throw new Error("A folder path component is not a directory.");
      current = resolved;
    }

    return { dir: current, success: true };
  } catch (err) { return { error: err.message }; }
}

async function createSafeParentDirectory(target) {
  const result = await createFolder({ dir: path.dirname(target) });
  if (!result.success) throw new Error(result.error || "Could not create a safe parent directory.");
  return result.dir;
}

async function moveFile({ from, to }) {
  try {
    const src = await assertInsideRoot(resolvePath(from));
    const dest = resolvePath(to);
    const parent = await createSafeParentDirectory(dest);
    const safeDest = await assertInsideRoot(path.join(parent, path.basename(dest)), { allowMissing: true });
    await fs.rename(src, safeDest);
    return { from: src, to: safeDest, success: true };
  } catch (err) { return { error: err.message }; }
}

async function deleteFile({ file }) {
  try {
    const target = await assertInsideRoot(resolvePath(file));
    if (target === await fs.realpath(getDeviceRoot())) throw new Error("The device root cannot be deleted.");
    await fs.rm(target, { recursive: true, force: false });
    return { deleted: target, success: true };
  } catch (err) { return { error: err.message }; }
}

module.exports = { listDir, readFile, writeFile, createFolder, moveFile, deleteFile, resolvePath };
