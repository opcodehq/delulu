import {
  metadataCorsOptionsRequestHandler,
  protectedResourceHandler,
} from "mcp-handler";

import { apiUrl, resource } from "../../../mcp/config";

const handler = protectedResourceHandler({
  authServerUrls: [apiUrl],
  resourceUrl: resource,
});
const corsHandler = metadataCorsOptionsRequestHandler();

export { corsHandler as OPTIONS, handler as GET };
