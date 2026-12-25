'use strict';
// The hub's door, for a Node app: copied into the app as it is (its only owner is the hub's repository, door/).
//   const door = require('./hub-door')({ app: 'cook', key: process.env.HUB_PUBLIC_KEY });
//   POST <base>/hub, a form with « ticket »:  const t = door(ticket);  t ? the app's usual session : its login page
// No key: every ticket is refused, so the app is as before.
const crypto = require('crypto');

module.exports = function hubDoor({ app, key }) {
  const used = new Map();   // ticket id → its end: a ticket opens once
  const publicKey = key ? crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }) : null;
  return function check(ticket) {
    if (!publicKey) return null;
    const [text, signature, more] = String(ticket || '').split('.');
    if (!text || !signature || more !== undefined || ticket.length > 1024) return null;
    if (!crypto.verify(null, Buffer.from(text), publicKey, Buffer.from(signature, 'base64url'))) return null;
    const t = JSON.parse(Buffer.from(text, 'base64url'));
    const now = Date.now() / 1000;
    for (const [id, end] of used) if (end < now) used.delete(id);
    // 30 seconds; 10 more for clocks that do not agree
    if (t.v !== 1 || t.app !== app || now > t.exp + 10 || now < t.iat - 10 || used.has(t.id)) return null;
    used.set(t.id, t.exp + 10);
    return t;
  };
};
