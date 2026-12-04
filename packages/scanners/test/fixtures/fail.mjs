// Test double for a failing scanner binary: writes to stderr, exit 2.
const message = process.argv[2] ?? "scanner exploded";
process.stderr.write(message);
process.exit(2);
