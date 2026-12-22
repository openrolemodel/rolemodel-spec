// Optional transport. The resolver never requests a URL on its own.
import { decodeDocument, stringifyRolemodel } from "./documents.mjs";

export class RevisionConflict extends Error {}

export async function exchange(url, { document, etag, signal, request = fetch } = {}) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) {
    throw new Error("Expected an HTTPS document URL");
  }
  const headers = { Accept: "application/json" };
  const options = { headers, signal, redirect: "error", method: "GET" };
  if (document !== undefined) {
    if (etag && (etag.startsWith("W/") || etag === "*")) throw new Error("Expected a strong ETag");
    headers["Content-Type"] = "application/json";
    if (etag) headers["If-Match"] = etag;
    else headers["If-None-Match"] = "*";
    options.method = "PUT";
    options.body = stringifyRolemodel(document, "json");
  }
  const response = await request(endpoint, options);
  if (response.status === 412)
    throw new RevisionConflict("Revision changed. Retrieve and reconcile before saving.");
  if (!response.ok) throw new Error("Rolemodel request failed (" + response.status + ")");
  const doc = document ?? decodeDocument(await response.json());
  return { document: doc, etag: response.headers.get("etag") };
}
