import { render, screen } from '@testing-library/react';
import { Text } from 'react-native';
import { RenderGuard } from '../RenderGuard';

function Broken(): never {
  throw new Error('no WebGL');
}

it('hides failing content and keeps its siblings', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});

  render(
    <>
      <RenderGuard>
        <Broken />
      </RenderGuard>
      <Text>Trail</Text>
    </>,
  );

  expect(screen.getByText('Trail')).toBeDefined();
  vi.restoreAllMocks();
});
