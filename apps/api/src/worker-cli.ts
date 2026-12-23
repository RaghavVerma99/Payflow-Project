import { loadConfig } from "./config";
import { createDb } from "./db";
import { newId } from "./domain";
import { startWorker } from "./worker";

const config = loadConfig({ workerEnabled: true });
const handle = createDb(config.dbPath);

const verboseLogging = ["debug", "trace", "info"].includes(config.logLevel);
const worker = startWorker({
  db: handle.db,
  config,
  workerId: newId("wkr"),
  logger: {
    info: verboseLogging
      ? (obj, message) => console.log(obj, message)
      : () => {},
    error: (obj, message) => console.error(obj, message),
  },
});

console.log(
  JSON.stringify(
    {
      service: "payflow-worker",
      database: config.dbPath,
      poll_ms: config.workerPollMs,
      max_jobs_per_tick: config.workerMaxJobsPerTick,
      lease_seconds: config.workerLeaseSeconds,
    },
    null,
    2,
  ),
);

let closing = false;
const shutdown = (signal: string) => {
  if (closing) return;
  closing = true;
  console.log(`payflow-worker stopping (${signal})`);
  void (async () => {
    try {
      await worker.stop(5000);
    } finally {
      handle.close();
      process.exit(0);
    }
  })();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
