// The admission module beside the screen's stub installer (screen-installer.mjs), which the routes require beside any
// installer before they run it (src/lib/provider-install/installer-files.ts). The stub admits nothing, so this never
// runs; a run of it is an error.
throw new Error("the stub installer's admission module was run");
