import NumericEncryptor from "./NumericEncryptor";

type Map = { [key: string]: any };
export type Hash = { buffer: ArrayBuffer; hex: string; }

type EncryptorVersion = boolean | number | undefined;
type Failures = { count: number };
  
export default class Encryptor {

  constructor(
    private readonly version: EncryptorVersion = true
  ) {}

  /** Version written in the `encrypted` mark of new documents. */
  get currentVersion(): EncryptorVersion {
    return this.version;
  }

  private static ENCRYPTED_PREFIX = '$O';

  private secretKeys: Record<string, CryptoKey> = {};
  private numberHandlers: Record<string, NumericEncryptor> = {};

  async initWithPass(pass: string, version: EncryptorVersion = this.version) {
    if (!pass) throw new Error('A password is required for encryption.');

    const hash = await Encryptor.createHash(pass);
    await this.initWithHash(hash, version);
  }

  async initWithHash(hash: Hash, version: EncryptorVersion = this.version) {
    const secretKey = await this.generateKey(hash.buffer);
    this.numberHandlers[String(version)] = new NumericEncryptor(hash.hex);
    this.secretKeys[String(version)] = secretKey;
  }

  async encrypt<T extends Map>(data: T, ignoreKeys: string[] = [], maxDepth?: number): Promise<T> {
    return this.encryptData(data, ignoreKeys, maxDepth);
  }

  /**
   * Values that cannot be decrypted are returned as they are stored. The result then
   * keeps the `encrypted` mark, and encrypt() refuses objects that have it: otherwise
   * the ciphertext would be encrypted again and the original lost.
   */
  async decrypt<T extends {[key: string]: any}>(data: T, customValueDecoder: (value: any) => any = (v) => v): Promise<T> {
    const failures = { count: 0 };
    const result = await this.decryptData(data, customValueDecoder, data.encrypted, failures);
    if (failures.count > 0) result.encrypted = data.encrypted;
    return result;
  }

  /** Numbers have no integrity check: only strings can prove that a key is the right one. */
  async canDecrypt(value: string, version: EncryptorVersion = this.version): Promise<boolean> {
    return await this.decryptText(value, version) !== null;
  }

  /** A single encrypted string. Null when it is not one or the key is wrong. */
  async decryptText(value: string, version: EncryptorVersion = this.version): Promise<string | null> {
    if (!value.startsWith(Encryptor.ENCRYPTED_PREFIX) || !this.secretKeys[String(version)]) return null;
    const failures = { count: 0 };
    const text = await this.decryptData(value, (v) => v, version, failures);
    return failures.count === 0 ? text : null;
  }

  /**
   * How a number or date is stored under each key in use, for queries. Only these have a
   * fixed form, which also keeps the order; strings and booleans do not.
   */
  encodeForQuery(value: number | Date): number[] {
    return Object.values(this.numberHandlers).map((handler) => handler.encrypt(value));
  }

  private async encryptData(data: any, ignoreKeys: string[] = [], maxDepth?: number): Promise<any> {
    const hasMaxDepth = typeof maxDepth === 'number';
    const nextDepth = hasMaxDepth ? maxDepth - 1 : undefined;
    if (hasMaxDepth && maxDepth < 0) return data;
    if (null === data) return null;
    if (Array.isArray(data)) {
      return await Promise.all(
        data
        .filter(item => item !== undefined)
        .map(item => this.encryptData(item, ignoreKeys, nextDepth))
      );
    }

    switch (typeof data) {
      case 'number':
      case 'boolean': 
        return Number.isNaN(data) ? undefined : this.encryptNumber(data);
      case 'string':
        return Encryptor.ENCRYPTED_PREFIX + await this.encryptString(data);
      case 'object':
        if (data instanceof Date) return this.encryptNumber(data);
        if (data.constructor !== Object) return data;
        if (data.encrypted === false) {
          // delete data.encrypted;
          return data
        };
        if(Object.keys(data).includes('encrypted'))
          throw new Error('Invalid crypt object using reserved key: encrypted');

        const sourceData = {...data};
        const encryptedData: any = {};
        for (const key in sourceData) {
          if(sourceData[key] === undefined) continue;
          if(ignoreKeys.includes(key)) {
            encryptedData[key] = sourceData[key];
            continue
          };
          const result = await this.encryptData(sourceData[key], ignoreKeys, nextDepth);
          if (result === undefined) continue;
          encryptedData[key] = result;
        }
        encryptedData.encrypted = this.version;
        return encryptedData;  
    }
    throw new Error(`Invalid crypt value of type: ${typeof data}`);
  }

  private async decryptData(data: any, customValueDecoder: (value: any) => any, version: EncryptorVersion, failures: Failures): Promise<any> {
    if(null === data) return null;
    if (Array.isArray(data)) {
      return await Promise.all(data.map(item => this.decryptData(item, customValueDecoder, version, failures)));
    }

    let result: any = data;
    switch (typeof data) {
      case 'boolean': break;
      case 'number':
        // Encrypted numbers are always integers: a fraction was written in plain text
        if (Number.isInteger(data)) result = this.numberHandlers[String(version)]?.decrypt(data) ?? data;
        break;
      case 'string':
        if (data.startsWith(Encryptor.ENCRYPTED_PREFIX))
          result = await this.decryptString(data.substring(Encryptor.ENCRYPTED_PREFIX.length), version, failures);
        break;
      case 'object':
        if (!Object.keys(this.secretKeys).includes(String(data.encrypted))) break;
        result = await this.decryptObject(data, customValueDecoder, data.encrypted, failures);
        break;
      default:
        throw new Error(`error decrypting value of type: ${typeof data}`);
    }

    return customValueDecoder(result);
  }

  private async decryptObject(data: any, customValueDecoder: (value: any) => any, version: EncryptorVersion, failures: Failures): Promise<any> {
    const sourceData = {...data};
    const decryptedData: any = {};
    delete sourceData.encrypted;
    for (const key in sourceData) {
      decryptedData[key] = customValueDecoder(
        await this.decryptData(sourceData[key], customValueDecoder, version, failures)
      );
    }
    return decryptedData;
  }

  private encryptNumber(value: number | boolean | Date): number {
    const handler = this.numberHandlers[String(this.version)];
    if (!handler) throw new Error('Secret key is not initialized for version: ' + this.version);
    return handler.encrypt(value);
  }

  private async encryptString(value: string): Promise<string> {
    const secretKey = this.secretKeys[String(this.version)];
    if (!secretKey) throw new Error('Secret key is not initialized for version: ' + this.version);

    const encoder = new TextEncoder();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv }, secretKey, encoder.encode(value)
    );

    const ivBase64 = btoa(String.fromCharCode(...iv));
    const encryptedBase64 = btoa(String.fromCharCode(...new Uint8Array(encrypted)));  
    return `${ivBase64}:${encryptedBase64}`;
  }

  private async decryptString(value: string, version: EncryptorVersion, failures: Failures): Promise<string> {
    const secretKey = this.secretKeys[String(version)];
    if (!secretKey) throw new Error('Secret key is not initialized for version: ' + this.version);

    try {
      const [ivBase64, encryptedBase64] = value.split(':');
      const iv = Uint8Array.from(atob(ivBase64), c => c.charCodeAt(0));
      const encrypted = Uint8Array.from(atob(encryptedBase64), c => c.charCodeAt(0));
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv }, secretKey!, encrypted
      );
      const decoder = new TextDecoder();
      return decoder.decode(decrypted);
    } catch(err) {
      console.error("Error decrypting string", err);
      failures.count++;
      return Encryptor.ENCRYPTED_PREFIX + value;
    }
  }

  private async generateKey(hashBuffer: ArrayBuffer): Promise<CryptoKey> {
    return await crypto.subtle.importKey(
      'raw', hashBuffer, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']
    );
  }

  public static hashFromHex(hexHash: string): Hash {
    const { buffer} = Uint8Array
      .from(hexHash.match(/.{1,2}/g)!
      .map(byte => parseInt(byte, 16)))
    return { 
      hex: hexHash,
      buffer
    }
  }

  public static async createHash(password: string): Promise<Hash> {
    const encoder = new TextEncoder();
    const keyData = encoder.encode(password);
    const buffer = await crypto.subtle.digest('SHA-256', keyData);
    return {
      buffer,
      hex: Array.from(new Uint8Array(buffer))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join(''),
    }
  }
}
