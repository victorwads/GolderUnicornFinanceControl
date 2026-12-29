import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import BarcodeScanner from '../BarcodeScanner';

const camera = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(async () => undefined) }));
vi.mock('html5-qrcode', () => ({ Html5Qrcode: vi.fn(() => camera) }));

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
