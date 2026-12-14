import fs from "node:fs";
import http from "node:http";
import { pipeline } from "node:stream/promises";

/** One request to the background service over its Unix socket. */
export function callDaemon(socketPath: string, pathname: string, body: string | fs.ReadStream): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: pathname, method: "POST" }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk) => (text += chunk));
      response.on("error", reject);
      response.on("end", () => {
        try {
          const data = JSON.parse(text);
          if (response.statusCode === 200) resolve(data);
          else reject(new Error(data.error));
        } catch {
          reject(new Error("The PairDrop service sent an invalid reply"));
        }
      });
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      const down = error.code === "ENOENT" || error.code === "ECONNREFUSED";
      reject(down ? new Error("The PairDrop service is not running. Start it with: systemctl --user start pairdrop-mcp") : error);
    });
    if (typeof body === "string") request.end(body);
    else pipeline(body, request).catch(reject);
  });
}
