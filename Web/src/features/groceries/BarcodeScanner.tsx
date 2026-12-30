import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';

interface BarcodeScannerProps {
  onScan(result: string): void;
}

/** Our own controls over the library, whose ready-made screen only speaks English. */
const BarcodeScanner = ({ onScan }: BarcodeScannerProps) => {
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [error, setError] = useState('');
  const scanner = useRef<Html5Qrcode | null>(null);
  /** The camera only answers after the permission, when the person may have given up already. */
  const isWanted = useRef(false);
  const getScanner = () => (scanner.current ??= new Html5Qrcode('reader'));

  /** stop() throws at once when the camera has not started. */
  const release = async () => {
    try {
      await scanner.current?.stop();
    } catch {
      // Nothing to stop
    }
  };

  const stopCamera = async () => {
    isWanted.current = false;
    setIsCameraOn(false);
    await release();
  };

  useEffect(() => () => {
    isWanted.current = false;
    release();
  }, []);

  const startCamera = async () => {
    setError('');
    setIsCameraOn(true);
    isWanted.current = true;
    try {
      await getScanner().start({ facingMode: 'environment' }, { fps: 10, qrbox: 250 }, (code) => {
        onScan(code);
        stopCamera();
      }, undefined);
      if (!isWanted.current) await release();
    } catch (reason) {
      console.warn('Could not start the camera', reason);
      setIsCameraOn(false);
      setError(Lang.groceries.cameraFailed);
    }
  };

  const scanImage = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try {
      onScan(await getScanner().scanFile(file, false));
    } catch (reason) {
      console.warn('No barcode in the image', reason);
      setError(Lang.groceries.scanFailed);
    }
  };

  return (
    <div>
      <div className="PantryActions">
        <button type="button" className="PantryAction" onClick={isCameraOn ? stopCamera : startCamera}>
          {isCameraOn ? Lang.groceries.stopCamera : Lang.groceries.scanWithCamera}
        </button>
        {!isCameraOn && (
          <label className="PantryAction">
            {Lang.groceries.scanFromImage}
            <input type="file" accept="image/*" className="sr-only" onChange={(event) => scanImage(event.target.files?.[0])} />
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div id="reader" style={{ maxWidth: '300px' }} />
    </div>
  );
};

export default BarcodeScanner;
