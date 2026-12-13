// electron-builder runs this before it packs the app (see "beforePack" in
// electron-builder.json5). The command line's bundle goes into the app's
// resources ("extraResources"), for the orpheus command the app can put on
// the PATH, which runs it with the app's own executable.
exports.default = async function bundleCliForApp() {
  const { bundleCli } = await import('./cliBundle.mjs')
  await bundleCli()
}
