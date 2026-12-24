import { createConnection } from "node:net";

export const MAX_SUPPORT_ATTACHMENT_BYTES = 262144;
export function attachmentsEnabled() {
  return process.env.SUPPORT_ATTACHMENTS_ENABLED === "true";
}

export function imageMediaType(data: Buffer) {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      data.subarray(12, 16).toString("ascii") === "IHDR") return "image/png";
  if (data.length >= 4 && data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) &&
      data.subarray(-2).equals(Buffer.from("ffd9", "hex"))) return "image/jpeg";
  return null;
}

/** Bounded ClamAV INSTREAM scan. Never send files to a third-party or remote host.
 * Only an exact clean verdict is accepted; timeouts/errors reject the upload. */
export async function scanSupportAttachment(bytes: Buffer): Promise<"clean" | "infected" | "unavailable"> {
  const port = Number(process.env.SUPPORT_CLAMD_PORT);
  if (!attachmentsEnabled() || !Number.isInteger(port) || port < 1 || port > 65535 ||
      bytes.length < 1 || bytes.length > MAX_SUPPORT_ATTACHMENT_BYTES) return "unavailable";
  return new Promise(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let output = Buffer.alloc(0);
    let done = false;
    const timer = setTimeout(() => finish("unavailable"), 5000);
    function finish(verdict: "clean" | "infected" | "unavailable") {
      if (done) return;
      done = true; clearTimeout(timer); socket.destroy(); resolve(verdict);
    }
    socket.on("connect", () => {
      const len = Buffer.alloc(4); len.writeUInt32BE(bytes.length);
      socket.write(Buffer.concat([Buffer.from("zINSTREAM\0"),len,bytes,Buffer.alloc(4)]));
    });
    socket.on("data", chunk => {
      if (output.length + chunk.length > 4096) return finish("unavailable");
      output = Buffer.concat([output,chunk]);
      if (!output.includes(0)) return;
      const response = output.toString("utf8");
      if (response === "stream: OK\0") finish("clean");
      else if (/^stream: [^\0\r\n]+ FOUND\0$/.test(response)) finish("infected");
      else finish("unavailable");
    });
    socket.on("error", () => finish("unavailable"));
    socket.on("end", () => finish("unavailable"));
    socket.on("close", () => finish("unavailable"));
  });
}
