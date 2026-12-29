function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      server.removeListener("listening", onListening);
      server.removeListener("error", onError);
    };
    server.once("listening", onListening);
    server.once("error", onError);
    try {
      server.listen(port, "127.0.0.1");
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function close(server) {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

export async function rebindServer(server, port) {
  const previousPort = server.address()?.port ?? null;
  if (previousPort === port) return port;
  if (previousPort !== null) await close(server);
  try {
    await listen(server, port);
    return port;
  } catch (error) {
    if (previousPort !== null) {
      try {
        await listen(server, previousPort);
      } catch (restoreError) {
        error.restoreError = restoreError;
        error.message = `${error.message}; failed to restore port ${previousPort}: ${restoreError.message}`;
      }
    }
    throw error;
  }
}
