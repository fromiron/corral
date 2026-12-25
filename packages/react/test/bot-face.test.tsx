import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BotFace, BotFigure } from '../src/components/index.ts';

const poseIn = (container: HTMLElement) =>
  container.querySelector('.pet-sprite')?.getAttribute('data-pose');

it('plays a pose on a built-in face and rests as the drawn head', () => {
  const { container, rerender } = render(<BotFace face="horse" size={36} pose="running" />);
  expect(poseIn(container)).toBe('running');
  expect(container.querySelector('img')).toBeNull();
  rerender(<BotFace face="horse" size={36} />);
  expect(poseIn(container)).toBeUndefined();
  expect(container.querySelector('img')).not.toBeNull();
});

it('lets the large figure of a built-in face breathe', () => {
  const { container } = render(<BotFigure face="horse" size={144} />);
  expect(poseIn(container)).toBe('idle');
});
