import { loadConfig } from "./config";
import { createDb } from "./db";
import { newId } from "./domain";
import { startWorker } from "./worker";

const config = loadConfig({ workerEnabled: true });
const handle = createDb(config.dbPath);

const worker = startWorker({
  db: handle.db,
  config,
  workerId: newId("wkr"),
  logger: {
    info: (obj, message) =>
      console.log(JSON.stringify({ level: "info", message, ...obj })),
    error: (obj, message) =>
      console.error(JSON.stringify({ level: "error", message, ...obj })),
  },
});

console.log(
  JSON.stringify({
    service: "payflow-worker",
    db: config.dbPath,
    poll_ms: config.workerPollMs,
  }),
);

let closing = false;
const shutdown = (signal: string) => {
  if (closing) return;
  closing = true;
  void worker.stop(5000).finally(() => {
    handle.close();
    process.exit(0);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
