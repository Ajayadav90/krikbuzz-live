import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordStrength } from '../../src/validators/passwordStrength.js';
import { signupSchema, loginSchema } from '../../src/validators/authSchemas.js';
import { passwordStrength as clientStrength } from '../../../client/src/lib/passwordStrength.js';

test('server and client agree and reject predictable new passwords regardless of length', () => {
  const identity = { name:'Ajay Kumar', email:'fanaccount@example.test' };
  const weak = ['short','Q7m!3Kp','12345678','password','aaaaaaaa','123456789012345','Password123456789!','pa$$word123456789!',
    'AAAAAAAAAAAAAAA1!', 'abcdabcdabcdabcd', 'qwertyuiopasdfghjkl',
    'Ajay1234567890123','fanaccount123456789!','KrikbuzzLive12345!',' '.repeat(20),
    'a'.repeat(73),'🔐'.repeat(18),'correcthorsebatterystaple'];
  for (const password of weak) {
    const server = passwordStrength(password, identity);
    assert.deepEqual(server,clientStrength(password, identity));
    assert.equal(server.accepted,false,password);
    const parsed = signupSchema.safeParse({...identity,password});
    assert.equal(parsed.success,false,password);
    assert.ok(parsed.error.issues.some(issue => issue.path.includes('password')));
    assert.ok(parsed.error.issues.every(issue => !Object.hasOwn(issue, 'input')), 'no raw input in issues');
    // The literal word password also appears as the legitimate field name and in generic messages.
    if (password !== 'password') assert.ok(!JSON.stringify(parsed.error.issues).includes(password), 'no password echo');
  }
  for (const password of ['Q7m!3Kp2', 'Maple river dusk orbit', 'sixteenblueclouds', 'V7#kY2!pL9@qT4$m']) {
    assert.equal(passwordStrength(password,identity).accepted,true);
    assert.deepEqual(passwordStrength(password,identity),clientStrength(password,identity));
    assert.equal(signupSchema.safeParse({...identity,password}).success,true);
  }
  assert.equal(loginSchema.safeParse({ email:identity.email,password:'oldpass' }).success,true);
});
