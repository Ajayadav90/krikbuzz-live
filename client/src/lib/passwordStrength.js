// Keep this policy identical to server/src/validators/passwordStrength.js.
// Both Render services deploy independently, so neither can import the other's files.
// This is a local screening policy, NOT a full compromised-password database.
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_BYTES = 72; // Existing bcrypt limit.

const COMMON = new Set([
  'password', 'passwords', 'passphrase', 'passw0rd', 'passwd', 'mypassword',
  'mysecretpassword', 'secretpassword', 'testpassword', 'validpassword',
  'strongpassword', 'defaultpassword', 'newpassword', 'changeme', 'letmein',
  'welcome', 'welcomehome', 'admin', 'administrator', 'user', 'username',
  'login', 'signin', 'guest', 'default', 'secret', 'secretcode', 'test',
  'iloveyou', 'loveyou', 'iloveyouforever', 'monkey', 'dragon', 'princess',
  'sunshine', 'football', 'baseball', 'basketball', 'cricket', 'krikbuzz',
  'krikbuzzlive', 'cricbuzz', 'india', 'indiaindia', 'hyderabad', 'mumbai',
  'qwerty', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'abc', 'abcdef',
  'qwertyuiopasdfghjklzxcvbnm', 'qwertyuiopasdfghjkl', 'qwertyasdf',
  'qwerty123', 'abc123', 'trustnoone', 'correcthorsebatterystaple',
  'thisisapassword', 'passwordispassword', 'nothing', 'helloworld',
  'abcdefghijklmnopqrstuvwxyz',
]);
const ORDERED = ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnm', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const LEET = { '0':'o', '1':'i', '3':'e', '4':'a', '5':'s', '7':'t', '@':'a', '$':'s', '!':'i' };
const compact = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const trimDigits = value => value.replace(/^\p{N}+|\p{N}+$/gu, '');

function repeated(value) {
  const chars = Array.from(value);
  if (chars.length < 4) return false;
  // Detect repeated characters and repeated blocks, even with a partial final block.
  for (let period = 1; period <= Math.floor(chars.length / 2); period++) {
    if (chars.every((char, i) => char === chars[i % period])) return true;
  }
  return false;
}

function sequential(value) {
  if (value.length < 5) return false;
  return ORDERED.some(sequence => [sequence, Array.from(sequence).reverse().join('')].some(order =>
    order.repeat(Math.ceil(value.length / order.length) + 1).includes(value)
  ));
}

function knownPattern(value, identity) {
  if (!value) return false;
  return [value, trimDigits(value)].some(candidate => candidate &&
    (COMMON.has(candidate) || identity.has(candidate) || repeated(candidate) || sequential(candidate))
  );
}

export function passwordStrength(password, { name = '', email = '' } = {}) {
  const value = typeof password === 'string' ? password : '';
  const result = (level, label, message) => ({ level, label, message, accepted: level >= 3 });
  if (!value) return result(0, 'Enter a password', 'Use at least 8 characters.');
  // Bound work before running Unicode normalization and pattern screening.
  if (new TextEncoder().encode(value).length > MAX_PASSWORD_BYTES) {
    return result(1, 'Too long', 'Password must not exceed 72 bytes.');
  }
  const normalized = value.normalize('NFKC').toLowerCase();
  const key = compact(value);
  const decodeLeet = text => compact(text.replace(/[013457@$!]/g, char => LEET[char]));
  const leetKey = decodeLeet(normalized);
  const decoratedKey = decodeLeet(normalized.replace(/^[\p{N}\p{P}\p{S}\s]+|[\p{N}\p{P}\p{S}\s]+$/gu, ''));
  const localPart = typeof email === 'string' ? email.split('@')[0] : '';
  const names = typeof name === 'string' ? [name, ...name.split(/\s+/)] : [];
  const identity = new Set([...names, localPart].map(compact).filter(part => part.length >= 3));
  // Check the whole password (including common decorated variants), not words
  // in otherwise unique passphrases. Do not alter what gets hashed.
  if (!normalized.trim() || repeated(normalized) || knownPattern(key, identity) || knownPattern(leetKey, identity) || knownPattern(decoratedKey, identity)) {
    return result(1, 'Weak password', 'Avoid common passwords, repeats, sequences and your account name.');
  }
  if (Array.from(value).length < MIN_PASSWORD_LENGTH) {
    return result(2, 'Too short', 'Use at least 8 characters.');
  }
  return result(3, 'Meets requirements', 'Use a unique password; longer passwords are recommended.');
}
