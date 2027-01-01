#!/usr/bin/env node
/** Print a new AUTH_JWT_PRIVATE_KEY. Replacing the live key signs everybody out. */
import { randomBytes, webcrypto } from 'node:crypto';
const { privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await webcrypto.subtle.exportKey('jwk', privateKey);
console.log(JSON.stringify({ kty, crv, x, y, d, alg: 'ES256', kid: randomBytes(8).toString('hex') }));
