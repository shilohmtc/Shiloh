const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HEIDELBERG_GUIDE_CONTENT,
  getClinicLocationReply,
  SHILOH_TOWN_CENTRE_NEIGHBOURS,
  isHeidelbergGuideQuery,
  getHeidelbergGuideKnowledge,
  buildHeidelbergGuideReply,
} = require('../src/config/heidelbergGuide');

test('Heidelberg guide recognises local visitor questions', () => {
  assert.equal(isHeidelbergGuideQuery('What places of interest are near Heidelberg?'), true);
  assert.equal(isHeidelbergGuideQuery('Do you know any guesthouses?'), true);
  assert.equal(isHeidelbergGuideQuery('What is the price of a facial?'), false);
});

test('Heidelberg guide includes source-linked attractions and stays with a live-detail boundary', () => {
  const knowledge = getHeidelbergGuideKnowledge('Where can I stay in Heidelberg?');
  assert.equal(knowledge.source, 'Shiloh Heidelberg visitor guide, source-checked 2026-09-16');
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Suikerbosrand Nature Reserve/);
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Heidelberg Heritage Museum/);
  assert.match(HEIDELBERG_GUIDE_CONTENT, /heidelberglodge\.co\.za/);
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Do not claim a room, price, rating, availability/);
});

test('Heidelberg guide carries the approved public town-centre story', () => {
  assert.deepEqual(SHILOH_TOWN_CENTRE_NEIGHBOURS, [
    'Grill King Family Restaurant',
    'Heidelberg Crown Hotel',
    'The Daily',
    'Rasam Tandoori',
    'So Easy Soap Dispensary',
    'Le Petit Délavé Laundromat',
    'Suikerbos Car Wash',
    'Platō Coffee',
  ]);
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Independent businesses in the town centre/);
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Neighbouring businesses are independent from Shiloh/);
  assert.doesNotMatch(HEIDELBERG_GUIDE_CONTENT, /opening soon/i);
});

test('visitor questions receive useful deterministic local guidance', () => {
  assert.match(buildHeidelbergGuideReply('Can you recommend guesthouses near Shiloh?'), /Heidelberg Lodge/);
  assert.match(buildHeidelbergGuideReply('What places of interest can I visit?'), /Suikerbosrand Nature Reserve/);
});

test('clinic location answers report the move and refer to Reception without sending visitors to either address', () => {
  for (const question of ['Where is Shiloh located?', 'What is your address?', 'Where are you based?', 'How do I get to Shiloh?', 'Directions?']) {
    const answer = getClinicLocationReply(question);
    assert.ok(answer, question);
    assert.equal(buildHeidelbergGuideReply(question), answer);
    assert.match(answer, /closed our clinic at 37 Jacobs Street/);
    assert.match(answer, /plan to reopen at 68 Du Preez Street/);
    assert.match(answer, /mid to late January 2027/);
    assert.match(answer, /Reception on 066 239 9138/);
    assert.doesNotMatch(answer, /https?:|google.com|go to 68/i);
  }
  assert.match(HEIDELBERG_GUIDE_CONTENT, /Give no directions to either clinic address/);
  assert.equal(getClinicLocationReply('Where can I find my appointment details?'), null);
  assert.equal(getClinicLocationReply('Can you reschedule my massage?'), null);
});
