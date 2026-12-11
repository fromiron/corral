const credentialName =
  /(?:^|\/)(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|[^/]*\.(?:pem|key|p12|pfx|jks|keystore|crt|cer|der|gpg|asc|kdbx))$/i;

export function isSecretName(path: string): boolean {
  return credentialName.test(path);
}
