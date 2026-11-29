export function databaseUrl() {
  const url = process.env.DATABASE_URL;
  return typeof url === "string" ? url.trim() : "";
}

export function isDatabaseConfigured() {
  return databaseUrl().length > 0;
}
