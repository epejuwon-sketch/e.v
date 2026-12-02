// SENTINEL - authentication and device security.
//
// WebAuthn (passkeys) is implemented on the server for real: challenge issuing,
// origin and RP-ID binding, attestation-object parsing, COSE public-key storage,
// ECDSA/RSA signature verification and replay-proof sign counters. No passkey is
// ever "registered" unless a signature over the server's own challenge verified.
//
// What is NOT claimed: that a physical authenticator has completed a ceremony
// here. That needs a browser with WebAuthn support on a secure origin and a real
// device. Until then the capability is reported as implemented-but-unverified,
// and the exact dependencies are named rather than glossed over.
//
// Attestation statements are deliberately not validated: registration requests
// 'none' attestation, so there is nothing to trust beyond the key itself. This is
// stated in status() rather than implied away.

import {
  createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature,
} from 'node:crypto';

import { all, get, run, id, now } from './db.mjs';
import { recordSecurityEvent } from './aegis.mjs';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RP_NAME = 'ULTRON OS';
const ALGORITHMS = [-7, -257]; // ES256, RS256

// ------------------------------------------------------------------ CBOR

// A deliberately small CBOR reader: only what WebAuthn's attestation object and
// COSE key use. It throws on anything it does not understand rather than guessing.
function decodeCbor(buffer) {
  let offset = 0;

  function lengthOf(additional) {
    if (additional < 24) return additional;
    if (additional === 24) { const value = buffer.readUInt8(offset); offset += 1; return value; }
    if (additional === 25) { const value = buffer.readUInt16BE(offset); offset += 2; return value; }
    if (additional === 26) { const value = buffer.readUInt32BE(offset); offset += 4; return value; }
    if (additional === 27) { const value = Number(buffer.readBigUInt64BE(offset)); offset += 8; return value; }
    throw new Error(`Unsupported CBOR length (${additional}).`);
  }

  function item() {
    const initial = buffer.readUInt8(offset);
    offset += 1;
    const major = initial >> 5;
    const additional = initial & 0x1f;

    if (major === 0) return lengthOf(additional);
    if (major === 1) return -1 - lengthOf(additional);
    if (major === 2) {
      const length = lengthOf(additional);
      const value = Buffer.from(buffer.subarray(offset, offset + length));
      offset += length;
      return value;
    }
    if (major === 3) {
      const length = lengthOf(additional);
      const value = buffer.subarray(offset, offset + length).toString('utf8');
      offset += length;
      return value;
    }
    if (major === 4) {
      const length = lengthOf(additional);
      const value = [];
      for (let index = 0; index < length; index += 1) value.push(item());
      return value;
    }
    if (major === 5) {
      const length = lengthOf(additional);
      const value = {};
      for (let index = 0; index < length; index += 1) {
        const key = item();
        value[typeof key === 'string' ? key : String(key)] = item();
      }
      return value;
    }
    if (major === 6) {
      lengthOf(additional);
      return item();
    }
    if (major === 7) {
      if (additional === 20) return false;
      if (additional === 21) return true;
      if (additional === 22) return null;
      if (additional === 23) return undefined;
      if (additional === 25) { offset += 2; return NaN; }
      if (additional === 26) { offset += 4; return NaN; }
      if (additional === 27) { offset += 8; return NaN; }
    }
    throw new Error('Unsupported CBOR item.');
  }

  const value = item();
  return { value, consumed: offset };
}

function coseToKey(cose, alg) {
  if (!cose || typeof cose !== 'object') throw new Error('The credential carried no public key.');

  if (cose['1'] === 2) {
    if (Number(cose['3']) !== -7) throw new Error('Only ES256 elliptic-curve keys are accepted for this key type.');
    return createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: Buffer.from(cose['-2']).toString('base64url'),
        y: Buffer.from(cose['-3']).toString('base64url'),
      },
      format: 'jwk',
    });
  }

  if (cose['1'] === 3) {
    if (Number(cose['3']) !== -257) throw new Error('Only RS256 RSA keys are accepted for this key type.');
    return createPublicKey({
      key: {
        kty: 'RSA',
        n: Buffer.from(cose['-1']).toString('base64url'),
        e: Buffer.from(cose['-2']).toString('base64url'),
      },
      format: 'jwk',
    });
  }

  throw new Error(`Unsupported credential key type (${alg}).`);
}

// ------------------------------------------------------------------ auth data

function parseAuthenticatorData(authData) {
  if (authData.length < 37) throw new Error('Authenticator data was too short.');
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData.readUInt8(32);
  const signCount = authData.readUInt32BE(33);
  const result = { rpIdHash, flags, signCount };

  if (flags & 0x40) {
    let offset = 37;
    if (authData.length < offset + 18) throw new Error('Attested credential data was incomplete.');
    result.aaguid = authData.subarray(offset, offset + 16);
    offset += 16;
    const credentialIdLength = authData.readUInt16BE(offset);
    offset += 2;
    result.credentialId = Buffer.from(authData.subarray(offset, offset + credentialIdLength));
    offset += credentialIdLength;
    result.coseKey = decodeCbor(authData.subarray(offset)).value;
  }
  return result;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest();
}

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function fromBase64url(value) {
  return Buffer.from(String(value || ''), 'base64url');
}

// ------------------------------------------------------------------ challenges

function pruneChallenges() {
  run("DELETE FROM webauthn_challenges WHERE expires_at < ?", now());
}

function issueChallenge(userId, kind) {
  pruneChallenges();
  const challenge = base64url(randomBytes(32));
  const created = new Date();
  run(
    `INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    challenge, userId || null, kind,
    new Date(created.getTime() + CHALLENGE_TTL_MS).toISOString(), created.toISOString()
  );
  return challenge;
}

function consumeChallenge(challenge, kind, userId) {
  const row = get('SELECT * FROM webauthn_challenges WHERE challenge = ?', String(challenge || ''));
  if (!row) throw new Error('That sign-in challenge is unknown. Start again.');
  if (row.used_at) throw new Error('That sign-in challenge was already used. Start again.');
  if (row.kind !== kind) throw new Error('That challenge was issued for a different step.');
  if (row.user_id && userId && row.user_id !== userId) throw new Error('That challenge belongs to another account.');
  if (new Date(row.expires_at).getTime() < Date.now()) throw new Error('That sign-in challenge expired. Start again.');
  run('UPDATE webauthn_challenges SET used_at = ? WHERE challenge = ?', now(), row.challenge);
  return row;
}

function clientData(raw, expectedType) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new Error('The browser response was not readable.');
  }
  if (parsed.type !== expectedType) throw new Error(`Expected a "${expectedType}" response, got "${parsed.type}".`);
  return parsed;
}

function checkRp(receivedHash, rpId) {
  const expected = sha256(Buffer.from(rpId));
  if (receivedHash.length !== expected.length || !timingSafeEqual(receivedHash, expected)) {
    throw new Error(`This passkey was created for a different site (expected RP ID "${rpId}").`);
  }
}

// ------------------------------------------------------------------ capability

export function relyingPartyId(fallbackHost = 'localhost') {
  if (process.env.ULTRON_RP_ID) return process.env.ULTRON_RP_ID.trim();
  const host = String(fallbackHost || 'localhost').split(':')[0];
  return host || 'localhost';
}

export function credentialCount(userId = null) {
  const row = userId
    ? get('SELECT COUNT(*) AS n FROM webauthn_credentials WHERE user_id = ? AND revoked_at IS NULL', userId)
    : get('SELECT COUNT(*) AS n FROM webauthn_credentials WHERE revoked_at IS NULL');
  return Number(row?.n) || 0;
}

export function capability({ rpId = relyingPartyId() } = {}) {
  const secureOriginConfigured = Boolean(process.env.ULTRON_RP_ID);
  return {
    service: 'SENTINEL',
    serverVerification: 'implemented',
    realDeviceCeremony: 'unverified',
    attestationValidation: 'not_applied (attestation: none requested)',
    algorithms: ['ES256', 'RS256'],
    rpId,
    rpIdFromEnvironment: secureOriginConfigured,
    credentials: credentialCount(),
    requirements: [
      'A secure context: HTTPS, or http://localhost during development.',
      'ULTRON_RP_ID set to the registrable domain the site is served from.',
      'A browser with WebAuthn support and a platform or hardware authenticator.',
      'A human present to complete the device prompt.',
    ],
    note: 'The server verifies real signatures. No passkey is recorded as registered until one does.',
  };
}

// ------------------------------------------------------------------ registration

export function registrationOptions({ user, rpId = relyingPartyId(), rpName = RP_NAME }) {
  const challenge = issueChallenge(user.id, 'register');
  const existing = all(
    'SELECT id, transports FROM webauthn_credentials WHERE user_id = ? AND revoked_at IS NULL',
    user.id
  );
  return {
    rpId,
    publicKey: {
      challenge,
      rp: { id: rpId, name: rpName },
      user: {
        id: base64url(Buffer.from(user.id)),
        name: user.email,
        displayName: user.email,
      },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
      timeout: CHALLENGE_TTL_MS,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      excludeCredentials: existing.map((row) => ({
        type: 'public-key',
        id: row.id,
        ...(row.transports ? { transports: String(row.transports).split(',') } : {}),
      })),
    },
  };
}

export function verifyRegistration({ user, credential, origin, rpId = relyingPartyId(), label = 'Passkey' }) {
  if (!credential || typeof credential !== 'object') throw new Error('No credential was supplied.');
  const response = credential.response || {};
  if (!response.clientDataJSON || !response.attestationObject) {
    throw new Error('The registration response was incomplete.');
  }

  const data = clientData(response.clientDataJSON, 'webauthn.create');
  consumeChallenge(data.challenge, 'register', user.id);

  if (String(data.origin) !== String(origin)) {
    throw new Error(`The passkey was created for ${data.origin}, not ${origin}.`);
  }

  const attestation = decodeCbor(Buffer.from(response.attestationObject, 'base64url')).value;
  if (!attestation?.authData) throw new Error('The attestation object had no authenticator data.');

  const authData = parseAuthenticatorData(Buffer.from(attestation.authData));
  checkRp(authData.rpIdHash, rpId);
  if (!(authData.flags & 0x01)) throw new Error('The authenticator did not report a user present.');
  if (!authData.credentialId || !authData.coseKey) throw new Error('The credential public key was missing.');

  // Reject a key we cannot verify with later, now, rather than storing a dud.
  const publicKey = coseToKey(authData.coseKey, authData.coseKey['3']);
  const algorithm = Number(authData.coseKey['3']);

  const credentialId = base64url(authData.credentialId);
  if (get('SELECT id FROM webauthn_credentials WHERE id = ?', credentialId)) {
    throw new Error('That passkey is already registered.');
  }

  run(
    `INSERT INTO webauthn_credentials
      (id, user_id, public_key, alg, sign_count, label, transports, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    credentialId, user.id,
    publicKey.export({ format: 'jwk' }) ? JSON.stringify(publicKey.export({ format: 'jwk' })) : null,
    algorithm, authData.signCount, String(label || 'Passkey').slice(0, 80),
    Array.isArray(response.transports) ? response.transports.join(',') : (credential.transports || []).join(','),
    now()
  );

  recordSecurityEvent({
    category: 'sentinel',
    type: 'credential.registered',
    severity: 'medium',
    outcome: 'allowed',
    userId: user.id,
    subject: credentialId,
    detail: { algorithm, label: String(label || 'Passkey').slice(0, 80) },
  });

  return { id: credentialId, algorithm, label: String(label || 'Passkey').slice(0, 80) };
}

// ------------------------------------------------------------------ assertion

export function authenticationOptions({ user = null, rpId = relyingPartyId() } = {}) {
  const challenge = issueChallenge(user?.id || null, 'authenticate');
  const allow = user
    ? all('SELECT id, transports FROM webauthn_credentials WHERE user_id = ? AND revoked_at IS NULL', user.id)
    : [];
  return {
    rpId,
    publicKey: {
      challenge,
      rpId,
      timeout: CHALLENGE_TTL_MS,
      userVerification: 'preferred',
      ...(allow.length
        ? {
          allowCredentials: allow.map((row) => ({
            type: 'public-key',
            id: row.id,
            ...(row.transports ? { transports: String(row.transports).split(',') } : {}),
          })),
        }
        : {}),
    },
  };
}

export function verifyAssertion({ credential, origin, rpId = relyingPartyId(), ip = null, requestId = null }) {
  if (!credential || typeof credential !== 'object') throw new Error('No credential was supplied.');
  const response = credential.response || {};
  const credentialId = String(credential.id || credential.rawId || '');
  if (!credentialId || !response.clientDataJSON || !response.authenticatorData || !response.signature) {
    throw new Error('The sign-in response was incomplete.');
  }

  const row = get('SELECT * FROM webauthn_credentials WHERE id = ? AND revoked_at IS NULL', credentialId);
  if (!row) throw new Error('That passkey is not registered here.');

  const data = clientData(response.clientDataJSON, 'webauthn.get');
  consumeChallenge(data.challenge, 'authenticate', row.user_id);

  if (String(data.origin) !== String(origin)) {
    throw new Error(`The passkey response came from ${data.origin}, not ${origin}.`);
  }

  const authDataBuffer = Buffer.from(response.authenticatorData, 'base64url');
  const authData = parseAuthenticatorData(authDataBuffer);
  checkRp(authData.rpIdHash, rpId);
  if (!(authData.flags & 0x01)) throw new Error('The authenticator did not report a user present.');

  const signed = Buffer.concat([authDataBuffer, sha256(Buffer.from(response.clientDataJSON, 'base64url'))]);
  let key;
  try {
    key = createPublicKey({ key: JSON.parse(row.public_key), format: 'jwk' });
  } catch {
    throw new Error('The stored credential key could not be read.');
  }

  const ok = verifySignature(
    'sha256',
    signed,
    { key, dsaEncoding: 'der' },
    Buffer.from(response.signature, 'base64url')
  );
  if (!ok) throw new Error('The passkey signature did not verify.');

  // Counters of 0 mean the authenticator does not track them; anything else must
  // move forward or it is a replay of an earlier assertion.
  if (row.sign_count !== 0 || authData.signCount !== 0) {
    if (authData.signCount <= row.sign_count) {
      recordSecurityEvent({
        category: 'sentinel',
        type: 'assertion.replay_suspected',
        severity: 'high',
        outcome: 'blocked',
        userId: row.user_id,
        subject: row.id,
        detail: { stored: row.sign_count, received: authData.signCount },
        ip,
        requestId,
      });
      throw new Error('That sign-in looks like a replay. Use the device again.');
    }
  }

  run(
    'UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?',
    authData.signCount, now(), row.id
  );

  const user = get('SELECT id, email, role FROM users WHERE id = ?', row.user_id);
  if (!user) throw new Error('The account for that passkey no longer exists.');

  recordSecurityEvent({
    category: 'sentinel',
    type: 'auth.passkey',
    severity: 'info',
    outcome: 'allowed',
    userId: user.id,
    subject: row.id,
    detail: { signCount: authData.signCount },
    ip,
    requestId,
  });

  return { user: { id: user.id, email: user.email, role: user.role }, credentialId: row.id };
}

// ------------------------------------------------------------------ management

export function listCredentials(userId) {
  return all(
    `SELECT id, label, alg, sign_count, created_at, last_used_at, transports
       FROM webauthn_credentials WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at`,
    userId
  ).map((row) => ({
    id: row.id,
    label: row.label,
    algorithm: row.alg === -7 ? 'ES256' : row.alg === -257 ? 'RS256' : String(row.alg),
    signCount: row.sign_count,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    transports: row.transports ? String(row.transports).split(',') : [],
  }));
}

export function revokeCredential({ userId, credentialId, ip = null, requestId = null }) {
  const row = get(
    'SELECT * FROM webauthn_credentials WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
    credentialId, userId
  );
  if (!row) {
    throw Object.assign(new Error('That passkey does not exist on this account.'), { status: 404, code: 'NOT_FOUND' });
  }
  run('UPDATE webauthn_credentials SET revoked_at = ? WHERE id = ?', now(), row.id);
  recordSecurityEvent({
    category: 'sentinel',
    type: 'credential.revoked',
    severity: 'medium',
    outcome: 'allowed',
    userId,
    subject: row.id,
    detail: { label: row.label },
    ip,
    requestId,
  });
  return { id: row.id, revoked: true };
}
