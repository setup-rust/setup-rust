import { restoreCache, saveCache } from "@actions/cache";
const [, , command, key, path] = process.argv;
async function main() {
  if (command === "save") await saveCache([path], key);
  else if (
    (await restoreCache([path], key, [], {
      timeoutInMs: 5000,
      segmentTimeoutInMs: 10000,
    })) !== key
  )
    process.exitCode = 2;
}
main().catch((e) => {
  console.warn("! Cache " + e.message);
  process.exitCode = 2;
});
