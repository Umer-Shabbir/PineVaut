// Frontend-only demo stand-in for the one-time temporary password a real
// member-creation/reset backend call would return (no backend is wired up yet).
const CHARSET =
  'ABCDEFGHJKLMNPQRSTUVWXYZ' + // uppercase, excluding ambiguous O and I
  'abcdefghijkmnopqrstuvwxyz' + // lowercase, excluding ambiguous l
  '23456789'; // digits, excluding ambiguous 0 and 1

export function generateTempPassword(length = 14): string {
  const randomValues = new Uint32Array(length);
  crypto.getRandomValues(randomValues);

  let password = '';
  for (let i = 0; i < length; i++) {
    password += CHARSET[randomValues[i] % CHARSET.length];
  }
  return password;
}
