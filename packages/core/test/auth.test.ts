import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlineAuth, offlineUuid, validateUsername, LauncherError } from '@qcl/core';

test('离线 UUID：格式固定且满足 UUID v3 规范', () => {
  const uuid = offlineUuid('Steve');
  // 与 Java  UUID.nameUUIDFromBytes("OfflinePlayer:Steve".getBytes(UTF_8)) 对比见 tests/e2e/launch.test.ts
  assert.equal(uuid, '5627dd98-e6be-3c21-b8a8-e92344183641');
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(offlineUuid('Steve'), offlineUuid('Steve'));
  assert.notEqual(offlineUuid('Steve'), offlineUuid('Alex'));
});

test('离线认证档案与用户名校验', () => {
  const auth = offlineAuth('  Steve  ');
  assert.equal(auth.username, 'Steve');
  assert.equal(auth.uuid, offlineUuid('Steve'));
  assert.equal(auth.accessToken, '0');
  assert.equal(auth.userType, 'legacy');

  assert.equal(validateUsername('Alex_99'), 'Alex_99');
  for (const bad of ['', 'a b', '名字', 'x'.repeat(17), 'name!']) {
    assert.throws(
      () => offlineAuth(bad),
      (err: unknown) => err instanceof LauncherError && err.code === 'AUTH_BAD_USERNAME',
    );
  }
});
