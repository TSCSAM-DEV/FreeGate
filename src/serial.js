export function createStreamBarrier() {
  const pending = new Set();

  function track(signal) {
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    let settled = false;
    const complete = () => {
      if (settled) return;
      settled = true;
      pending.delete(done);
      signal?.removeEventListener("abort", complete);
      finish();
    };
    pending.add(done);
    if (signal?.aborted) complete();
    else signal?.addEventListener("abort", complete, { once: true });
    return complete;
  }

  async function drain() {
    while (pending.size) await Promise.all([...pending]);
  }

  return { track, drain, size: () => pending.size };
}

export function createSerialQueue() {
  let tail = Promise.resolve();

  function run(operation) {
    const current = tail.then(operation, operation);
    tail = current.catch(() => {});
    return current;
  }

  function withPrimary({ accountId, getPrimary, setPrimary, onRestoreError }, operation) {
    return run(async () => {
      const previous = await getPrimary();
      const changed = previous !== accountId;
      if (changed) await setPrimary(accountId);
      try {
        return await operation();
      } finally {
        if (changed && previous) {
          try {
            await setPrimary(previous);
          } catch (error) {
            onRestoreError?.(error);
          }
        }
      }
    });
  }

  return { run, withPrimary };
}

// One serial lane per key. Independent keys never wait for each other, while
// operations that share a key run strictly one after another even when they
// were started from overlapping async requests.
export function createKeyedQueue() {
  const tails = new Map();
  function run(key, operation) {
    const k = String(key ?? "");
    const previous = tails.get(k) || Promise.resolve();
    const current = previous.then(operation, operation);
    const tail = current.catch(() => {});
    tails.set(k, tail);
    tail.then(() => {
      if (tails.get(k) === tail) tails.delete(k);
    });
    return current;
  }
  return { run };
}
