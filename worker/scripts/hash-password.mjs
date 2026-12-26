// Usage: node scripts/hash-password.mjs 'MyPassword123'
// Prints a PBKDF2 hash in the same format the Worker verifies (passwords.ts).
import { pbkdf2Sync, randomBytes } from 'node:crypto';

const password = process.argv[2];
if (!password) {
  console.error("usage: node scripts/hash-password.mjs '<password>'");
  process.exit(1);
}
const iterations = 100000;
const salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
console.log(`pbkdf2$${iterations}$${salt.toString('base64')}$${hash.toString('base64')}`);
