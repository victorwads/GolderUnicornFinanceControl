import { doc, DocumentData, getDoc, getFirestore } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';

import { functions, getCurrentUser } from '@configs';
import { ProjectStorage } from '@utils/ProjectStorage';

import { Collections } from '../firebase/Collections';
import { Progress } from '../crypt/progress';
import Encryptor, { Hash } from '../crypt/Encryptor';
import RepositoryWithCrypt from './RepositoryWithCrypt';
import { readUserDocument } from './userDocument';
import getRepositories, { getEncryptor, RepoName, waitUntilReady } from './';

const encryptCallable = httpsCallable<EncryptPayload, DecryptPayload>(functions, 'cryptoPassEncrypt');
const decryptCallable = httpsCallable<DecryptPayload, EncryptPayload>(functions, 'cryptoPassDecrypt');

const SESSION_SECRET_KEY = 'crypto.secretHash.'
const TOKEN_KEY = 'crypto.token.';
const BACKUP_PENDING_KEY = 'crypto.backupPending.';

type EncryptPayload = { secretHash: string };
type DecryptPayload = { token: string };
/**
 * - `new`: the account has no password yet
 * - `valid`: the hash is the one of this account
 * - `invalid`: the account has another password. Nothing may be written with this hash.
 */
export type HashCheck = { status: 'new' | 'valid' | 'invalid'; fullyMigrated: boolean };
type ProgressHandler = (progress: Progress | null) => void;

export default class CryptoPassRepository {

  public static readonly ENCRYPTION_VERSION = 1;

  constructor(
    public uid: string = getCurrentUser()?.uid || '',
    public onProgress?: ProgressHandler
  ) {}

  private get STORAGE_TOKEN_KEY() {
    return TOKEN_KEY + this.uid;
  }

  private get SESSION_SECRET_KEY() {
    return SESSION_SECRET_KEY + this.uid;
  }

  public static isAvailable(uid?: string): boolean {
    if(!uid) return false;
    return ProjectStorage.getSession(SESSION_SECRET_KEY + uid) !== null;
  }

  public static hasToken(uid?: string): boolean {
    if(!uid) return false;
    return ProjectStorage.get(TOKEN_KEY + uid) !== null;
  }

  /** True from the creation of the password until its key file is downloaded. Holds no secret. */
  public static isBackupPending(uid?: string): boolean {
    return Boolean(uid) && ProjectStorage.get(BACKUP_PENDING_KEY + uid) !== null;
  }

  public static confirmBackup(uid: string): void {
    ProjectStorage.remove(BACKUP_PENDING_KEY + uid);
  }

  public static getSyncHash(uid: string): Hash | null {
    let sessionHashHex = ProjectStorage.getSession(SESSION_SECRET_KEY + uid);
    if (sessionHashHex)
      return Encryptor.hashFromHex(sessionHashHex);
    return null;
  }

  public async getHash(): Promise<Hash | null> {
    let sessionHashHex = CryptoPassRepository.getSyncHash(this.uid);
    if (sessionHashHex) { 
      return sessionHashHex;
    }

    const token = ProjectStorage.get(this.STORAGE_TOKEN_KEY);
    if (!token) return null;

    try {
      return await this.decryptHash(token);
    } catch (error) {
      console.error('Failed to decrypt stored hash', error);
      return null;
    }
  }

  /** Keeps a hash accepted by checkHash() for the rest of the browser session. */
  public rememberHash(secretHash: Hash): void {
    ProjectStorage.setSession(this.SESSION_SECRET_KEY, secretHash.hex);
  }

  /** Forgets a saved hash that does not belong to the account. */
  public forgetHash(): void {
    ProjectStorage.removeSession(this.SESSION_SECRET_KEY);
    ProjectStorage.remove(this.STORAGE_TOKEN_KEY);
  }

  /**
   * Compares the hash with the stored `privateHash`, without touching the active key.
   * Only the string decides: it is AES-GCM, which fails with the wrong key. The encrypted
   * `fullyMigrated` never fails, it just returns some value (false in about 1 of 8 keys).
   * @param isStart shares the read of the start of the app. Never before writing with the hash: the
   * password may have been created or changed on another device since.
   */
  public async checkHash(secretHash: Hash, isStart = false): Promise<HashCheck> {
    const snap = isStart ? await readUserDocument(this.uid) : await getDoc(doc(getFirestore(), Collections.Users, this.uid));
    const data: DocumentData = snap.data() ?? {};
    const stored = data.privateHash;

    if (stored === undefined || stored === null || stored === '') {
      if (snap.metadata.fromCache)
        throw new Error('Sem conexão para verificar a senha de criptografia. Tente novamente.');
      return { status: 'new', fullyMigrated: false };
    }

    const invalid: HashCheck = { status: 'invalid', fullyMigrated: false };
    if (typeof stored !== 'string') return invalid;

    // Same keys the app uses, in an encryptor that is thrown away
    const encryptor = new Encryptor(CryptoPassRepository.ENCRYPTION_VERSION);
    await encryptor.initWithPass(this.uid, true);
    await encryptor.initWithHash(secretHash);

    const isPlain = stored === secretHash.hex;
    if (!isPlain && !await encryptor.canDecrypt(stored, data.encrypted)) return invalid;

    const user = await encryptor.decrypt(data);
    if (user.privateHash !== secretHash.hex) return invalid;
    return { status: 'valid', fullyMigrated: user.fullyMigrated === true };
  }

  public async initSession(pass: string): Promise<void> {
    if (!pass) throw new Error('Informe uma senha de criptografia.');

    const secretHash = await Encryptor.createHash(pass);
    await this.initSessionWithHash(secretHash);
  }

  public async initSessionWithHash(secretHash: Hash): Promise<void> {
    const { status, fullyMigrated } = await this.checkHash(secretHash);
    if (status === 'invalid') throw new Error('Senha de criptografia inválida.');

    await getEncryptor().initWithHash(secretHash);
    if (status === 'new') {
      // Before the write: closing the page right after it must not skip the download
      ProjectStorage.set(BACKUP_PENDING_KEY + this.uid, 'true');
      await getRepositories().user.updateUserData({ privateHash: secretHash.hex });
    }

    // The password is right from here on: a failed migration resumes on the next start
    this.rememberHash(secretHash);
    void this.saveToken(secretHash);

    if (!fullyMigrated) {
      // Needs a connection. It goes on when the app is opened again
      await this.updateEncryption(secretHash)
        .catch(error => console.error('Encryption migration interrupted', error));
    }
  }

  /** Creates the token that unlocks the next session. Offline, it waits for the connection. */
  public async saveToken(secretHash: Hash): Promise<void> {
    // Another password or account may be in use by the time the connection is back
    const isCurrent = () => CryptoPassRepository.getSyncHash(this.uid)?.hex === secretHash.hex;
    if (!isCurrent()) return;
    try {
      const token = await this.encryptPassword(secretHash.hex);
      if (isCurrent()) ProjectStorage.set(this.STORAGE_TOKEN_KEY, token);
    } catch (error) {
      console.error('Failed to store the encryption token', error);
      window.addEventListener('online', () => void this.saveToken(secretHash), { once: true });
    }
  }

  private async encryptPassword(secretHash: string): Promise<string> {
    const response = await encryptCallable({ secretHash });
    const token = response.data?.token;
    if (!token) throw new Error('Função de criptografia não retornou um token válido.');
    return token;
  }

  private async decryptHash(token: string): Promise<Hash> {
    const response = await decryptCallable({ token });
    const secretHash = response.data?.secretHash;
    if (!secretHash) throw new Error('Função de descriptografia não retornou o hash secreto.');

    return Encryptor.hashFromHex(secretHash);
  }

  /** Encrypts everything with the active key. Requires a hash accepted by checkHash(). */
  async updateEncryption(secretHash: Hash) {
    // Checked again here because a wrong key would destroy every document
    const { status } = await this.checkHash(secretHash);
    if (status !== 'valid') throw new Error('Senha de criptografia inválida.');

    try {
      await this.migrateRepositories();
    } finally {
      this.onProgress?.(null);
    }
  }

  private async migrateRepositories() {
    const repos = Object
      .entries(getRepositories())
      .filter(([, repo]) => repo instanceof RepositoryWithCrypt);

    let prog: Progress = { current: 0, max: repos.length, filename: 'Carregando...', type: 'resave' };
    const progress = (p: Progress | null) => 
      this.onProgress?.(p ? { ...p } : null);
    progress(prog);

    for (const [key, repo] of repos) {
      prog.filename = key;
      progress({ ...prog });

      console.log('Re-encrypting', key);
      await waitUntilReady(key as RepoName);

      // Deleted documents too, or they would stay under the old key
      const cached: { id: string; encrypted?: unknown }[] = (repo as any).getCache(true);
      // What could not be decrypted keeps the mark and must stay as it is
      const all = cached.filter(i => !i.encrypted);
      if (all.length < cached.length)
        console.error(`${cached.length - all.length} documents of ${key} could not be decrypted and were left untouched`);
      const sub = { current: 0, max: all.length };
      prog.sub = sub;
      // From the server, not from this list: the person may be editing meanwhile
      await (repo as RepositoryWithCrypt<any>).reencrypt(all.map(i => i.id), done => {
        sub.current = done;
        progress({ ...prog });
      });
      prog.current += 1;
      delete prog.sub;
      progress({ ...prog });
    }

    await getRepositories().user.updateUserData({ fullyMigrated: true });
  }
}
