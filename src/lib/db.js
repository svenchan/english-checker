import postgres from "postgres";
import { databaseUrl } from "./databaseUrl.js";

export { isDatabaseConfigured } from "./databaseUrl.js";

let client;

/**
 * One connection, opened on the first query.
 * A missing DATABASE_URL does not connect.
 */
export function getSql() {
  const url = databaseUrl();
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  if (!client) {
    client = postgres(url, { max: 1 });
  }
  return client;
}
