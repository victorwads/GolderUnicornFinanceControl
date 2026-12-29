import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import BarcodeScanner from '../BarcodeScanner';

const scanFile = vi.hoisted(() => vi.fn());
const camera = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(async () => undefined) }));
vi.mock('html5-qrcode', () => ({ Html5Qrcode: vi.fn(() => ({ scanFile, ...camera })) }));

it('turns off a camera that only answers after the person gave up', async () => {
  let grant = () => {};
  camera.start.mockImplementationOnce(() => new Promise<void>((resolve) => { grant = resolve; }));
  render(<BarcodeScanner onScan={vi.fn()} />);
  const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

  await click(Lang.groceries.scanWithCamera);
  await click(Lang.groceries.stopCamera);
  camera.stop.mockClear();
  await act(async () => grant());
  expect(camera.stop).toHaveBeenCalled();
});

it('reads a barcode from an image and says when there is none', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const onScan = vi.fn();
  render(<BarcodeScanner onScan={onScan} />);
  expect(screen.getByRole('button', { name: Lang.groceries.scanWithCamera })).toBeInTheDocument();
  const pick = () => act(async () => {
    fireEvent.change(screen.getByLabelText(Lang.groceries.scanFromImage), { target: { files: [new File(['x'], 'code.png')] } });
  });

  scanFile.mockResolvedValueOnce('789123');
  await pick();
  expect(onScan).toHaveBeenCalledWith('789123');

  scanFile.mockRejectedValueOnce(new Error('no code'));
  await pick();
  expect(screen.getByRole('alert')).toHaveTextContent(Lang.groceries.scanFailed);
});
