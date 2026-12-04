import { useEffect, useState } from "react";
import { io, Socket } from "socket.io-client";
import { getAccessToken } from "../lib/api";

type Status = "connecting" | "connected" | "disconnected";

/**
 * Real-time platform connection indicator. Authenticates with the access
 * token during the Socket.IO handshake; reflects connection state only —
 * never fabricated platform data.
 */
export function SocketStatus() {
  const [status, setStatus] = useState<Status>("connecting");

  useEffect(() => {
    const token = getAccessToken();
    if (!token) {
      setStatus("disconnected");
      return;
    }
    const socket: Socket = io("/platform", {
      path: "/socket.io",
      auth: { token },
    });
    socket.on("connect", () => setStatus("connected"));
    socket.on("disconnect", () => setStatus("disconnected"));
    socket.on("connect_error", () => setStatus("disconnected"));
    return () => {
      socket.disconnect();
    };
  }, []);

  const labels: Record<Status, { text: string; dot: string }> = {
    connecting: { text: "Connecting", dot: "bg-amber-500" },
    connected: { text: "Connected", dot: "bg-emerald-500" },
    disconnected: { text: "Offline", dot: "bg-slate-400" },
  };
  const { text, dot } = labels[status];

  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400"
      title="Real-time platform connection"
    >
      <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden="true" />
      {text}
    </span>
  );
}
