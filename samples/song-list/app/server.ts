import { createServer } from "node:http";
import { handle } from "./handle.ts";

const port = Number(process.env["PORT"] ?? 3000);

createServer(async (request, response) => {
  const page = handle(new Request(new URL(request.url ?? "/", "http://local")));
  response.writeHead(page.status, Object.fromEntries(page.headers));
  response.end(await page.text());
}).listen(port, "127.0.0.1", () => {
  console.log(`Open http://localhost:${port}`);
});
