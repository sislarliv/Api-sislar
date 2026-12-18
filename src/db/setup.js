import { config } from "../config.js";
import { disconnect } from "./prisma.js";
import { resetDatabase, waitForDatabase } from "./reset.js";
import { seed } from "./seed.js";
import { ensureGrupo5Schema } from "./ensureGrupo5.js";

await waitForDatabase(config.databaseUrl);
await resetDatabase(config.databaseUrl);
await seed();
await disconnect();
await ensureGrupo5Schema(config.databaseUrl);
console.log("Banco sislar pronto.");
