import "dotenv/config";
import app from "./src/app.js";
import { connectDB, getClient } from "./src/config/db.js";

const port = process.env.PORT || 5000;

async function bootstrap() {
  await connectDB();
  const server = app.listen(port, () => {
    console.log(`Equipment Rental API listening on port ${port}`);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received — closing server.`);
    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();

    server.close(async () => {
      try {
        await getClient().close();
      } finally {
        process.exit(0);
      }
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
