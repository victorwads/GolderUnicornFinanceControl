import './App.css';
import { useEffect, useState, useCallback } from 'react';
import { getAuth, onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { RouterProvider } from 'react-router-dom';

import {
  clearRepositories, CryptoPassRepository, getCurrentRepositoryUserId, resetRepositories,
  User
} from '@repositories';
import { readUserDocument } from './data/repositories/userDocument';
import { clearServices, resetServices } from '@services';
import { getCurrentUser, saveUser } from '@configs';

import { privateRouter, publicRouter } from '@features/routes';
import { clearSemanticSearch } from '@features/semantic-search/services/semanticSearch';
import EncryptionSetupPage from '@pages/auth/EncryptionSetup.page';
import EncryptionUnlockPage from '@pages/auth/EncryptionUnlock.page';
import { Progress } from './data/crypt/progress';
import { EncryptionProgress, EncryptionProgressInfo } from '@components/EncryptionProgress';
import AppLoading from '@layouts/core/AppLoading';

let startedUserId: string | null = null;
let callBack: (needPass: boolean, dbUser: User | null) => void = () => {};
let progressCallback: (progress: Progress | null) => void = () => {};

function toProgressInfo({ filename, ...progress }: Progress): EncryptionProgressInfo {
  const names: Record<string, string> = Lang.visual.assistant.adapter.domains;
  const name = names[filename];
  return { ...progress, label: name ? name[0].toUpperCase() + name.slice(1) : Lang.auth.encryptionProgress.preparing };
}

async function initUser(currentUser: FirebaseUser) {
  const { uid } = currentUser;
  if (uid === startedUserId) return;
  // Another account replaced the current one, without signing out in between
  if (startedUserId) void clearSemanticSearch();
  startedUserId = uid;

  const passRepository = new CryptoPassRepository(uid, progress => progressCallback(progress));
  // The account may be closed or changed while this waits for the network
  const isCurrent = () => startedUserId === uid;
  // Read while the saved key is recovered. Whoever uses it handles the failure
  readUserDocument(uid).catch(() => undefined);
  let savedHash = await passRepository.getHash();
  let needsMigration = false;
  if (savedHash) {
    try {
      const { status, fullyMigrated } = await passRepository.checkHash(savedHash, true);
      if (!isCurrent()) return;
      if (status === 'valid') {
        passRepository.rememberHash(savedHash);
        // Unlocked offline before: without it the next session would ask the password again
        if (!CryptoPassRepository.hasToken(uid)) void passRepository.saveToken(savedHash);
        needsMigration = !fullyMigrated;
      } else {
        // Never start with a key that is not the one of this account
        passRepository.forgetHash();
        savedHash = null;
        if (getCurrentRepositoryUserId() === uid) {
          window.location.reload();
          return;
        }
      }
    } catch (error) {
      console.error('Could not verify the saved encryption key', error);
    }
  }

  if (!isCurrent()) return;
  const repos = await resetRepositories(uid, savedHash);
  resetServices(uid, repos);

  const user = await repos.user.getUserData().catch((error) => {
    console.error('Could not load the user data', error);
    return null;
  });
  if (!isCurrent()) return;
  callBack(!savedHash, user);

  if (savedHash && needsMigration) {
    passRepository.updateEncryption(savedHash)
      .catch(error => console.error('Encryption migration interrupted', error));
  }
}

function App() {

  const [progress, setProgress] = useState<Progress | null>();
  const [firebaseUser, setFirebaseUser] = useState(() => getCurrentUser())
  const [dbUser, setDbUser] = useState<User | null>(null)
  const [needPass, setNeedPass] = useState(() => !CryptoPassRepository.isAvailable(firebaseUser?.uid));
  // Survives a reload: the key file has to be downloaded once after creating the password
  const [needBackup, setNeedBackup] = useState(() => CryptoPassRepository.isBackupPending(firebaseUser?.uid));

  callBack = (needPass, dbUser) => {
    setNeedPass(needPass);
    setDbUser(dbUser);
    setNeedBackup(CryptoPassRepository.isBackupPending(dbUser?.id));
  }
  progressCallback = (progress) => {
    setProgress(progress);
  }
  if (firebaseUser) initUser(firebaseUser);

  useEffect(() => {
    return onAuthStateChanged(getAuth(), async (currentUser) => {
      if (currentUser) {
        initUser(currentUser);
      } else {
        startedUserId = null;
        callBack(true, null);
        clearRepositories();
        clearServices();
        void clearSemanticSearch();
      }

      saveUser(currentUser);
      setFirebaseUser(currentUser)
    })
  }, [initUser])

  if (firebaseUser && (needPass || needBackup) && !dbUser)
    return <AppLoading />;

  const onEncryptionCompleted = () => {
    setNeedBackup(CryptoPassRepository.isBackupPending(firebaseUser?.uid));
    setNeedPass(false);
  };

  const isEntering = Boolean(firebaseUser && dbUser && (needPass || needBackup));

  return <>
    <EncryptionProgress progress={progress && toProgressInfo(progress)} blocking={isEntering} />
    {firebaseUser && dbUser && (needPass || needBackup)
      ? (
        needPass && dbUser.privateHash
          ? <EncryptionUnlockPage user={dbUser} onProgress={setProgress} onCompleted={onEncryptionCompleted} />
          : <EncryptionSetupPage user={dbUser} onProgress={setProgress} onCompleted={onEncryptionCompleted} />
      )
      : <RouterProvider router={firebaseUser ? privateRouter : publicRouter} />
    }
  </>;
}

export default App;
