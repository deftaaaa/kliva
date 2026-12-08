import { config } from "./src/config.mjs";
import { openDb, seedDemoCatalog } from "./src/db.mjs";
import { createApp } from "./src/app.mjs";
import { signingKeys } from "./src/licence.mjs";
import { providerName } from "./src/payments.mjs";
import { watchProcess, reportError } from "./src/monitoring.mjs";
import { scheduleBackups } from "./src/backup.mjs";

const db = openDb();
const seeded = seedDemoCatalog(db);
signingKeys();
watchProcess();
scheduleBackups(db, (e) => reportError(e, { path: "daily backup" }));
createApp(db).listen(config.port, () => {
  console.log(`Kliva app on ${config.baseUrl}`);
  console.log(`  search: ${config.xaiKey ? "Grok (" + config.grokModel + ")" : "keyword fallback (set XAI_API_KEY for Grok)"}`);
  console.log(`  payments: ${providerName()}${providerName() === "midtrans" ? (config.midtrans.production ? " (PRODUCTION)" : " (sandbox)") : ""}`);
  if (seeded) console.log(`  seeded ${seeded} demo songs from grok-search/catalog.json`);
  if (!config.adminToken) console.log("  admin page disabled: set ADMIN_TOKEN (16+ chars)");
});
