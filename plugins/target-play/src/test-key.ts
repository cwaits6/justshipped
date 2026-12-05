// SPDX-License-Identifier: Apache-2.0

/**
 * For tests: a throwaway RSA key pair and a service account key file holding its private half,
 * shaped like the JSON key file Google Cloud gives out. No real key is ever needed.
 */
export async function testServiceAccount(): Promise<{
  json: string;
  pem: string;
  publicKey: CryptoKey;
}> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let binary = "";
  for (const byte of der) binary += String.fromCharCode(byte);
  const lines = btoa(binary).match(/.{1,64}/g) ?? [];
  const pem = `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
  const json = JSON.stringify({
    type: "service_account",
    project_id: "pebble-releases",
    private_key_id: "0123456789abcdef0123456789abcdef01234567",
    private_key: pem,
    client_email: "publisher@pebble-releases.iam.gserviceaccount.com",
    client_id: "100000000000000000001",
    token_uri: "https://oauth2.googleapis.com/token",
  });
  return { json, pem, publicKey: pair.publicKey };
}
