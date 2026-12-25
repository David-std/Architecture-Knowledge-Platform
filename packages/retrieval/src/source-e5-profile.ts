import { createHash } from "node:crypto";
import { LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR } from "./local-semantic-embedding.js";

/** Immutable compatibility key for the SOURCE projection and its query encoder. */
export const SOURCE_E5_PROFILE_SHA256 = createHash("sha256")
  .update(JSON.stringify(LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR), "utf8")
  .digest("hex");
