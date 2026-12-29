/**
 * Native map implementation using MapLibre GL v11 with OpenStreetMap raster tiles.
 *
 * Renders trails as line layers, foraging spots as circle markers,
 * and place icons when zoomed in. Supports live recording polyline.
 * Fully free — no API key or billing required.
 */

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {
  Camera,
  type CameraRef,
  GeoJSONSource,
  ImageSource,
  Layer,
  Map,
  Marker,
  NativeUserLocation,
} from '@maplibre/maplibre-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  type LayoutChangeEvent,
  Linking,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { foragingColorMap } from '@/lib/foraging-colors';
import type { Point } from '@/lib/homography';
import { useTranslation } from '@/lib/i18n';
import { getCurrentPosition } from '@/lib/location';
import { LocationError } from '@/lib/location/types';
import { requestForegroundPermission } from '@/lib/location-permissions';
import { COMPASS_RIGHT, CONTROL_SIZE, NATIVE_COMPASS_SIZE } from '@/lib/map-controls';
import type { GeoCoord, MapOverlay } from '@/lib/map-overlays';
import {
  edgeMidpoints,
  moveCorner,
  type Quad,
  quadCenter,
  resizeFromEdge,
  rotateQuad,
  rotationHandlePoint,
} from '@/lib/overlay-transform';
import { spacing, useTheme } from '@/lib/theme';
import { glassPill } from '@/lib/theme/styles';
import type { TrackingPoint } from '@/lib/track-to-trail';
import type { ForagingSpot, ForagingType, ImagePin, Place, Trail } from '@/lib/types';

export interface MapLayers {
  trails: boolean;
  foraging: boolean;
  places: boolean;
  images: boolean;
}

interface UnifiedMapProps {
  trails: Trail[];
  foragingSpots: ForagingSpot[];
  foragingTypes: ForagingType[];
  places: Place[];
  layers: MapLayers;
  selectedTrailId?: string | null;
  focusBounds?: { north: number; south: number; east: number; west: number } | null;
  recordingPoints?: TrackingPoint[];
  /** Primary trail image locations for map markers */
  imagePins?: ImagePin[];
  /** Georeferenced image overlays to render on the map */
  imageOverlays?: MapOverlay[];
  /** Id of the overlay currently being edited (shows draggable handles) */
  editingOverlayId?: string | null;
  onTrailSelect?: (trail: Trail) => void;
  onSpotSelect?: (spot: ForagingSpot) => void;
  onPlaceSelect?: (place: Place) => void;
  onImagePinSelect?: (trailId: string) => void;
  onOverlayCornersChange?: (id: string, corners: MapOverlay['corners']) => void;
  onMapClick?: (lat: number, lng: number) => void;
  onLongPress?: (lat: number, lng: number) => void;
  onBoundsChange?: (bounds: { north: number; south: number; east: number; west: number }) => void;
}

const DEFAULT_CENTER: [number, number] = [13.4, 55.95];
const DEFAULT_ZOOM = 7;
const PLACES_MIN_ZOOM = 13;
const IMAGE_PINS_MIN_ZOOM = 11;
const SPOT_ICONS_MIN_ZOOM = 11;
const LOCATE_ZOOM = 15;
const RECORDING_COLOR = '#ef4444';

/** OpenStreetMap raster tiles — free, no API key required. */
const MAP_STYLE = {
  version: 8 as const,
  sources: {
    osm: {
      type: 'raster' as const,
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '\u00a9 OpenStreetMap contributors',
      maxzoom: 19,
    },
  },
  layers: [{ id: 'osm-tiles', type: 'raster' as const, source: 'osm', minzoom: 0, maxzoom: 19 }],
};

function trailToGeoJSON(trail: Trail, fallbackColor: string): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    properties: { id: trail.trail_id, color: trail.line_color ?? fallbackColor },
    geometry: {
      type: 'LineString',
      coordinates: (trail.coordinates_map ?? []).map((c) => [c.lng, c.lat]),
    },
  };
}

function recordingToGeoJSON(points: TrackingPoint[]): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'LineString',
      coordinates: points.map((p) => [p.lng, p.lat]),
    },
  };
}

export function UnifiedMap({
  trails,
  foragingSpots,
  foragingTypes,
  places,
  layers,
  selectedTrailId,
  focusBounds,
  recordingPoints,
  imagePins,
  imageOverlays = [],
  editingOverlayId,
  onTrailSelect,
  onSpotSelect,
  onPlaceSelect,
  onImagePinSelect,
  onOverlayCornersChange,
  onMapClick,
  onLongPress,
  onBoundsChange,
}: UnifiedMapProps) {
  const { colors } = useTheme();
  const { top: safeTop } = useSafeAreaInsets();
  const cameraRef = useRef<CameraRef>(null);
  // @ts-expect-error — MapLibre RN type definition doesn't match runtime component shape
  const mapRef = useRef<InstanceType<typeof Map>>(null);
  const boundsRequestRef = useRef(0);
  const [currentZoom, setCurrentZoom] = useState(DEFAULT_ZOOM);

  const showPlaces = currentZoom >= PLACES_MIN_ZOOM;
  const showImagePins = currentZoom >= IMAGE_PINS_MIN_ZOOM;

  // The map layer never asks for location access itself, so the blue dot needs this.
  const [locationGranted, setLocationGranted] = useState(false);
  useEffect(() => {
    void requestForegroundPermission()
      .then((result) => setLocationGranted(result === 'granted'))
      .catch(() => setLocationGranted(false));
  }, []);

  const { t } = useTranslation();
  const handleCenterOnUser = async () => {
    try {
      const { lat, lng } = await getCurrentPosition();
      setLocationGranted(true);
      cameraRef.current?.flyTo({
        center: [lng, lat],
        zoom: Math.max(currentZoom, LOCATE_ZOOM),
        duration: 1000,
      });
    } catch (error) {
      if (!(error instanceof LocationError) || error.reason !== 'permission_denied') {
        Alert.alert(t('addSpot.locationFailed'));
        return;
      }
      Alert.alert(t('permissions.locationRequired'), t('permissions.openSettings'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('permissions.settings'),
          onPress: () => void Linking.openSettings().catch(() => {}),
        },
      ]);
    }
  };

  // Spots are dots when zoomed out, and show their type's emoji when zoomed in.
  const showSpotIcons = currentZoom >= SPOT_ICONS_MIN_ZOOM;
  const spotIcons = useMemo(
    () => new globalThis.Map(foragingTypes.map((type) => [type.name, type.icon])),
    [foragingTypes],
  );

  // Viewport geometry needed to convert pixel drags into geo coordinates
  // when editing an overlay's corner/rotation handles.
  const [viewBounds, setViewBounds] = useState<{
    north: number;
    south: number;
    east: number;
    west: number;
  } | null>(null);
  const [mapSize, setMapSize] = useState<{ width: number; height: number } | null>(null);

  // Handle drags are converted with an axis-aligned view box, which only holds north-up and flat.
  const isEditingOverlay = editingOverlayId != null;
  useEffect(() => {
    if (isEditingOverlay) void cameraRef.current?.setStop({ bearing: 0, pitch: 0, duration: 300 });
  }, [isEditingOverlay]);

  // Focus map on bounds when requested (e.g. from trail list navigation)
  useEffect(() => {
    if (!focusBounds || !cameraRef.current) return;
    const { north, south, east, west } = focusBounds;
    cameraRef.current.fitBounds([west, south, east, north], {
      padding: { top: 40, right: 40, bottom: 40, left: 40 },
      duration: 1000,
    });
  }, [focusBounds]);

  // Memoized so a zoom/pan/selection re-render does not hand MapLibre megabytes of new GeoJSON.
  const exploredGeoJSON = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: layers.trails
        ? trails
            .filter((t) => t.status === 'Explored!' && t.coordinates_map?.length)
            .map((t) => trailToGeoJSON(t, colors.explored))
        : [],
    }),
    [trails, layers.trails, colors.explored],
  );

  const unexploredGeoJSON = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: layers.trails
        ? trails
            .filter((t) => t.status !== 'Explored!' && t.coordinates_map?.length)
            .map((t) => trailToGeoJSON(t, colors.toExplore))
        : [],
    }),
    [trails, layers.trails, colors.toExplore],
  );

  const spotsGeoJSON = useMemo<GeoJSON.FeatureCollection>(() => {
    if (!layers.foraging) return { type: 'FeatureCollection', features: [] };
    const colorMap = foragingColorMap(foragingTypes);
    return {
      type: 'FeatureCollection',
      features: foragingSpots
        .filter((spot) => !showSpotIcons || !spotIcons.get(spot.type))
        .map((spot) => ({
          type: 'Feature' as const,
          properties: {
            id: spot.id,
            color: colorMap.get(spot.type) ?? colors.text.muted,
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [spot.lng, spot.lat],
          },
        })),
    };
  }, [foragingSpots, foragingTypes, layers.foraging, colors.text.muted, showSpotIcons, spotIcons]);

  const placesGeoJSON = useMemo<GeoJSON.FeatureCollection>(
    () =>
      layers.places && showPlaces
        ? {
            type: 'FeatureCollection',
            features: places.map((place) => ({
              type: 'Feature' as const,
              properties: { id: place.place_id, name: place.name },
              geometry: {
                type: 'Point' as const,
                coordinates: [place.lng, place.lat],
              },
            })),
          }
        : { type: 'FeatureCollection', features: [] },
    [places, layers.places, showPlaces],
  );

  return (
    <View
      style={styles.container}
      onLayout={(e: LayoutChangeEvent) =>
        setMapSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })
      }
    >
      <Map
        ref={mapRef}
        style={styles.map}
        mapStyle={MAP_STYLE}
        // @ts-expect-error — logoEnabled exists at runtime but not in MapLibre RN type defs
        logoEnabled={false}
        compassPosition={{
          // Centre the ornament on the 42 px menu button next to it.
          top: spacing.lg + safeTop + (CONTROL_SIZE - NATIVE_COMPASS_SIZE) / 2,
          right: COMPASS_RIGHT,
        }}
        attributionPosition={{ bottom: 8, right: 8 }}
        touchRotate={!isEditingOverlay}
        touchPitch={!isEditingOverlay}
        onPress={(e) => {
          const { lngLat } = e.nativeEvent;
          onMapClick?.(lngLat[1], lngLat[0]);
        }}
        onLongPress={(e) => {
          const { lngLat } = e.nativeEvent;
          onLongPress?.(lngLat[1], lngLat[0]);
        }}
        onRegionDidChange={async (e) => {
          const zoom = e.nativeEvent?.zoom;
          if (zoom != null) setCurrentZoom(zoom);
          if (onBoundsChange && mapRef.current) {
            const requestId = ++boundsRequestRef.current;
            try {
              const bounds = await mapRef.current.getBounds();
              if (bounds && requestId === boundsRequestRef.current) {
                const next = {
                  west: bounds[0],
                  south: bounds[1],
                  east: bounds[2],
                  north: bounds[3],
                };
                setViewBounds(next);
                onBoundsChange(next);
              }
            } catch {
              /* ignore */
            }
          }
        }}
      >
        <Camera
          ref={cameraRef}
          initialViewState={{
            center: DEFAULT_CENTER,
            zoom: DEFAULT_ZOOM,
          }}
        />

        {locationGranted && <NativeUserLocation mode="heading" />}

        {/* Image overlays — rendered below trails so trails are visible on top */}
        {imageOverlays.map((overlay) => (
          <ImageSource
            key={overlay.id}
            id={`overlay-${overlay.id}`}
            url={overlay.imageUri}
            coordinates={[
              [overlay.corners[0][1], overlay.corners[0][0]], // Top-left: [lng, lat]
              [overlay.corners[1][1], overlay.corners[1][0]], // Top-right
              [overlay.corners[2][1], overlay.corners[2][0]], // Bottom-right
              [overlay.corners[3][1], overlay.corners[3][0]], // Bottom-left
            ]}
          >
            <Layer
              id={`overlay-layer-${overlay.id}`}
              type="raster"
              paint={{
                'raster-opacity': overlay.opacity,
              }}
            />
          </ImageSource>
        ))}

        {/* Draggable corner + rotation handles for the overlay being edited */}
        {(() => {
          const editing = editingOverlayId
            ? imageOverlays.find((o) => o.id === editingOverlayId)
            : null;
          if (!editing || !viewBounds || !mapSize || !onOverlayCornersChange) return null;
          return (
            <OverlayEditHandles
              overlay={editing}
              bounds={viewBounds}
              size={mapSize}
              primaryColor={colors.primary}
              onChange={onOverlayCornersChange}
            />
          );
        })()}

        {/* Unexplored trails — added first so explored hikes draw on top */}
        <GeoJSONSource
          id="unexplored-trails"
          data={unexploredGeoJSON}
          onPress={(e) => {
            const trailId = e.nativeEvent.features?.[0]?.properties?.id;
            const trail = trails.find((t) => t.trail_id === trailId);
            if (trail) onTrailSelect?.(trail);
          }}
        >
          <Layer
            id="unexplored-trails-line"
            type="line"
            paint={{
              'line-color': ['get', 'color'],
              'line-width': 3,
            }}
            layout={{
              'line-cap': 'round',
              'line-join': 'round',
            }}
          />
        </GeoJSONSource>

        {/* Explored trails */}
        <GeoJSONSource
          id="explored-trails"
          data={exploredGeoJSON}
          onPress={(e) => {
            const trailId = e.nativeEvent.features?.[0]?.properties?.id;
            const trail = trails.find((t) => t.trail_id === trailId);
            if (trail) onTrailSelect?.(trail);
          }}
        >
          <Layer
            id="explored-trails-line"
            type="line"
            paint={{
              'line-color': ['get', 'color'],
              'line-width': 4,
            }}
            layout={{
              'line-cap': 'round',
              'line-join': 'round',
            }}
          />
        </GeoJSONSource>

        {/* Selected trail highlight */}
        {selectedTrailId &&
          (() => {
            const selectedTrail = trails.find((t) => t.trail_id === selectedTrailId);
            if (!selectedTrail?.coordinates_map?.length) return null;
            const selectedColor =
              selectedTrail.line_color ??
              (selectedTrail.status === 'Explored!' ? colors.explored : colors.toExplore);
            const selectedGeoJSON: GeoJSON.FeatureCollection = {
              type: 'FeatureCollection',
              features: [trailToGeoJSON(selectedTrail, selectedColor)],
            };
            return (
              <GeoJSONSource id="selected-trail" data={selectedGeoJSON}>
                <Layer
                  id="selected-trail-line"
                  type="line"
                  paint={{
                    'line-color': ['get', 'color'],
                    'line-width': 7,
                  }}
                  layout={{
                    'line-cap': 'round',
                    'line-join': 'round',
                  }}
                />
              </GeoJSONSource>
            );
          })()}

        {/* Foraging spots */}
        <GeoJSONSource
          id="foraging-spots"
          data={spotsGeoJSON}
          onPress={(e) => {
            const spotId = e.nativeEvent.features?.[0]?.properties?.id;
            const spot = foragingSpots.find((s) => s.id === spotId);
            if (spot) onSpotSelect?.(spot);
          }}
        >
          <Layer
            id="foraging-spots-circle"
            type="circle"
            paint={{
              'circle-radius': 8,
              'circle-color': ['get', 'color'],
              'circle-stroke-width': 2,
              'circle-stroke-color': '#ffffff',
            }}
          />
        </GeoJSONSource>

        {/* shortcut: one native view per spot, cluster or cull to the viewport if hundreds lag */}
        {layers.foraging &&
          showSpotIcons &&
          foragingSpots.map((spot) => {
            const icon = spotIcons.get(spot.type);
            if (!icon) return null;
            return (
              <Marker
                key={spot.id}
                lngLat={[spot.lng, spot.lat]}
                onPress={() => onSpotSelect?.(spot)}
              >
                <View
                  style={styles.spotBadge}
                  accessibilityRole="button"
                  accessibilityLabel={spot.type}
                >
                  <Text style={styles.spotBadgeIcon}>{icon}</Text>
                </View>
              </Marker>
            );
          })}

        {/* Places */}
        <GeoJSONSource
          id="places"
          data={placesGeoJSON}
          onPress={(e) => {
            const placeId = e.nativeEvent.features?.[0]?.properties?.id;
            const place = places.find((p) => p.place_id === placeId);
            if (place) onPlaceSelect?.(place);
          }}
        >
          <Layer
            id="places-circle"
            type="circle"
            paint={{
              'circle-radius': 6,
              'circle-color': colors.layer.places,
              'circle-stroke-width': 1.5,
              'circle-stroke-color': '#ffffff',
            }}
          />
          <Layer
            id="places-label"
            type="symbol"
            layout={{
              'text-field': ['get', 'name'],
              'text-size': 11,
              'text-offset': [0, 1.5],
              'text-anchor': 'top',
            }}
            paint={{
              'text-color': colors.text.primary,
              'text-halo-color': '#ffffff',
              'text-halo-width': 1,
            }}
          />
        </GeoJSONSource>

        {/* Photo bubbles — primary trail photos with GPS, like the web map */}
        {layers.images &&
          showImagePins &&
          imagePins?.map((pin) => (
            <Marker
              key={pin.trail_id}
              lngLat={[pin.lng, pin.lat]}
              onPress={() => onImagePinSelect?.(pin.trail_id)}
            >
              <View style={[styles.photoBubble, { borderColor: colors.explored }]}>
                <Image
                  source={{ uri: `data:image/jpeg;base64,${pin.thumbnail}` }}
                  style={styles.photoBubbleImage}
                />
              </View>
            </Marker>
          ))}

        {/* Live recording polyline */}
        {recordingPoints && recordingPoints.length >= 2 && (
          <GeoJSONSource id="recording" data={recordingToGeoJSON(recordingPoints)}>
            <Layer
              id="recording-line"
              type="line"
              paint={{
                'line-color': RECORDING_COLOR,
                'line-width': 4,
              }}
              layout={{
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
          </GeoJSONSource>
        )}
      </Map>

      {/* Below the menu button, clear of the recording controls at the bottom. */}
      <Pressable
        onPress={() => void handleCenterOnUser()}
        accessibilityRole="button"
        accessibilityLabel={t('map.centerOnMe')}
        style={[
          styles.locateButton,
          glassPill(colors.glass),
          { top: spacing.lg + safeTop + CONTROL_SIZE + spacing.sm },
        ]}
      >
        <MaterialIcons name="my-location" size={22} color={colors.text.primary} />
      </Pressable>
    </View>
  );
}

interface OverlayEditHandlesProps {
  overlay: MapOverlay;
  bounds: { north: number; south: number; east: number; west: number };
  size: { width: number; height: number };
  primaryColor: string;
  onChange: (id: string, corners: MapOverlay['corners']) => void;
}

/** Stable keys for the four overlay corners (top-left, top-right, …). */
const CORNER_KEYS = ['tl', 'tr', 'br', 'bl'] as const;

/** Stable keys for the four overlay edge (mid-side) handles. */
const EDGE_KEYS = ['top', 'right', 'bottom', 'left'] as const;

/** Distance (px) of the rotation handle beyond the top edge. */
const ROTATE_HANDLE_OFFSET = 36;

/**
 * Draggable corner + rotation handles for an overlay being edited.
 *
 * MapLibre RN markers aren't natively draggable, so we drive position with a
 * PanResponder and convert pixel deltas to geo deltas using the current map
 * bounds and view size. Changes are applied live to local state and committed
 * to the parent on release.
 */
function OverlayEditHandles({
  overlay,
  bounds,
  size,
  primaryColor,
  onChange,
}: OverlayEditHandlesProps) {
  const [liveCorners, setLiveCorners] = useState<MapOverlay['corners']>(overlay.corners);
  const liveRef = useRef(liveCorners);
  liveRef.current = liveCorners;

  // Resync when the overlay changes externally (and not mid-drag).
  useEffect(() => {
    setLiveCorners(overlay.corners);
  }, [overlay.corners]);

  const lngPerPx = (bounds.east - bounds.west) / size.width;
  const latPerPx = (bounds.north - bounds.south) / size.height;

  // Edit in a local pixel space (y down) around the committed center so resize/rotate
  // behave like they do on screen, then convert back to geo.
  const refLat = (overlay.corners[0][0] + overlay.corners[2][0]) / 2;
  const refLng = (overlay.corners[0][1] + overlay.corners[2][1]) / 2;
  const toPx = (c: GeoCoord): Point => ({
    x: (c[1] - refLng) / lngPerPx,
    y: -(c[0] - refLat) / latPerPx,
  });
  const toGeo = (p: Point): GeoCoord => [refLat - p.y * latPerPx, refLng + p.x * lngPerPx];
  const quadToGeo = (q: Quad) => q.map(toGeo) as MapOverlay['corners'];
  const startQuad = overlay.corners.map(toPx) as Quad;

  // Corner handles — move only that corner (free skew).
  const cornerResponders = overlay.corners.map((_corner, index) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_evt, gesture) => {
        setLiveCorners(quadToGeo(moveCorner(startQuad, index, gesture.dx, gesture.dy)));
      },
      onPanResponderRelease: () => onChange(overlay.id, liveRef.current),
    }),
  );

  // Edge (mid-side) handles — resize only along that side's axis.
  const edgeResponders = EDGE_KEYS.map((_key, index) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_evt, gesture) => {
        setLiveCorners(quadToGeo(resizeFromEdge(startQuad, index, gesture.dx, gesture.dy)));
      },
      onPanResponderRelease: () => onChange(overlay.id, liveRef.current),
    }),
  );

  // Rotation handle — rotates in the screen plane around the center.
  const startCenter = quadCenter(startQuad);
  const handleStart = rotationHandlePoint(startQuad, ROTATE_HANDLE_OFFSET);
  const baseAngle = Math.atan2(handleStart.y - startCenter.y, handleStart.x - startCenter.x);

  const rotateResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderMove: (_evt, gesture) => {
      const curX = handleStart.x + gesture.dx;
      const curY = handleStart.y + gesture.dy;
      const delta = Math.atan2(curY - startCenter.y, curX - startCenter.x) - baseAngle;
      setLiveCorners(quadToGeo(rotateQuad(startQuad, delta)));
    },
    onPanResponderRelease: () => onChange(overlay.id, liveRef.current),
  });

  // Live handle positions track the current corners.
  const liveQuad = liveCorners.map(toPx) as Quad;
  const liveRotateHandle = toGeo(rotationHandlePoint(liveQuad, ROTATE_HANDLE_OFFSET));
  const edgeMidpointsGeo = edgeMidpoints(liveQuad).map(toGeo);

  return (
    <>
      {liveCorners.map((corner, index) => (
        <Marker
          key={`overlay-corner-${overlay.id}-${CORNER_KEYS[index]}`}
          lngLat={[corner[1], corner[0]]}
        >
          <View
            style={[styles.cornerHandle, { borderColor: primaryColor }]}
            {...cornerResponders[index].panHandlers}
          />
        </Marker>
      ))}
      {edgeMidpointsGeo.map((m, index) => (
        <Marker key={`overlay-edge-${overlay.id}-${EDGE_KEYS[index]}`} lngLat={[m[1], m[0]]}>
          <View
            style={[styles.edgeHandle, { backgroundColor: primaryColor }]}
            {...edgeResponders[index].panHandlers}
          />
        </Marker>
      ))}
      <Marker
        key={`overlay-rotate-${overlay.id}`}
        lngLat={[liveRotateHandle[1], liveRotateHandle[0]]}
      >
        <View
          style={[styles.rotateHandle, { backgroundColor: primaryColor }]}
          {...rotateResponder.panHandlers}
        />
      </Marker>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  map: {
    flex: 1,
  },
  locateButton: {
    position: 'absolute',
    right: spacing.lg,
    width: CONTROL_SIZE,
    height: CONTROL_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spotBadge: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spotBadgeIcon: {
    fontSize: 22,
  },
  photoBubble: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 3,
    overflow: 'hidden',
    backgroundColor: '#fff',
  },
  photoBubbleImage: {
    width: '100%',
    height: '100%',
  },
  cornerHandle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#fff',
    borderWidth: 3,
  },
  edgeHandle: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: '#fff',
  },
  rotateHandle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 3,
    borderColor: '#fff',
  },
});
