// Test double emitting a large stdout payload to exercise the byte cap.
process.stdout.write("x".repeat(2 * 1024 * 1024));
process.exit(0);
