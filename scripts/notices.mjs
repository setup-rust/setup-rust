import { existsSync, readFileSync } from "node:fs";

export function notices() {
  const packages = [
    "smol-toml",
    "fflate",
    "tar",
    "xz-decompress",
    "openpgp",
    "eckey-utils",
  ];
  return (
    packages
      .map((name) => {
        const dir = "node_modules/" + name;
        const pkg = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
        const license = ["LICENSE", "LICENSE.md"]
          .map((file) => dir + "/" + file)
          .find(existsSync);
        return [
          name + " " + pkg.version + " · " + pkg.license,
          "https://registry.npmjs.org/" +
            name +
            "/-/" +
            name +
            "-" +
            pkg.version +
            ".tgz",
          license ? readFileSync(license, "utf8").trim() : pkg.repository.url,
        ].join("\n");
      })
      .join("\n\n") + "\n"
  );
}
