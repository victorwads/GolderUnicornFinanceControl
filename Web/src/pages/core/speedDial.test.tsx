import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { SpeedDial } from '@components/SpeedDial';

/** jsdom has no layout: what takes clicks is told by the classes, the nearest one winning. */
const takesClicks = (element: Element): boolean => {
  const own = element.closest('.pointer-events-auto, .pointer-events-none');
  return !own || own.classList.contains('pointer-events-auto');
};

it.each([false, true])('lets clicks pass around the closed button (embedded: %s)', (embedded) => {
  const { container } = render(<MemoryRouter><SpeedDial embedded={embedded} /></MemoryRouter>);
  const buttons = screen.getAllByRole('button');
  const [actions, toggle] = [buttons.slice(0, -1), buttons.at(-1)!];
  expect(takesClicks(container.firstElementChild!)).toBe(false);
  expect(actions.some(takesClicks)).toBe(false);
  expect(takesClicks(toggle)).toBe(true);

  fireEvent.click(toggle);
  expect(actions.every(takesClicks)).toBe(true);
});
