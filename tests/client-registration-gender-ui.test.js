const test=require('node:test');
const assert=require('node:assert/strict');
const {clientCodePage}=require('../src/presentation/clientCodeUx');
const {normalizeGender}=require('../src/services/crmV2ClientService');
test('WhatsApp registration offers only Female/Male with a required neutral placeholder',()=>{
 const select=clientCodePage().match(/<select id="gender" required>(.*?)<\/select>/)[1];
 const options=[...select.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map(m=>[m[1],m[2]]);
 assert.deepEqual(options,[['','Choose'],['female','Female'],['male','Male']]);
 assert.doesNotMatch(select,/selected/);
});
test('existing stored gender values retain their canonical backend compatibility',()=>{
 for(const value of ['non_binary','other','prefer_not_to_say'])assert.equal(normalizeGender(value,{required:true}),value);
});

test('native WhatsApp registration draft offers Female and Male with the existing payload', () => {
  const flow = require('../design/whatsapp-booking/registration.flow.json');
  const screen = flow.screens.find(({ id }) => id === 'REGISTER');
  const form = screen.layout.children.find(({ type }) => type === 'Form');
  const picker = form.children.find(({ name }) => name === 'gender');
  const completion = form.children.find(({ type }) => type === 'Footer')['on-click-action'];

  assert.equal(picker.type, 'Dropdown');
  assert.equal(picker.required, true);
  assert.equal(picker['init-value'], undefined);
  assert.deepEqual(picker['data-source'], [
    { id: 'female', title: 'Female' },
    { id: 'male', title: 'Male' },
  ]);
  assert.equal(completion.name, 'complete');
  assert.deepEqual(completion.payload, {
    first_name: '${form.first_name}',
    surname: '${form.surname}',
    date_of_birth: '${form.date_of_birth}',
    gender: '${form.gender}',
  });
});
