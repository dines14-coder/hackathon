// Runs once on first MongoDB initialization (empty volume only).
// Creates the least-privilege application user for the `premortem`
// database. The root admin user is created separately by the official
// entrypoint from MONGO_INITDB_ROOT_USERNAME/PASSWORD and is not used
// by the application at runtime.
const user = _getEnv("MONGO_APP_USER") || "premortem";
const pwd = _getEnv("MONGO_APP_PASSWORD");
if (!pwd) {
  throw new Error("MONGO_APP_PASSWORD is required for MongoDB initialization");
}
const db = db.getSiblingDB("premortem");
if (!db.getUser(user)) {
  db.createUser({
    user,
    pwd,
    roles: [{ role: "readWrite", db: "premortem" }],
  });
}
