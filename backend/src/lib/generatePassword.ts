// Server-side temp password generator for member creation / password reset
// (src/services/members.ts). Same charset as the frontend's demo stand-in
// (frontend/src/lib/generatePassword.ts) for a consistent look, generated with a CSPRNG here
// since this one is actually shown to an admin and set as a real credential.
import { randomInt } from 'node:crypto';

const CHARSET =
  'ABCDEFGHJKLMNPQRSTUVWXYZ' + // uppercase, excluding ambiguous O and I
  'abcdefghijkmnopqrstuvwxyz' + // lowercase, excluding ambiguous l
  '23456789'; // digits, excluding ambiguous 0 and 1

export function generateTempPassword(length = 14): string {
  let password = '';
  for (let i = 0; i < length; i++) {
    password += CHARSET[randomInt(0, CHARSET.length)];
  }
  return password;
}
