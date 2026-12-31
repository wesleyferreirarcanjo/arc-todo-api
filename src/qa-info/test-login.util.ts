import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { appError } from '../errors/app-errors';

export type EncryptedLogin = { cipher: Buffer; iv: Buffer; tag: Buffer };

const ALGORITHM = 'aes-256-gcm';
const OPTIONS = { authTagLength: 16 };

/** `key` is TEST_LOGIN_KEY: 32 bytes in base64. */
function keyBytes(key: string | undefined): Buffer {
  const bytes = Buffer.from(key ?? '', 'base64');
  if (bytes.length !== 32) {
    throw appError('QA_LOGIN_KEY_MISSING');
  }
  return bytes;
}

export function encryptLogin(
  password: string,
  key: string | undefined,
): EncryptedLogin {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, keyBytes(key), iv, OPTIONS);
  const body = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return { cipher: body, iv, tag: cipher.getAuthTag() };
}

export function decryptLogin(
  row: EncryptedLogin,
  key: string | undefined,
): string {
  const bytes = keyBytes(key);
  try {
    const decipher = createDecipheriv(ALGORITHM, bytes, row.iv, OPTIONS);
    decipher.setAuthTag(row.tag);
    return Buffer.concat([
      decipher.update(row.cipher),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw appError('QA_LOGIN_UNREADABLE');
  }
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const key = randomBytes(32).toString('base64');
  const first = encryptLogin('fictional pässword', key);
  const second = encryptLogin('fictional pässword', key);
  assert.equal(decryptLogin(first, key), 'fictional pässword');
  assert.ok(!first.cipher.equals(second.cipher), 'two saves must differ');
  assert.equal(first.iv.length, 12);
  const changed = Buffer.from(first.tag);
  changed[0] ^= 1;
  const code = (value: string) => (error: unknown) =>
    (error as { appCode?: string }).appCode === value;
  assert.throws(
    () => decryptLogin({ ...first, tag: changed }, key),
    code('ERR-ARC-QA-10'),
  );
  assert.throws(
    () => decryptLogin({ ...first, tag: first.tag.subarray(0, 4) }, key),
    code('ERR-ARC-QA-10'),
  );
  for (const missing of [undefined, '', 'short']) {
    assert.throws(() => encryptLogin('x', missing), code('ERR-ARC-QA-06'));
    assert.throws(() => decryptLogin(first, missing), code('ERR-ARC-QA-06'));
  }
  console.log('test-login.util ok');
}
