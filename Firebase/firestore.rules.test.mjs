/**
 * Checks Firestore rules against the local emulators, with two temporary users that are removed at
 * the end. Not part of `yarn test`, which never reaches an emulator. With the emulators running:
 *
 *   node --test Firebase/firestore.rules.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST ?? 'localhost:8008';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? 'localhost:8004';
const PROJECT = process.env.GCLOUD_PROJECT ?? 'goldenunicornfc';

// It creates and deletes users and documents: never against anything but an emulator on this machine
for (const host of [FIRESTORE, AUTH]) assert.match(host, /^(localhost|127\.0\.0\.1|firebase):\d+$/);

const documents = `http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
const accounts = `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts`;
/** The emulator lets this one ignore the rules: used to prepare, verify and clean. */
const ADMIN = 'owner';
const run = `rules-test-${Date.now()}`;

const COLLECTIONS = [
  'Categories', 'Accounts', 'AccountsRegistries', 'CreditCards', 'CreditCardRegistries', 'CreditCardInvoices',
  'GroceriesItems', 'GroceriesProducts', 'RecurrentRegistries', 'BalanceSnapshots', 'AiCalls',
];

const users = {};
const created = new Set();

async function request(method, url, token, body) {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const fields = (value) => ({ fields: { value: { stringValue: value } } });
const get = (path, token) => request('GET', `${documents}/${path}`, token);
const set = (path, token, value) => request('PATCH', `${documents}/${path}`, token, fields(value));
const remove = (path, token) => request('DELETE', `${documents}/${path}`, token);
const query = (parent, collectionId, token, allDescendants = false) => request(
  'POST', `${documents}${parent && `/${parent}`}:runQuery`, token, { structuredQuery: { from: [{ collectionId, allDescendants }] } });
const batch = (path, token) => request('POST', `${documents}:commit`, token, {
  writes: [{ update: { name: `projects/${PROJECT}/databases/(default)/documents/${path}`, ...fields('batch') } }],
});

async function seed(path) {
  created.add(path);
  assert.equal((await set(path, ADMIN, 'original')).status, 200, `prepare ${path}`);
}
async function signUp(name) {
  const { status, body } = await request('POST', `${accounts}:signUp?key=emulator`, null,
    { email: `${run}-${name}@example.test`, password: 'temporary-password', returnSecureToken: true });
  assert.equal(status, 200, 'the Auth emulator is running');
  return { uid: body.localId, token: body.idToken };
}

/** Every way to reach a document or to find it, refused. */
async function assertRefused(path, token, who) {
  const [collectionId] = path.split('/').slice(-2);
  const parent = path.split('/').slice(0, -2).join('/');
  const attempts = {
    read: () => get(path, token),
    list: () => get(`${parent}${parent && '/'}${collectionId}`, token),
    query: () => query(parent, collectionId, token),
    change: () => set(path, token, 'changed'),
    create: () => set(`${path}-intruder`, token, 'created'),
    batch: () => batch(path, token),
    delete: () => remove(path, token),
  };
  created.add(`${path}-intruder`);
  for (const [name, attempt] of Object.entries(attempts)) {
    assert.equal((await attempt()).status, 403, `${who} must not ${name} ${path}`);
  }
  const kept = await get(path, ADMIN);
  assert.equal(kept.body.fields.value.stringValue, 'original', `${path} was changed`);
  assert.equal((await get(`${path}-intruder`, ADMIN)).status, 404, `${path}-intruder was created`);
}

before(async () => {
  users.ana = await signUp('ana');
  users.bia = await signUp('bia');
  const { uid } = users.ana;
  await seed(`Users/${uid}`);
  await seed(`ResourcesUse/${uid}`);
  for (const collection of COLLECTIONS) await seed(`Users/${uid}/${collection}/${run}`);
  await seed(`Banks/${run}`);
});

after(async () => {
  for (const path of created) await remove(path, ADMIN);
  const left = [];
  for (const path of created) if ((await get(path, ADMIN)).status !== 404) left.push(path);
  for (const { token } of Object.values(users)) {
    assert.equal((await request('POST', `${accounts}:delete?key=emulator`, null, { idToken: token })).status, 200);
  }
  assert.deepEqual(left, [], 'temporary documents left in the emulator');
});

const paths = () => {
  const { uid } = users.ana;
  return [`Users/${uid}`, `ResourcesUse/${uid}`, ...COLLECTIONS.map((collection) => `Users/${uid}/${collection}/${run}`)];
};

describe('Firestore rules', () => {
  it('let the owner read, list and write their data', async () => {
    const { token } = users.ana;
    for (const path of paths()) {
      assert.equal((await get(path, token)).status, 200, `read ${path}`);
      assert.equal((await set(path, token, 'original')).status, 200, `write ${path}`);
    }
    for (const collection of COLLECTIONS) {
      assert.equal((await query(`Users/${users.ana.uid}`, collection, token)).status, 200, `list ${collection}`);
    }
  });

  it('keep the data of a person away from another one', async () => {
    for (const path of paths()) await assertRefused(path, users.bia.token, 'another user');
  });

  it('give nothing to who is not signed in', async () => {
    for (const path of [...paths(), `Banks/${run}`]) await assertRefused(path, null, 'a visitor');
  });

  it('do not allow looking for the data of everyone at once', async () => {
    for (const collection of ['Users', 'ResourcesUse', ...COLLECTIONS]) {
      for (const token of [users.bia.token, null]) {
        assert.equal((await query('', collection, token, true)).status, 403, `query every ${collection}`);
      }
    }
  });

  it('only let signed in people read the banks', async () => {
    const { token } = users.bia;
    assert.equal((await get(`Banks/${run}`, token)).status, 200);
    assert.equal((await set(`Banks/${run}`, token, 'changed')).status, 403);
    assert.equal((await remove(`Banks/${run}`, token)).status, 403);
  });
});
