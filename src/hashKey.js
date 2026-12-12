'use strict';
// Usage: npm run hash-key -- <key>        (or with no key: makes a new random key and its hash)
const crypto = require('crypto');
const key = process.argv[2] || crypto.randomBytes(32).toString('base64url');
console.log(`key:  ${key}`);
console.log(`hash: ${crypto.createHash('sha256').update(key).digest('hex')}`);
