import { cp, mkdir, rm } from "node:fs/promises";
import * as esbuild from "esbuild";

/** Builds the unpacked extension into dist/. `--watch` rebuilds on change. */

const watch = process.argv.includes("--watch");
const common = { bundle: true, target: "chrome116", sourcemap: "linked", logLevel: "info", legalComments: "none" };
const builds = [
  { ...common, entryPoints: { background: "src/background/index.ts" }, outdir: "dist", format: "esm" },
  { ...common, entryPoints: { content: "src/content/index.ts" }, outdir: "dist", format: "iife" },
  { ...common, entryPoints: { sandbox: "src/sandbox.ts" }, outdir: "dist", format: "iife" },
  { ...common, entryPoints: { history: "src/history.ts" }, outdir: "dist", format: "esm" },
  {
    ...common,
    entryPoints: { sidepanel: "src/sidepanel/index.tsx" },
    outdir: "dist",
    format: "esm",
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    jsx: "automatic",
  },
];

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });
if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch();
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
