import { Buffer } from 'node:buffer';
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { expect, it } from 'vitest';
import { encryptLoginPassword } from '../encrypt-login-password.server';

it('encrypts a maximum Unicode password with the gateway v2 RSA-OAEP/AES-GCM contract', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const credentials = { username: 'ASTER', password: '😀'.repeat(128) };
  const capability = {
    enabled: true,
    kid: 'test-key',
    public_key: publicKey.export({ type: 'spki', format: 'pem' }),
  };
  const encrypted = encryptLoginPassword(capability, credentials);
  expect(encrypted).toMatchObject({
    ok: true,
    data: { username: 'ASTER', encryption_key_id: 'test-key' },
  });
  if (!encrypted.ok) throw new Error('Encryption failed');
  expect(encrypted.data).not.toHaveProperty('password');
  const value = encrypted.data.password_encrypted;
  if (typeof value !== 'string') throw new Error('Missing ciphertext');
  const [version, wrapped, nonce, ciphertext] = value.split('.');
  expect(version).toBe('v2');
  const key = privateDecrypt(
    {
      key: privateKey,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
      oaepLabel: Buffer.from('password-v2'),
    },
    Buffer.from(wrapped, 'base64'),
  );
  const data = Buffer.from(ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64'));
  decipher.setAAD(Buffer.from('password-v2:test-key'));
  decipher.setAuthTag(data.subarray(-16));
  expect(
    Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString('utf8'),
  ).toBe(credentials.password);
  expect(encryptLoginPassword(capability, credentials)).not.toEqual(encrypted);
});
