// FreeGate CommonJS entry: installs Node compatibility shims, then loads the
// standalone ESM daemon. Used by the packaged executable and `npm start`.
"use strict";

require("./fetch-compat.cjs");

import("./daemon.js").catch((err) => {
  console.error("FreeGate failed to start:", err && err.stack ? err.stack : err);
  process.exit(1);
});
