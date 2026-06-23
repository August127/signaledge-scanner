import crypto from "node:crypto";

const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const privateDerBase64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const publicJwk = publicKey.export({ format: "jwk" });

console.log("Set this Render environment variable:");
console.log(`EVIDENCE_PRIVATE_KEY_B64=${privateDerBase64}`);
console.log("");
console.log("Public key fingerprint:");
console.log(crypto.createHash("sha256").update(publicKey.export({ format: "der", type: "spki" })).digest("base64url").slice(0, 24));
console.log("");
console.log("Public JWK:");
console.log(JSON.stringify(publicJwk, null, 2));
