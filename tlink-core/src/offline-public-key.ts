/**
 * RSA public key baked into the app at build time so offline activation codes
 * can be verified on machines that cannot reach the license server
 * (firewalled, air-gapped, proxy-blocked, etc.).
 *
 * Source of truth: the license server's `data/offline-keys/offline-public.pem`.
 * Regenerate this constant whenever the server's keypair is rotated:
 *
 *   curl http://your-license-server:4000/api/licenses/public-key \
 *     > tlink-core/src/offline-public-key.pem
 *   # then paste the PEM contents between the back-ticks below.
 *
 * The matching private key stays on the server and must NEVER be shipped.
 */
export const OFFLINE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6D39Zwt8w56+xgE7q7f0
7U+himiDAemBGNRWSAXlnvfbV3qbkiRKvMFz8ap9btLeLwmZI0I5DIIjyTkcDvXg
o+RfLEft10ZCfUFha2ucZXwfHbeMpUi/MR06LeIGZ7e8xnctP1PWg6RMH1vGsAuk
JaJiTiGI7dzOLEnbFAMBIzsYksgIpv8WnQvil7YSjPdV1m3Zbfpqcpim62SbkHbu
nrmrdCjmo7rsfpeNV6fgAjx7pKuwfoZ/+aYU5MO9tvho2TOSlqo+/+LvxtIRSWji
/S1LWbsolsG9CH++5+bIOtS/4p3ZG6UupUwk8MfodNnsd/8XtRcniHeYxeoc8O3I
LwIDAQAB
-----END PUBLIC KEY-----
`
