export function withWorkbuddyTestScope({
  queue,
  accountId,
  mode = "free",
  getPrimary,
  setPrimary,
  getChargeMode,
  setChargeMode,
  saveRecovery,
  clearRecovery,
  beforeModeChange,
  onRestoreError,
}, operation) {
  const testMode = ["free", "prefer", "credit"].includes(mode) ? mode : "free";
  return queue.run(async () => {
    await beforeModeChange?.();
    const previousMode = await getChargeMode();
    const previousPrimary = await getPrimary();
    if (!["free", "prefer", "credit"].includes(previousMode)) {
      throw new Error("WorkBuddy returned an invalid credit mode");
    }
    const recovery = { chargeMode: previousMode, primaryId: previousPrimary || "" };
    await saveRecovery(recovery);

    let result;
    let operationError;
    let restoreError;
    try {
      if (previousMode !== testMode) await setChargeMode(testMode);
      if (previousPrimary !== accountId) await setPrimary(accountId);
      result = await operation();
    } catch (error) {
      operationError = error;
    }

    if (previousPrimary && previousPrimary !== accountId) {
      try {
        await setPrimary(previousPrimary);
      } catch (error) {
        restoreError ||= error;
      }
    }
    if (previousMode !== testMode) {
      try {
        await setChargeMode(previousMode);
      } catch (error) {
        restoreError ||= error;
      }
    }
    if (!restoreError) {
      try {
        await clearRecovery();
      } catch (error) {
        restoreError = error;
      }
    }

    if (restoreError) {
      onRestoreError?.(restoreError);
      const error = new Error("WorkBuddy test settings could not be restored; restart the adapter to recover them");
      error.code = "WORKBUDDY_TEST_SCOPE_RESTORE_FAILED";
      error.cause = restoreError;
      throw error;
    }
    if (operationError) throw operationError;
    return result;
  });
}
