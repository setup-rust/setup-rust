import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { input, nativeHost } from "./runtime.ts";

type Settings = {
  channel?: string;
  components?: string[];
  targets?: string[];
  profile?: string;
  path?: string;
};
export function selectors(
  values: string[],
  pattern: RegExp,
  label: string,
): string[] {
  const list = [
    ...new Set(values.flatMap((x) => x.split(/[,\s]+/)).filter(Boolean)),
  ];
  if (list.some((x) => !pattern.test(x))) throw Error("Invalid " + label);
  return list;
}
function toolchainFile(file: string): Settings {
  const value = readFileSync(file, "utf8").trim();
  if (file.endsWith(".toml") || value.startsWith("[")) {
    const data = parse(value).toolchain;
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw Error("Missing [toolchain] in " + file);
    const settings = data as Settings;
    if (settings.path)
      throw Error(
        "Local path toolchains are unsupported; specify a release channel",
      );
    return settings;
  }
  return { channel: value };
}
export function msrv(dir: string): string {
  const manifest = join(dir, "Cargo.toml");
  const local = parse(readFileSync(manifest, "utf8")) as any;
  let version = local.package?.["rust-version"];
  if (!local.package || version?.workspace === true) {
    let current = local.package?.workspace
      ? resolve(dir, local.package.workspace)
      : dir;
    for (;;) {
      const path = join(current, "Cargo.toml");
      if (existsSync(path)) {
        const w = (parse(readFileSync(path, "utf8")) as any).workspace;
        if (w) {
          version = w.package?.["rust-version"];
          break;
        }
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  if (typeof version !== "string" || !/^1\.\d+(?:\.\d+)?$/.test(version))
    throw Error(
      "Set package.rust-version or workspace.package.rust-version in Cargo.toml",
    );
  return version.split(".").length === 2 ? version + ".0" : version;
}
export function config() {
  const dir = resolve(input("working-directory") || ".");
  if (!statSync(dir).isDirectory())
    throw Error("working-directory must be a directory");
  const file = input("toolchain-file")
    ? resolve(dir, input("toolchain-file"))
    : ["rust-toolchain.toml", "rust-toolchain"]
        .map((f) => join(dir, f))
        .find(existsSync);
  const cfg = file ? toolchainFile(file) : {};
  let version = input("rust-version") || cfg.channel || "stable";
  if (version === "msrv") version = msrv(dir);
  const selected =
    /^(stable|latest|beta|nightly(?:-\d{4}-\d{2}-\d{2})?|1\.\d+(?:\.\d+)?)(?:-([a-z][a-z0-9_]*(?:-[a-z0-9_]+){2,4}))?$/.exec(
      version,
    );
  if (!selected) throw Error("Unsupported rust-version: " + version);
  version = selected[1];
  if (input("host") && selected[2] && input("host") !== selected[2])
    throw Error("The explicit host and the toolchain suffix must match");
  const host = input("host") || selected[2] || nativeHost();
  if (!/^[a-z][a-z0-9_]*(?:-[a-z0-9_]+){2,4}$/.test(host))
    throw Error("Invalid Rust host triple");
  const profile = cfg.profile || "minimal";
  if (!["minimal", "default", "complete"].includes(profile))
    throw Error("Invalid toolchain profile");
  const components = selectors(
    [...(cfg.components || []), input("components")],
    /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/,
    "component",
  );
  const targets = selectors(
    [...(cfg.targets || []), input("targets")],
    /^[a-z0-9_]+(?:-[a-z0-9_]+){2,4}$/,
    "target",
  );
  const tools = selectors(
    [input("tools")],
    /^[a-z][a-z0-9-]*(?:@[0-9][a-zA-Z0-9.+-]*)?$/,
    "tool",
  );
  return { version, host, profile, components, targets, tools };
}
export type Config = ReturnType<typeof config>;
