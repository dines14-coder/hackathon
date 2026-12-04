// Test double for a scanner binary: prints the given payload to stdout.
const payload = process.argv[2] ?? "{}";
process.stdout.write(payload);
process.exit(0);
