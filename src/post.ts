import { saveFiles } from "./cache.ts";
const key = process.env.STATE_cache_key,
  path = process.env.STATE_cache_path;
if (key && path)
  saveFiles(key, path).catch((e) => console.warn("! Cache " + e.message));
