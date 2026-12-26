import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme, loadTheme, saveTheme, THEME_STORAGE_KEY } from '../src/lib/themePreference.js';
import { passwordStrength } from '../src/lib/passwordStrength.js';

test('theme defaults to light, persists dark across reload and switches back', () => {
  const data = new Map();
  const storage={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};
  const root={dataset:{}};
  assert.equal(loadTheme(storage),'light');
  saveTheme('dark',storage); applyTheme(loadTheme(storage),root);
  assert.equal(data.get(THEME_STORAGE_KEY),'dark');
  assert.equal(root.dataset.theme,'dark');
  saveTheme('light',storage); applyTheme(loadTheme(storage),root);
  assert.equal(root.dataset.theme,'light');
  data.set(THEME_STORAGE_KEY,'unsupported');
  assert.equal(loadTheme(storage),'light');
  assert.equal(loadTheme({getItem(){throw new Error('blocked')}}),'light');
  assert.doesNotThrow(()=>saveTheme('dark',{setItem(){throw new Error('blocked')}}));
});

test('signup password screening never treats length alone as strength',()=>{
  const context={name:'Ajay Kumar',email:'fanaccount@example.test'};
  assert.equal(passwordStrength('').level,0);
  for(const value of ['short','Q7m!3Kp','12345678','password','aaaaaaaa','Password123456789!','aaaaaaaaaaaaaaaaaaaa','12345678901234567890',
    'pa$$word123456789!','Ajay1234567890123','fanaccount123456!','qwertyuiopasdfghjkl',
    'abcdabcdabcdabcd!','a'.repeat(80)]) {
    assert.equal(passwordStrength(value,context).accepted,false,value);
    assert.ok(passwordStrength(value,context).level<3,value);
  }
  const exactEight = passwordStrength('Q7m!3Kp2',context);
  assert.equal(exactEight.accepted,true);
  assert.equal(exactEight.level,3);
  assert.equal(exactEight.label,'Meets requirements');
  assert.equal(passwordStrength('Maple-river-dusk-orbit',context).accepted,true);
});
