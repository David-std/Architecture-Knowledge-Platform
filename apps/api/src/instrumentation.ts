import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bootstrapOpenTelemetry,
  loadRepositoryEnvironment,
} from "@akp/observability";

loadRepositoryEnvironment(path.dirname(fileURLToPath(import.meta.url)));

bootstrapOpenTelemetry({ serviceName: "akp-api" });
