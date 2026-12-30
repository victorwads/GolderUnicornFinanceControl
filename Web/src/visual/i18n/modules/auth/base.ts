import type { Translation } from "../../core/types";

export default interface AuthModuleTranslation extends Translation {
  login: {
    loginWithGoogle: string;
    loginWithApple: string;
  };
  auth: {
    appLoading: string;
    notFoundTitle: string;
    notFoundDescription: string;
    backToHome: string;
    encryptionKeyFileNamePrefix: string;
    encryptionSetup: {
      title: string;
      description: string;
      createPassword: string;
      confirmPassword: string;
      deviceOnly: string;
      noRecovery: string;
      stepPasswordTitle: string;
      stepPasswordDescription: string;
      stepDownloadTitle: string;
      stepDownloadDescription: string;
      stepDownloadWarning: string;
      continueToBackup: string;
      downloadKey: string;
      continueToApp: string;
      keyDownloaded: string;
      keyDownloadRequired: string;
      keyDownloadErrorTitle: string;
      savePassword: string;
    };
    encryptionProgress: {
      title: string;
      keepOpen: string;
      background: string;
      preparing: string;
      records: (label: string, current: number, max: number) => string;
    };
    encryptionUnlock: {
      title: string;
      description: string;
      password: string;
      helper: string;
      unlock: string;
      forgotPassword: string;
      recoveryTitle: string;
      recoveryDescription: string;
      recoveryWarning: string;
      recoveryLoggedInHint: string;
      recoveryUploadLabel: string;
      recoveryFileExample: (fileName: string) => string;
      recoveryFileSelected: (fileName: string) => string;
      recoveryPending: string;
      backToPassword: string;
      recoveryWrongAccount: string;
      recoverySuccessTitle: string;
      recoverySuccessDescription: string;
      recoveryErrorTitle: string;
    };
  };
}
