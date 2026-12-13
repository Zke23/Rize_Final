import { mkdir } from "node:fs/promises";
import { app } from "./app";
import { config } from "./config";
import { initializeSchema } from "./schema";
import { cache, database } from "./services";

async function start(): Promise<void> {
  if (cache) {
    await cache.connect();
  }
  await database.query("SELECT 1");
  await initializeSchema();
  await mkdir(config.videoUploadDir, { recursive: true });

  const server = app.listen(config.port, () => {
    console.log(`Matroom API listening on http://localhost:${config.port}`);
  });

  let isShuttingDown = false;
  const shutdown = (): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    server.close((error) => {
      if (error) {
        console.error("Failed to close the HTTP server:", error);
        process.exitCode = 1;
      }

      const closeConnections: Promise<unknown>[] = [database.end()];
      if (cache) {
        closeConnections.push(cache.quit());
      }
      void Promise.all(closeConnections).catch((shutdownError: unknown) => {
        console.error("Failed to close API connections:", shutdownError);
        process.exitCode = 1;
      });
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void start().catch((error: unknown) => {
  console.error("Failed to start Matroom API:", error);
  process.exitCode = 1;
});
