# Optional HTTPS document exchange · 0.1 draft

A client can open or save a document at an explicitly supplied HTTPS URL.
The representation is the same self-contained UTF-8 JSON used on disk.
Static hosts need only support GET. Document identity and version pins are
independent of location. Embedded URLs and source links never initiate I/O.

| Operation | Request | Response |
| --- | --- | --- |
| Open | GET with Accept application/json | 200, document, optional strong ETag |
| Create | PUT application/json with If-None-Match `*` | 201 and optional strong ETag |
| Update | PUT application/json with If-Match set to the last strong ETag | 200 or 204 and optional new strong ETag |

A writable endpoint stores the supplied document unchanged. If the server
omits a strong ETag the client must read a revision before updating or save
to a new URL. On 412 the client retains its local copy and requests explicit
reconciliation. It must never retry unconditionally. Use distinct immutable
URLs for published rule revisions. A character can be mutable at a stable URL.

The [reference client](src/http.mjs) exposes `exchange(url, options)` and
accepts an injected request implementation. A server can require authentication.
Host discovery, permissions, synchronisation, server implementation and live
collaboration are beyond this document profile. Browser clients require the
host to allow the appropriate origin, methods and conditional headers, and
to expose ETag when used cross-origin.
