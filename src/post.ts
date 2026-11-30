import { join } from "node:path";
import { spawnSync } from "node:child_process";
const key = process.env.STATE_cache_key,
  path = process.env.STATE_cache_path;
if (key && path) {
  const r = spawnSync(
    process.execPath,
    [join(__dirname, "remote.cjs"), "save", key, path],
    { stdio: "inherit", timeout: 60000, windowsHide: true },
  );
  if (r.status !== 0)
    console.warn("! Verified downloads could not be saved for a future job");
}
