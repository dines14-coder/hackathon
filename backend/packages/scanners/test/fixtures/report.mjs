// Test double for a report-to-file scanner binary.
// argv[2] = payload, argv[3] = report file path.
import { writeFileSync } from "node:fs";
const payload = process.argv[2] ?? "{}";
const file = process.argv[3];
if (file) writeFileSync(file, payload);
else process.stdout.write(payload);
process.exit(0);
