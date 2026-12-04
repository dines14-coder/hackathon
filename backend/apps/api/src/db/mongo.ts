import mongoose from "mongoose";
import { getLogger } from "../logger";

let connectionState: "disconnected" | "connecting" | "connected" =
  "disconnected";

export async function connectToMongo(uri: string): Promise<void> {
  if (connectionState === "connected") return;
  connectionState = "connecting";
  mongoose.connection.on("disconnected", () => {
    connectionState = "disconnected";
  });
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  connectionState = "connected";
  getLogger().info({ uri: redactUri(uri) }, "MongoDB connected");
}

export function isMongoConnected(): boolean {
  return connectionState === "connected" && mongoose.connection.readyState === 1;
}

/** Strips credentials from a connection URI before logging. */
function redactUri(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.username || url.password) {
      url.username = "***";
      url.password = "***";
    }
    return url.toString();
  } catch {
    return "(unparseable uri)";
  }
}

export function getMongoose(): typeof mongoose {
  return mongoose;
}
