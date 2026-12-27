import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Text } from 'react-native';
import MapScreen from '@/app/(tabs)/index';
import type { UnifiedMap } from '@/components/UnifiedMap';
import { defaultThemeId, getTheme, ThemeProvider } from '@/lib/theme';
import { createQueryWrapper } from '@/test/helpers';

let focused = true;
let photoReady = false;

beforeEach(() => {
  focused = true;
  photoReady = false;
});

vi.mock('expo-router', () => ({
  useIsFocused: () => focused,
  useLocalSearchParams: () => ({}),
  useRouter: () => ({
    push: (route: string) => {
      focused = route !== '/upload';
    },
  }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock('@/lib/hooks/use-hike-groups', () => ({ useCurrentUser: () => ({}) }));
vi.mock('@/lib/settings-context', () => ({ useSettings: () => ({ enabledPlaceCategories: [] }) }));
vi.mock('@/lib/tracking-context', () => ({ useTracking: () => ({ status: 'idle' }) }));
vi.mock('@/lib/map-layers', () => ({ useMapLayers: () => ({ layers: {} }) }));
vi.mock('@/lib/map-overlays', () => ({ useMapOverlays: () => ({ overlays: [] }) }));
vi.mock('@/lib/overlay-image-picker', () => ({ deleteOverlayImage: vi.fn() }));
vi.mock('@/lib/force-reload', () => ({ forceReload: vi.fn() }));
vi.mock('@/lib/location', () => ({ getCurrentPosition: vi.fn() }));
vi.mock('@/lib/hooks', () => ({
  useMapTrails: () => ({}),
  useForagingSpots: () => ({}),
  useForagingTypes: () => ({}),
  usePlaces: () => ({}),
  usePlaceCategories: () => ({}),
  useImagePins: () => ({}),
  useTrailImages: (id: string) => ({
    data: id && photoReady ? { images: [{ image_data: 'abc' }] } : undefined,
  }),
  useUpdateTrail: () => ({}),
  useDeleteTrail: () => ({}),
  useUpdateForagingSpot: () => ({}),
  useCreateForagingSpot: () => ({ reset: vi.fn() }),
  useCreateForagingType: () => ({ reset: vi.fn() }),
  useNetworkStatus: () => ({ isOnline: true }),
}));
vi.mock('@/components/TrackingOverlay', () => ({ TrackingOverlay: () => null }));
vi.mock('@/components/TrailCard', () => ({ TrailCard: () => null }));
vi.mock('@/components/TrailListDrawer', () => ({ TrailListDrawer: () => null }));
vi.mock('@/components/OverlayManager', () => ({ OverlayManager: () => null }));
vi.mock('@/components/AddSpotForm', () => ({ AddSpotForm: () => <Text>Add spot</Text> }));
vi.mock('@/components/UnifiedMap', () => ({
  UnifiedMap: ({
    onLongPress,
    onPlaceSelect,
    onImagePinSelect,
  }: ComponentProps<typeof UnifiedMap>) => (
    <>
      <button
        type="button"
        onContextMenu={() => onLongPress?.(55, 13)}
        onClick={() =>
          onPlaceSelect?.({ place_id: '1', name: 'Lake', lat: 55, lng: 13, categories: [] })
        }
      >
        <Text>Map</Text>
      </button>
      <button type="button" onClick={() => onImagePinSelect?.('trail-1')}>
        <Text>Photo pin</Text>
      </button>
    </>
  ),
}));

const mapScreen = () => (
  <ThemeProvider theme={getTheme(defaultThemeId)}>
    <MapScreen />
  </ThemeProvider>
);

it('drops a delayed photo when another card opens, even after the card closes', () => {
  const { rerender } = render(mapScreen(), { wrapper: createQueryWrapper() });
  const pin = screen.getByText('Photo pin');
  fireEvent.click(pin);
  fireEvent.click(screen.getByText('Map'));
  expect(screen.getByText('Lake')).toBeDefined();

  photoReady = true;
  rerender(mapScreen());
  expect(screen.queryByLabelText('trailImages.viewImage')).toBeNull();
  fireEvent.click(screen.getByLabelText('common.close'));
  expect(screen.queryByLabelText('trailImages.viewImage')).toBeNull();

  fireEvent.click(pin);
  expect(screen.getByLabelText('trailImages.viewImage')).toBeDefined();
});

it.each([
  ['map.menu', 'map.closeMenu'],
  ['map.layers', 'common.close'],
])('blocks map gestures until %s is dismissed', (button, backdrop) => {
  render(mapScreen(), { wrapper: createQueryWrapper() });
  fireEvent.click(screen.getByLabelText(button));
  const map = screen.getByText('Map');
  fireEvent.contextMenu(map);
  fireEvent.click(map);
  expect(screen.queryByText('Add spot')).toBeNull();
  expect(screen.queryByText('Lake')).toBeNull();
  fireEvent.click(screen.getByLabelText(backdrop));
  fireEvent.click(map);
  expect(screen.getByText('Lake')).toBeDefined();
});

it('ignores map events behind Upload GPX and restores them on return', () => {
  const { rerender } = render(mapScreen(), { wrapper: createQueryWrapper() });
  fireEvent.click(screen.getByLabelText('map.menu'));
  fireEvent.click(screen.getByLabelText('trails.uploadGpx'));
  const map = screen.getByText('Map');
  fireEvent.contextMenu(map);
  fireEvent.click(map);
  focused = true;
  rerender(mapScreen());
  expect(screen.queryByText('Add spot')).toBeNull();
  expect(screen.queryByText('Lake')).toBeNull();
  fireEvent.contextMenu(map);
  expect(screen.getByText('Add spot')).toBeDefined();
});

it('keeps the active card until an outside tap, then accepts a fresh map gesture', () => {
  render(mapScreen(), { wrapper: createQueryWrapper() });
  const map = screen.getByText('Map');
  fireEvent.click(map);
  fireEvent.click(screen.getByText('Lake'));
  fireEvent.contextMenu(map);
  expect(screen.queryByText('Add spot')).toBeNull();
  expect(screen.getByText('Lake')).toBeDefined();
  fireEvent.click(screen.getByLabelText('common.close'));
  expect(screen.queryByText('Lake')).toBeNull();
  fireEvent.contextMenu(map);
  fireEvent.click(map);
  expect(screen.queryByText('Lake')).toBeNull();
  fireEvent.click(screen.getByLabelText('common.close'));
  expect(screen.queryByText('Add spot')).toBeNull();
});
