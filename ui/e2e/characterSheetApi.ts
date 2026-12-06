import express from "express";
import { createServer } from "node:http";
import { registerNodeTemplateRoutes } from "../../routes/nodeTemplates";

/** Real template routes, with no generation/auth routes at all. Used only by the Chrome fixture. */
export async function startCharacterSheetApi() {
  const app = express();
  app.use(express.json());
  registerNodeTemplateRoutes(app);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Template fixture needs a TCP port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
