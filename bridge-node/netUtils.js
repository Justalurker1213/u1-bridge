/**
 * Network utilities for request-origin classification.
 *
 * Used by requireLocal() to ensure settings changes, restarts, updates and
 * host-local actions only come from this computer directly (not through a
 * reverse proxy).
 */

const LOCAL_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]);

/**
 * Check whether a socket remote address is a loopback address.
 * Pure function — accepts the address string from req.socket.remoteAddress.
 *
 * @param {string|null|undefined} addr - remote address as reported by the socket
 * @returns {boolean} true if the request originated from this machine
 */
function isLocalAddress(addr) {
  if (!addr || typeof addr !== "string") return false;
  return LOCAL_ADDRESSES.has(addr.trim().toLowerCase());
}

/**
 * Classify an HTTP request as local (from this machine, direct) or remote.
 * A loopback connection carrying proxy forwarding headers arrived through a
 * local reverse proxy on behalf of a remote client and is treated as remote.
 *
 * @param {object} req - Express request (uses socket.remoteAddress + headers)
 * @returns {boolean} true only for direct loopback requests without proxy headers
 */
function isLocalRequest(req) {
  if (!req || !isLocalAddress(req.socket && req.socket.remoteAddress)) return false;
  const h = req.headers || {};
  return !(h["x-forwarded-for"] || h["forwarded"] || h["x-real-ip"]);
}

module.exports = { isLocalAddress, isLocalRequest };
