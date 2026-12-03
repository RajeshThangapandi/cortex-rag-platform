import { app } from "./app";
import { ensureDatabaseSchema } from "./config/db";
import { env } from "./config/env";
import { logger } from "./config/logger";

async function startServer() {
  await ensureDatabaseSchema();

  app.listen(env.BACKEND_PORT, () => {
    logger.info(
      `Nexus AI Node Backend running on http://localhost:${env.BACKEND_PORT}`
    );
  });
}

startServer().catch((err) => {
  logger.error({ err }, "Failed to start Nexus AI Node Backend");
  process.exit(1);
});
