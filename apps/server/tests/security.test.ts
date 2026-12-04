import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret, hashPassword, verifyPassword } from '../src/security/crypto.js';
import { hasPermission, canAccessEnvironment } from '../src/security/rbac.js';

describe('credential vault (AES-256-GCM)', () => {
  it('seals and opens a secret', () => {
    const sealed = sealSecret('super-secret-token');
    expect(openSecret(sealed)).toBe('super-secret-token');
  });

  it('produces different ciphertext each time (random IV)', () => {
    const a = sealSecret('same');
    const b = sealSecret('same');
    expect(Buffer.compare(a.ciphertext, b.ciphertext)).not.toBe(0);
  });

  it('fails to open with tampered tag', () => {
    const sealed = sealSecret('x');
    const tampered = { ...sealed, authTag: Buffer.from(sealed.authTag) };
    tampered.authTag[0] = (tampered.authTag[0]! ^ 0xff) & 0xff;
    expect(() => openSecret(tampered)).toThrow();
  });
});

describe('password hashing', () => {
  it('verifies correct password and rejects wrong one', () => {
    const hash = hashPassword('correct horse battery staple');
    expect(verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(verifyPassword('wrong', hash)).toBe(false);
  });
});

describe('RBAC', () => {
  it('viewers cannot write workflows', () => {
    expect(hasPermission('viewer', 'workflow:write')).toBe(false);
    expect(hasPermission('viewer', 'workflow:read')).toBe(true);
  });

  it('engineers can write workflows but not approve', () => {
    expect(hasPermission('engineer', 'workflow:write')).toBe(true);
    expect(hasPermission('engineer', 'execution:approve')).toBe(false);
    expect(hasPermission('approver', 'execution:approve')).toBe(true);
  });

  it('admins have all listed permissions', () => {
    expect(hasPermission('admin', 'audit:read')).toBe(true);
    expect(hasPermission('admin', 'security:write')).toBe(true);
  });

  it('restricts prod to admin/architect', () => {
    expect(canAccessEnvironment('engineer', 'prod')).toBe(false);
    expect(canAccessEnvironment('admin', 'prod')).toBe(true);
    expect(canAccessEnvironment('architect', 'prod')).toBe(true);
    expect(canAccessEnvironment('engineer', 'qa')).toBe(true);
  });
});
