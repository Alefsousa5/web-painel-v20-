'use strict';
/**
 * Autenticação: hash de senha com scrypt (stdlib do Node) + tokens de sessão.
 */
const crypto = require('node:crypto');

/** Gera "salt:hash" (hex). */
function hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${h}`;
}

/** Verificação com comparação em tempo constante. */
function verify(password, stored) {
  try {
    const [salt, h] = String(stored).split(':');
    const calc = crypto.scryptSync(String(password), salt, 32);
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), calc);
  } catch {
    return false;
  }
}

/** Token de sessão aleatório (64 hex). */
function newToken() {
  return crypto.randomBytes(32).toString('hex');;
}

module.exports = { hash, verify, newToken };
