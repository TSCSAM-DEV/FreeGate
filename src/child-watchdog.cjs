// Parent-death watchdog for helper child processes (WorkBuddy proxy).
// If FreeGate is killed abruptly (for example when the X server disappears
// during a desktop shutdown), the child must not stay behind as an orphan.
// The child polls its parent PID and exits as soon as the parent is gone.
"use strict";

const parent = Number(process.env.FREEGATE_PARENT_PID || 0);
if (parent > 0) {
  const timer = setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if (e && e.code === "ESRCH") process.exit(0);
    }
  }, 1500);
  timer.unref?.();
}
