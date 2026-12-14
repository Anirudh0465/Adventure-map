import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { simplifyPoints, smoothPoints, sqSegDist } from '../utils/simplify';

const streetStyle = {
  version: 8,
  sources: {
    'osm': {
      type: 'raster',
      tiles: [
        'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png'
      ],
      tileSize: 256,
      attribution: '&copy; OpenStreetMap Contributors'
    }
  },
  layers: [{ id: 'osm-layer', type: 'raster', source: 'osm', minzoom: 0, maxzoom: 19 }]
};

const satelliteStyle = {
  version: 8,
  sources: {
    'satellite': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
      ],
      tileSize: 256,
      attribution: '&copy; Esri & Maxar'
    }
  },
  layers: [{ id: 'satellite-layer', type: 'raster', source: 'satellite', minzoom: 0, maxzoom: 19 }]
};

export default function Map({ places, onMapClick, onMarkerClick, mapStyleType = 'street', trailStrokes = [], trailPOIs = [], selectedLocation = null, isDrawingFreehand = false, onDrawFreehand,
  draftPath = [], editMode = false, selectedStrokeIndex = null, selectedVertex = null,
  onSelectStroke, onSelectVertex, onMovePoint, fitTarget = null }) {
  const mapContainer = useRef(null);
  const map = useRef(null);
  const [lng] = useState(0); // Center of globe
  const [lat] = useState(20);
  const [zoom] = useState(2); // Globe view
  const markersRef = useRef({}); // keep track of markers
  const poiMarkersRef = useRef([]); // track POI pins
  const onMapClickRef = useRef(onMapClick);
  const isDrawingRef = useRef(false);
  const activePathRef = useRef([]);
  const editModeRef = useRef(editMode);
  const strokesRef = useRef(trailStrokes);
  const onSelectStrokeRef = useRef(onSelectStroke);
  const onSelectVertexRef = useRef(onSelectVertex);
  const onMovePointRef = useRef(onMovePoint);
  const vertexMarkersRef = useRef([]);
  const [activePath, setActivePath] = useState([]);
  const [renderTick, setRenderTick] = useState(0);
  const [portalTarget, setPortalTarget] = useState(null);

  useEffect(() => {
    onMapClickRef.current = onMapClick;
    editModeRef.current = editMode;
    strokesRef.current = trailStrokes;
    onSelectStrokeRef.current = onSelectStroke;
    onSelectVertexRef.current = onSelectVertex;
    onMovePointRef.current = onMovePoint;
  });

  useEffect(() => {
    if (map.current) return; // initialize map only once
    
    map.current = new maplibregl.Map({
      container: mapContainer.current,
      style: mapStyleType === 'satellite' ? satelliteStyle : streetStyle,
      center: [lng, lat],
      zoom: zoom,
    });

    setPortalTarget(map.current.getCanvasContainer());

    map.current.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.current.doubleClickZoom.disable();

    map.current.on('dblclick', (e) => {
      if (onMapClickRef.current) {
        onMapClickRef.current(e.lngLat, true);
      }
    });

    map.current.on('contextmenu', (e) => {
      if (onMapClickRef.current) {
        onMapClickRef.current(e.lngLat, true);
      }
    });

    map.current.on('click', (e) => {
      // Edit mode: clicking selects the nearest stroke (within 12px) instead of dropping anything
      if (editModeRef.current) {
        let best = null, bestDist = 12 * 12;
        strokesRef.current.forEach((stroke, si) => {
          const px = (stroke.path || []).map(p => map.current.project([p.lng, p.lat]));
          for (let i = 0; i < px.length - 1; i++) {
            const d = sqSegDist(e.point, px[i], px[i + 1]);
            if (d < bestDist) { bestDist = d; best = si; }
          }
        });
        if (onSelectStrokeRef.current) onSelectStrokeRef.current(best);
        return;
      }
      if (onMapClickRef.current) {
        onMapClickRef.current(e.lngLat, false);
      }
    });

    // Try to get user's location and fly to it
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (map.current) {
            map.current.flyTo({
              center: [position.coords.longitude, position.coords.latitude],
              zoom: 12,
              essential: true
            });
          }
        },
        (error) => {
          console.warn("Geolocation denied or failed:", error);
        },
        { enableHighAccuracy: true, timeout: 5000 }
      );
    }
    
    // Sync SVG overlay with map movements
    const forceUpdate = () => setRenderTick(t => t + 1);
    map.current.on('move', forceUpdate);
    map.current.on('zoom', forceUpdate);

  }, [lng, lat, zoom]);

  useEffect(() => {
    if (!map.current) return;
    map.current.setStyle(mapStyleType === 'satellite' ? satelliteStyle : streetStyle);
  }, [mapStyleType]);

  // Handle Map Panning Toggle
  useEffect(() => {
    if (!map.current) return;
    if (isDrawingFreehand) {
      map.current.dragPan.disable();
      map.current.touchZoomRotate.disable();
      map.current.scrollZoom.disable();
      map.current.keyboard.disable();
      map.current.doubleClickZoom.disable();
      map.current.dragRotate.disable();
      if (mapContainer.current) mapContainer.current.style.touchAction = 'none';
    } else {
      map.current.dragPan.enable();
      map.current.touchZoomRotate.enable();
      map.current.scrollZoom.enable();
      map.current.keyboard.enable();
      map.current.doubleClickZoom.enable();
      map.current.dragRotate.enable();
      if (mapContainer.current) mapContainer.current.style.touchAction = 'auto';
    }
  }, [isDrawingFreehand]);

  // Handle Freehand Drawing Mouse Events
  useEffect(() => {
    if (!map.current) return;
    
    const onMouseDown = (e) => {
      if (!isDrawingFreehand) return;
      if (e.originalEvent.detail > 1) return; // ignore double click
      e.preventDefault();
      isDrawingRef.current = true;
      activePathRef.current = [{ lat: e.lngLat.lat, lng: e.lngLat.lng }];
      setActivePath(activePathRef.current);
    };

    const onMouseMove = (e) => {
      if (!isDrawingFreehand || !isDrawingRef.current) return;
      e.preventDefault();
      activePathRef.current = [...activePathRef.current, { lat: e.lngLat.lat, lng: e.lngLat.lng }];
      setActivePath(activePathRef.current);
    };

    const onMouseUp = () => {
      if (!isDrawingFreehand || !isDrawingRef.current) return;
      isDrawingRef.current = false;

      // Side effects must not run inside a state updater (StrictMode double-invokes them)
      const finished = activePathRef.current;
      activePathRef.current = [];
      setActivePath([]);
      if (finished.length > 1 && onDrawFreehand) {
        // Simplify + smooth in pixel space, then convert back to lat/lng
        const px = finished.map(p => map.current.project([p.lng, p.lat]));
        const cleaned = smoothPoints(simplifyPoints(px, 3), 2).map(p => {
          const ll = map.current.unproject([p.x, p.y]);
          return { lat: ll.lat, lng: ll.lng };
        });
        onDrawFreehand(cleaned);
      }
    };

    map.current.on('mousedown', onMouseDown);
    map.current.on('mousemove', onMouseMove);
    map.current.on('mouseup', onMouseUp);
    
    map.current.on('touchstart', onMouseDown);
    map.current.on('touchmove', onMouseMove);
    map.current.on('touchend', onMouseUp);

    return () => {
      map.current.off('mousedown', onMouseDown);
      map.current.off('mousemove', onMouseMove);
      map.current.off('mouseup', onMouseUp);
      
      map.current.off('touchstart', onMouseDown);
      map.current.off('touchmove', onMouseMove);
      map.current.off('touchend', onMouseUp);
    };
  }, [isDrawingFreehand, onDrawFreehand]);

  // Draggable vertex handles for the selected stroke (edit mode)
  const selectedPointCount = trailStrokes[selectedStrokeIndex]?.path?.length ?? 0;
  useEffect(() => {
    if (!map.current) return;
    vertexMarkersRef.current.forEach(m => m.remove());
    vertexMarkersRef.current = [];
    if (!editMode || selectedStrokeIndex === null || selectedPointCount === 0) return;

    const strokeIdx = selectedStrokeIndex;
    const path = strokesRef.current[strokeIdx]?.path || [];
    path.forEach((pt, i) => {
      const el = document.createElement('div');
      el.style.cssText = 'width:14px;height:14px;border-radius:50%;background:#fff;border:3px solid #111;cursor:grab;box-shadow:0 1px 3px rgba(0,0,0,.5);z-index:6;';
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (onSelectVertexRef.current) onSelectVertexRef.current(i);
      });
      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([pt.lng, pt.lat])
        .addTo(map.current);
      marker.on('drag', () => {
        const ll = marker.getLngLat();
        if (onMovePointRef.current) onMovePointRef.current(strokeIdx, i, { lat: ll.lat, lng: ll.lng });
      });
      vertexMarkersRef.current.push(marker);
    });
    return () => {
      vertexMarkersRef.current.forEach(m => m.remove());
      vertexMarkersRef.current = [];
    };
  }, [editMode, selectedStrokeIndex, selectedPointCount]);

  // Highlight the selected vertex handle
  useEffect(() => {
    vertexMarkersRef.current.forEach((m, i) => {
      m.getElement().style.background = i === selectedVertex ? '#8B5CF6' : '#fff';
    });
  }, [selectedVertex, selectedPointCount, selectedStrokeIndex, editMode]);

  // Zoom to an imported trail
  useEffect(() => {
    if (!map.current || !fitTarget || !fitTarget.points?.length) return;
    const b = new maplibregl.LngLatBounds();
    fitTarget.points.forEach(p => b.extend([p.lng, p.lat]));
    map.current.fitBounds(b, { padding: 80, maxZoom: 17, duration: 800 });
  }, [fitTarget]);

  useEffect(() => {
    if (!map.current) return;

    // Remove old markers
    Object.values(markersRef.current).forEach(marker => marker.remove());
    markersRef.current = {};

    // Add new markers
    places.forEach((place) => {
      const el = document.createElement('div');
      el.className = 'marker';
      el.style.backgroundColor = '#000000'; // Black pin
      el.style.width = '24px';
      el.style.height = '24px';
      el.style.borderRadius = '50%';
      el.style.border = '3px solid #FFFFFF'; // White border
      el.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
      el.style.cursor = 'pointer';
      el.style.zIndex = '5'; // Ensure pin is above the SVG lines

      el.addEventListener('click', (e) => {
        e.stopPropagation(); // prevent map click
        onMarkerClick(place);
      });

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([place.coordinates.lng, place.coordinates.lat])
        .addTo(map.current);
        
      markersRef.current[place._id] = marker;
    });

    // Add temporary selected location marker
    if (selectedLocation) {
      const el = document.createElement('div');
      el.className = 'marker';
      el.style.backgroundColor = '#8B5CF6'; // Purple for active new pin
      el.style.width = '24px';
      el.style.height = '24px';
      el.style.borderRadius = '50%';
      el.style.border = '3px solid #FFFFFF';
      el.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
      el.style.zIndex = '5'; // Ensure pin is above the SVG lines

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([selectedLocation.lng, selectedLocation.lat])
        .addTo(map.current);
        
      markersRef.current['temp_selected'] = marker;
    }
  }, [places, onMarkerClick, selectedLocation]);

  useEffect(() => {
    if (!map.current) return;

    // 1. Remove old markers
    poiMarkersRef.current.forEach(m => m.remove());
    poiMarkersRef.current = [];

    // 2. Draw colored POI pins (Square shape to stand out)
    const poiColors = {
      scenic: '#3B82F6', // Blue
      danger: '#EF4444', // Red
      poi: '#8B5CF6' // Purple
    };

    trailPOIs.forEach(pt => {
      const el = document.createElement('div');
      el.style.width = '18px';
      el.style.height = '18px';
      el.style.borderRadius = '4px';
      el.style.backgroundColor = poiColors[pt.poiType] || '#8B5CF6';
      el.style.border = '2px solid #FFFFFF';
      el.style.boxShadow = '0 0 5px rgba(0,0,0,0.5)';
      el.style.cursor = 'pointer';
      el.style.zIndex = '5'; // Ensure POI is above SVG lines
      el.title = pt.poiType.toUpperCase();

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([pt.lng, pt.lat])
        .addTo(map.current);
      
      poiMarkersRef.current.push(marker);
    });

  }, [trailPOIs, selectedLocation]);

  const projectToSVG = (lng, lat) => {
    if (!map.current) return { x: 0, y: 0 };
    return map.current.project([lng, lat]);
  };

  return (
    <div className="map-wrapper" style={{ position: 'relative' }}>
      <div ref={mapContainer} className="map-container" style={{ width: '100%', height: '100%' }} />
      
      {/* 100% Bulletproof SVG Overlay for lines, injected inside MapLibre so pins render on top */}
      {portalTarget && createPortal(
        <svg 
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}
        >
          {/* Draw connections to merge lines automatically */}
          {(() => {
            let connections = [];
            
            // 1. Connect Destination Pin to the first stroke
            if (selectedLocation && trailStrokes.length > 0 && trailStrokes[0].path && trailStrokes[0].path.length > 0) {
              const start = projectToSVG(selectedLocation.lng, selectedLocation.lat);
              const end = projectToSVG(trailStrokes[0].path[0].lng, trailStrokes[0].path[0].lat);
              connections.push(
                <path key="conn-dest" d={`M ${start.x},${start.y} L ${end.x},${end.y}`} fill="none" stroke="#3B82F6" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
              );
            }

            // 2. Connect consecutive strokes to form a continuous trail
            for (let i = 0; i < trailStrokes.length - 1; i++) {
              const currentStroke = trailStrokes[i];
              const nextStroke = trailStrokes[i + 1];
              
              if (currentStroke.path && currentStroke.path.length > 0 && nextStroke.path && nextStroke.path.length > 0) {
                const currentLastPoint = currentStroke.path[currentStroke.path.length - 1];
                const start = projectToSVG(currentLastPoint.lng, currentLastPoint.lat);
                const end = projectToSVG(nextStroke.path[0].lng, nextStroke.path[0].lat);
                
                // Use the color of the NEXT stroke for the connecting line
                let strokeColor = '#3B82F6';
                if (nextStroke.type === 'moderate') strokeColor = '#EAB308';
                if (nextStroke.type === 'danger') strokeColor = '#EF4444';

                connections.push(
                  <path key={`conn-${i}`} d={`M ${start.x},${start.y} L ${end.x},${end.y}`} fill="none" stroke={strokeColor} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
                );
              }
            }
            
            // 3. Connect the last stroke to the currently active drawing path
            if (trailStrokes.length > 0 && activePath.length > 0) {
               const lastStroke = trailStrokes[trailStrokes.length - 1];
               if (lastStroke.path && lastStroke.path.length > 0) {
                 const lastPoint = lastStroke.path[lastStroke.path.length - 1];
                 const start = projectToSVG(lastPoint.lng, lastPoint.lat);
                 const end = projectToSVG(activePath[0].lng, activePath[0].lat);
                 connections.push(
                   <path key="conn-active" d={`M ${start.x},${start.y} L ${end.x},${end.y}`} fill="none" stroke="#3B82F6" strokeWidth="6" strokeDasharray="6 6" strokeLinecap="round" strokeLinejoin="round" />
                 );
               }
            }
            
            return connections;
          })()}

          {/* Highlight under the selected stroke */}
          {selectedStrokeIndex !== null && trailStrokes[selectedStrokeIndex]?.path?.length > 1 && (
            <path
              d={`M ${trailStrokes[selectedStrokeIndex].path.map(p => projectToSVG(p.lng, p.lat)).map(p => `${p.x},${p.y}`).join(' L ')}`}
              fill="none" stroke="#FFFFFF" strokeWidth="12" strokeOpacity="0.85" strokeLinecap="round" strokeLinejoin="round"
            />
          )}

          {/* Draw the actual strokes */}
          {trailStrokes.map((stroke, i) => {
            if (!stroke.path || stroke.path.length < 2) return null;
            const points = stroke.path.map(p => projectToSVG(p.lng, p.lat));
            const d = `M ${points.map(p => `${p.x},${p.y}`).join(' L ')}`;
            let strokeColor = '#3B82F6'; // Default normal path (Blue)
            if (stroke.type === 'moderate') strokeColor = '#EAB308'; // Yellow
            if (stroke.type === 'danger') strokeColor = '#EF4444'; // Red
            return <path key={`stroke-${i}`} d={d} fill="none" stroke={strokeColor} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />;
          })}
          
          {/* Waypoint draft (click-to-place mode) */}
          {draftPath.length > 0 && (() => {
            const pts = draftPath.map(p => projectToSVG(p.lng, p.lat));
            return (
              <>
                {pts.length > 1 && (
                  <path d={`M ${pts.map(p => `${p.x},${p.y}`).join(' L ')}`} fill="none" stroke="#3B82F6" strokeWidth="6" strokeDasharray="8 6" strokeLinecap="round" strokeLinejoin="round" />
                )}
                {pts.map((p, i) => (
                  <circle key={`draft-${i}`} cx={p.x} cy={p.y} r="6" fill="#FFFFFF" stroke="#111111" strokeWidth="3" />
                ))}
              </>
            );
          })()}

          {/* Active Path being drawn */}
          {activePath.length > 1 && (
            <path 
              d={`M ${activePath.map(p => projectToSVG(p.lng, p.lat)).map(p => `${p.x},${p.y}`).join(' L ')}`} 
              fill="none" stroke="#3B82F6" strokeWidth="6" strokeDasharray="6 6" strokeLinecap="round" strokeLinejoin="round" 
            />
          )}
        </svg>,
        portalTarget
      )}
    </div>
  );
}
