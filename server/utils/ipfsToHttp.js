export default function ipfsToHttp(ipfsUrl, gateway = "https://ipfs.io/ipfs/") {
  // Validate input types
  if (typeof ipfsUrl !== "string" || ipfsUrl.length === 0) {
    return null;
  }

  // Accept both ipfs:// and raw CID inputs
  let cid = null;
  if (ipfsUrl.startsWith("ipfs://")) {
    cid = ipfsUrl.slice("ipfs://".length);
  } else if (/^[A-Za-z0-9]+$/.test(ipfsUrl)) {
    cid = ipfsUrl; // treat as bare CID
  } else {
    return null;
  }

  if (typeof gateway !== "string" || gateway.length === 0) {
    gateway = "https://ipfs.io/ipfs/";
  }

  // Ensure single slash joining
  const base = gateway.endsWith("/") ? gateway : `${gateway}/`;
  return `${base}${cid}`;
}
